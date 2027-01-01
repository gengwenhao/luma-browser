import { readFileSync } from 'node:fs'
import { tokenizer, tokTypes } from 'acorn'
import { init, parse, ImportType } from 'es-module-lexer'
import { getQuickJS, type QuickJSHandle } from 'quickjs-emscripten'
import quickJS from 'quickjs-emscripten/package.json' with { type: 'json' }
import type { CreateRuntime, ScriptRuntime } from './index.ts'
import { recordCodec } from './records.ts'
import { databaseBindings } from './database.ts'
import { createBridge } from './bridge.ts'

const bindings = ['web-api', 'events', 'network', 'geometry', 'dom', 'mutations', 'custom-elements', 'body', 'modules', 'traversal', 'attributes', 'html-elements', 'files', 'timing', 'fonts', 'animations', 'keyframes', 'indexed-db', 'records', 'matrix', 'canvas', 'messaging', 'xhr', 'cssom', 'units', 'declarations', 'encoding', 'navigator', 'storage', 'intl', 'regexp', 'weak-map'].map(name => ({
  name: name + '.js',
  source: name === 'records' ? '(' + recordCodec.toString() + ')' : readFileSync(new URL('./' + name + '.js', import.meta.url), 'utf8'),
}))

// Load the standard streams implementation in the page realm, without exposing Node's globals.
const streams = readFileSync(new URL(import.meta.resolve('web-streams-polyfill/polyfill')), 'utf8')
bindings.push({ name: 'streams.js', source: '(() => {\n' + streams + '\n})' })

// QuickJS rejects the dot in 0xff.toString(). Insert a token separator only
// after actual non-decimal literals, preserving comments, patterns and strings.
function separateNumericMembers(source: string) {
  if (!/\b0[xob][\da-f_]+\./i.test(source)) return source
  let result = '', start = 0
  try {
    for (const token of tokenizer(source, { ecmaVersion: 'latest' })) {
      if (token.type !== tokTypes.num || source[token.end] !== '.' || !/^0[xob]/i.test(source.slice(token.start, token.start + 2))) continue
      result += source.slice(start, token.end) + ' '
      start = token.end
    }
  } catch { return source } // Leave malformed input to the page VM.
  return result + source.slice(start)
}

// QuickJS's loader is synchronous. Route only actual import() expressions to
// the async page loader, leaving strings, comments and static imports alone.
function linkModule(source: string, url: string, classic = false) {
  const base = JSON.stringify(url)
  let prefix = classic ? '' : 'import.meta.url=' + base + ';\n'
  if (!source.includes('import')) return prefix + source
  const [imports] = parse(source)
  let offset = 0, result = ''
  const name = classic ? '' : '__lumaImport_' + crypto.randomUUID().replaceAll('-', '')
  const load = classic ? '(s=>import("luma:modules").then(m=>m.load(' + base + ',s)))(' : name + '(import.meta.url,'
  for (const item of imports) {
    if (item.t !== ImportType.Dynamic) continue
    result += source.slice(offset, item.ss) + load
    offset = item.d + 1
  }
  if (!offset) return prefix + source
  if (!classic) prefix += 'import {load as ' + name + '} from "luma:modules";\n'
  return prefix + result + source.slice(offset)
}

// getQuickJS() shares one module. Its JSValue handles are only valid in that
// module's memory. Never pass a page-supplied number to the C binding.
let setHTMLDDA: ((pointer: number) => void) | undefined

