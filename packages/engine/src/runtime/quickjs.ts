import { readFileSync } from 'node:fs'
import { init, parse, ImportType } from 'es-module-lexer'
import { getQuickJS, type QuickJSHandle } from 'quickjs-emscripten'
import type { CreateRuntime } from './index.ts'
import { createBridge } from './bridge.ts'

const bindings = ['web-api', 'events', 'network', 'geometry', 'dom', 'mutations', 'custom-elements', 'body', 'modules', 'traversal', 'messaging', 'xhr', 'cssom', 'encoding', 'storage', 'intl'].map(name => ({
  name: name + '.js',
  source: readFileSync(new URL('./' + name + '.js', import.meta.url), 'utf8'),
}))

// Load the standard streams implementation in the page realm, without exposing Node's globals.
const streams = readFileSync(new URL(import.meta.resolve('web-streams-polyfill/polyfill')), 'utf8')
bindings.push({ name: 'streams.js', source: '(() => {\n' + streams + '\n})' })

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
  let deadline = Infinity
  let layoutBudget = 0
  let stopped = false
  // Synchronous geometry can reflow the whole document. Account for native
  // layout separately, with a hard cap even if the page keeps forcing reflow.
  function measure(id: number, kind: string) {
    const start = performance.now()
    const result = host.measure(id, kind)
    const elapsed = Math.min(layoutBudget, performance.now() - start)
    deadline += elapsed
    layoutBudget -= elapsed
    return result
  }
  // A module entry can be a tiny import whose dependency graph contains the entire app.
  let moduleBytes = 0
  for (const source of host.modules?.values() ?? []) moduleBytes += source.length
  let callbackBudget = Math.min(1000, 250 + Math.floor(moduleBytes / 2048))
  let script = 0
  let currentScript = 0
  if (host.modules) {
    const modules = host.modules
    const documentURL = host.address()
    vm.runtime.setModuleLoader(name => {
      const source = modules.get(name)
      if (source === undefined) throw new Error('Module unavailable')
      return linkModule(source, host.inlineModules?.has(name) ? documentURL : name)
    }, (base, name) => {
      if (name === 'luma:modules' || modules.has(name)) return name
      if (!/^(?:\.{0,2}\/|https?:)/i.test(name)) throw new Error('Unsupported module specifier')
      return new URL(name, base).href
    })
  }
  vm.runtime.setInterruptHandler(() => {
    if (performance.now() >= deadline) stopped = true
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
      const bridge = createBridge(vm, doc, { ...host, measure }, () => currentScript)
      handles.push(bridge)
      return vm.unwrapResult(vm.callFunction(handles[0]!, vm.undefined, bridge, ...handles.slice(1, -1)))
    } finally {
      for (const handle of handles) handle.dispose()
    }
  }
  let begin: QuickJSHandle
  try { begin = install() } catch (error) { vm.dispose(); throw error }

  // Share one budget across all listeners and checkpoints in the same host task.
  function run(task: (checkpoint: () => void) => boolean, compileBytes = 0) {
    if (stopped) throw new Error('Script execution disabled until reload')
    // Compilation shares the script task, while callbacks retain their own smaller cap.
    const allowance = Math.min(96 * 1024 * 1024, 16 * 1024 * 1024 + 12 * compileBytes)
    if (allowance > memoryLimit) {
      memoryLimit = allowance
      vm.runtime.setMemoryLimit(memoryLimit)
    }
    // Component initialization often finishes in a later timer or Promise callback.
    callbackBudget = Math.max(callbackBudget, Math.min(1000, Math.floor(compileBytes / 8192)))
    layoutBudget = callbackBudget
    deadline = performance.now() + callbackBudget + Math.min(4000, Math.floor(compileBytes / 2048))
    let remaining = 1024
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
      try { return task(checkpoint) } finally { checkpoint() }
    } finally {
      deadline = Infinity
    }
  }

  return {
    evaluate(source, mode = 'global', entry) {
      run(() => {
        const name = 'page-' + ++script + '.js'
        const code = entry?.module ? 'import ' + JSON.stringify(entry.module)
          : mode === 'global' && /\bimport\s*\(/.test(source) ? linkModule(source, entry?.url ?? host.address(), true) : source
        currentScript = mode === 'global' ? entry?.id ?? 0 : 0
        try { vm.unwrapResult(vm.evalCode(code, name, { type: mode })).dispose() }
        finally { currentScript = 0 }
        return false
      }, entry?.module ? Math.max(moduleBytes, source.length) : source.length)
    },
    evaluateCommand(source) {
      let result = ''
      run(() => {
        vm.unwrapResult(vm.evalCode(source, 'console.js')).consume(value => {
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
            if (performance.now() >= deadline) {
              stopped = true
              throw new Error('Script execution interrupted')
            }
          }
        } finally {
          resume?.dispose()
          for (const arg of args) arg.dispose()
        }
      })
    },
    get stopped() { return stopped },
    dispose() {
      if (!vm.alive) return
      begin.dispose()
      vm.dispose()
    },
  }
}
