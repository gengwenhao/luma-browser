import { readFileSync } from 'node:fs'
import { getQuickJS, type QuickJSHandle } from 'quickjs-emscripten'
import type { CreateRuntime } from './index.ts'
import { createBridge } from './bridge.ts'

const bindings = ['web-api', 'events', 'network', 'geometry'].map(name => ({
  name: name + '.js',
  source: readFileSync(new URL('./' + name + '.js', import.meta.url), 'utf8'),
}))

export const startQuickJS: CreateRuntime = async (doc, host) => {
  const engine = await getQuickJS()
  const vm = engine.newContext()
  vm.runtime.setMemoryLimit(16 * 1024 * 1024)
  vm.runtime.setMaxStackSize(512 * 1024)
  let deadline = Infinity
  let stopped = false
  let script = 0
  vm.runtime.setInterruptHandler(() => {
    if (Date.now() >= deadline) stopped = true
    return stopped
  })

  function install() {
    const handles: QuickJSHandle[] = []
    try {
      for (const file of bindings) handles.push(vm.unwrapResult(vm.evalCode(file.source, file.name)))
      const bridge = createBridge(vm, doc, host)
      handles.push(bridge)
      return vm.unwrapResult(vm.callFunction(handles[0]!, vm.undefined, bridge, ...handles.slice(1, -1)))
    } finally {
      for (const handle of handles) handle.dispose()
    }
  }
  let begin: QuickJSHandle
  try { begin = install() } catch (error) { vm.dispose(); throw error }

  // Share one budget across all listeners and checkpoints in the same host task.
  function run(task: (checkpoint: () => void) => boolean) {
    if (stopped) throw new Error('Script execution disabled until reload')
    deadline = Date.now() + 150
    let remaining = 1024
    function checkpoint() {
      if (stopped || !vm.runtime.hasPendingJob()) return
      const count = remaining ? vm.unwrapResult(vm.runtime.executePendingJobs(remaining)) : 0
      host.trace?.({ phase: 'microtasks', count })
      remaining -= count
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
    evaluate(source, mode = 'global') {
      run(() => {
        vm.unwrapResult(vm.evalCode(source, 'page-' + ++script + '.js', { type: mode })).dispose()
        return false
      })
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
    dispatch(id, type, payload = '') {
      return run(checkpoint => {
        const args = [vm.newNumber(id), vm.newString(type), vm.newString(payload)]
        let resume: QuickJSHandle | undefined
        try {
          resume = vm.unwrapResult(vm.callFunction(begin, vm.undefined, ...args))
          // A script-initiated .click() never returns to this loop between nested listeners.
          for (;;) {
            const state = vm.unwrapResult(vm.callFunction(resume, vm.undefined)).consume(value => vm.getNumber(value))
            if (state !== -1) return state === 1
            host.trace?.({ phase: 'callback', event: type, node: id })
            checkpoint()
            if (Date.now() >= deadline) {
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