export const startQuickJS: CreateRuntime = async (doc, host) => {
  const [engine] = await Promise.all([getQuickJS(), init])
  const vm = engine.newContext()
  // quickjs-emscripten 0.32.0 reads a detached context pointer when a job grows
  // WASM memory. https://github.com/justjake/quickjs-emscripten/issues/269
  // Each page owns one context. Reuse it here so disposal does not abort
  // on an unowned context allocated by the fallback lookup.
  const newContext = vm.runtime.newContext.bind(vm.runtime)
  vm.runtime.newContext = options => options && 'contextPointer' in options && options.contextPointer === undefined
    ? vm : newContext(options)
  let memoryLimit = 32 * 1024 * 1024
  vm.runtime.setMemoryLimit(memoryLimit)
  vm.runtime.setMaxStackSize(512 * 1024)
  let started = 0, deadline = Infinity
  let cpu: NodeJS.CpuUsage | undefined
  let layoutBudget = 0
  let stopped = false
  // A busy system can preempt this tab for hundreds of milliseconds during
  // startup. Keep the CPU budget and a hard wall-clock limit. Node 22.18
  // lacks per-thread accounting and uses the original wall deadline.
  function expired() {
    const over = performance.now() - deadline
    if (over < 0) return false
    const budget = deadline - started
    if (!cpu || over >= Math.min(750, budget / 2)) return true
    const used = process.threadCpuUsage(cpu)
    return used.user + used.system >= budget * 1000
  }
  // Native CSS parsing and layout share one bounded allowance per task.
  function layoutTime<T>(read: () => T) {
    const start = performance.now()
    const result = read()
    const elapsed = Math.min(layoutBudget, performance.now() - start)
    deadline += elapsed
    layoutBudget -= elapsed
    return result
  }
  // A module entry can be a tiny import whose dependency graph contains the entire app.
  let moduleBytes = 0
  for (const source of host.modules?.values() ?? []) moduleBytes += source.length
  let scriptBytes = moduleBytes
  let script = 0
  let scriptDepth = 0
  const execution = {
    database: databaseBindings(host),
    layoutTime,
    currentScript: 0,
    written: 0,
    inlineScript(id: number, source: string) {
      try { execute(source, 'global', id) } catch (error) { host.report(error) }
    },
  }
  // A classic inline script appended during a callback shares its task, deadline
  // and global scope. Only the outer task drains microtasks.
  function execute(source: string, mode: 'global' | 'module', id: number, url?: string) {
    if (scriptDepth >= 16) throw new Error('Script nesting limit exceeded')
    const previous = execution.currentScript
    execution.currentScript = mode === 'global' ? id : 0
    scriptDepth++
    try {
      const code = mode === 'global' && /\bimport\s*\(/.test(source) ? linkModule(source, url ?? host.address(), true) : source
      vm.unwrapResult(vm.evalCode(separateNumericMembers(code), 'page-' + ++script + '.js', { type: mode })).dispose()
    } finally {
      scriptDepth--
      execution.currentScript = previous
    }
  }
  if (host.modules) {
    const modules = host.modules
    const documentURL = host.address()
    vm.runtime.setModuleLoader(name => {
      const source = modules.get(name)
      if (source === undefined) throw new Error('Module unavailable')
      return linkModule(separateNumericMembers(source), host.inlineModules?.has(name) ? documentURL : name)
    }, (base, name) => {
      if (name === 'luma:modules' || modules.has(name)) return name
      if (!/^(?:\.{0,2}\/|https?:)/i.test(name)) throw new Error('Unsupported module specifier')
      return new URL(name, base).href
    })
  }
  vm.runtime.setInterruptHandler(() => {
    if (expired()) stopped = true
    return stopped
  })

  function install() {
    const handles: QuickJSHandle[] = []
    try {
      for (const file of bindings) {
        if (file.name === 'modules.js') {
          const module = vm.unwrapResult(vm.evalCode(file.source, 'luma:modules', { type: 'module' }))
          handles.push(module.consume(exports => vm.getProp(exports, 'install')))
        } else handles.push(vm.unwrapResult(vm.evalCode(file.source, file.name)))
      }
      const bridge = createBridge(vm, doc, host, execution)
      handles.push(bridge)
      vm.newFunction('markAll', collection => {
        if (!setHTMLDDA) {
          if (quickJS.version !== '0.32.0') throw new Error('Rebuild html-all.wasm for this QuickJS version')
          const wasm = new WebAssembly.Module(readFileSync(new URL('./html-all.wasm', import.meta.url)))
          const instance = new WebAssembly.Instance(wasm, { env: { memory: engine.getWasmMemory() } })
          setHTMLDDA = instance.exports.mark as (pointer: number) => void
        }
        setHTMLDDA(collection.value)
      }).consume(handle => vm.setProp(bridge, 'markAll', handle))
      return vm.unwrapResult(vm.callFunction(handles[0]!, vm.undefined, bridge, ...handles.slice(1, -1)))
    } finally {
      for (const handle of handles) handle.dispose()
    }
  }
  let begin: QuickJSHandle
  try { begin = install() } catch (error) { vm.dispose(); throw error }

  // Share one budget across all listeners and checkpoints in the same host task.
  function run(task: (checkpoint: () => void) => boolean, compileBytes = 0, batch = false) {
    if (stopped) throw new Error('Script execution disabled until reload')
    // Compilation shares the script task, while callbacks retain their own smaller cap.
    const allowance = Math.min(96 * 1024 * 1024, 16 * 1024 * 1024 + 12 * compileBytes)
    if (allowance > memoryLimit) {
      memoryLimit = allowance
      vm.runtime.setMemoryLimit(memoryLimit)
    }
    // DOMContentLoaded and observer delivery run all bundles' callbacks
    // and their Promise jobs in one task, including multiple resize rounds.
    const callbackBudget = batch ? Math.min(2000, 250 + Math.floor(scriptBytes / 2048))
      : Math.min(1000, 250 + Math.floor(scriptBytes / 4096))
    execution.written = 0
    // A tiny entry script can measure a large document several times.
    layoutBudget = 1000
    started = performance.now()
    cpu = process.threadCpuUsage?.()
    deadline = started + callbackBudget + Math.min(4000, Math.floor(compileBytes / 2048))
    let remaining = Math.min(8192, 1024 + Math.floor(scriptBytes / 1024))
    function checkpoint() {
      if (stopped || !vm.runtime.hasPendingJob()) return
      const count = remaining ? vm.unwrapResult(vm.runtime.executePendingJobs(remaining)) : 0
      host.trace?.({ phase: 'microtasks', count })
      remaining -= count
      if (stopped) throw new Error('Script execution interrupted')
      if (vm.runtime.hasPendingJob()) {
        stopped = true
        throw new Error('Microtask limit exceeded')
      }
    }
    try {
      try { return task(checkpoint) } finally {
        checkpoint()
        if (!stopped && doc.needsCollection && doc.collect) {
          vm.getProp(begin, 'retained').consume(fn => {
            vm.unwrapResult(vm.callFunction(fn, vm.undefined)).consume(value => doc.collect!(JSON.parse(vm.getString(value))))
          })
        }
      }
    } finally {
      execution.database.endTask()
      deadline = Infinity
    }
  }

  return {
    evaluate(source, mode = 'global', entry) {
      if (!entry?.module) scriptBytes += source.length
      run(() => {
        execute(entry?.module ? 'import ' + JSON.stringify(entry.module) : source, mode, entry?.id ?? 0, entry?.url)
        return false
      }, entry?.module ? Math.max(moduleBytes, source.length) : source.length)
    },
    evaluateCommand(source) {
      let result = ''
      run(() => {
        vm.unwrapResult(vm.evalCode(separateNumericMembers(source), 'console.js')).consume(value => {
          // Never traverse guest objects or invoke their getters to show a preview.
          const type = vm.typeof(value)
          if (type === 'object') result = vm.eq(value, vm.null) ? 'null' : '[object]'
          else if (type === 'function' || type === 'symbol') result = '[' + type + ']'
          else result = String(vm.dump(value)).slice(0, 2048)
        })
        return false
      })
      return result
    },
    paintTiming(this: ScriptRuntime, content) { this.dispatch(Number(content), 'paint') },
    dispatch(id, type, payload = '', bytes) {
      return run(checkpoint => {
        const args = [vm.newNumber(id), vm.newString(type), vm.newString(payload)]
        let resume: QuickJSHandle | undefined
        try {
          // A Buffer may share a pool with other pages. Copy only the response's byte range.
          if (bytes) args.push(vm.newArrayBuffer(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)))
          resume = vm.unwrapResult(vm.callFunction(begin, vm.undefined, ...args))
          // A script-initiated .click() never returns to this loop between nested listeners.
          for (;;) {
            const state = vm.unwrapResult(vm.callFunction(resume, vm.undefined)).consume(value => vm.getNumber(value))
            if (state !== -1) return state === 1
            host.trace?.({ phase: 'callback', event: type, node: id })
            checkpoint()
            if (expired()) {
              stopped = true
              throw new Error('Script execution interrupted')
            }
          }
        } finally {
          resume?.dispose()
          for (const arg of args) arg.dispose()
        }
      }, 0, type === 'DOMContentLoaded' || type === 'observers')
    },
    get stopped() { return stopped },
    dispose() {
      if (!vm.alive) return
      begin.dispose()
      vm.dispose()
    },
  }
}
