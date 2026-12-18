import { readFileSync } from 'node:fs'
import { getQuickJS, type QuickJSContext, type QuickJSHandle } from 'quickjs-emscripten'
import { type Document, textOf } from '../dom/index.ts'

const bindings = readFileSync(new URL('./web-api.js', import.meta.url), 'utf8')

type Host = {
  userAgent: string
  startedAt: number
  timer: (id: number, delay: number) => boolean
  history: (url: string, replace: boolean) => void
  address: () => string
  navigate: (url: string, replace: boolean) => void
}

export async function createRuntime(doc: Document, host: Host) {
  const engine = await getQuickJS()
  const vm = engine.newContext()
  vm.runtime.setMemoryLimit(16 * 1024 * 1024)
  vm.runtime.setMaxStackSize(512 * 1024)
  let deadline = Infinity
  let stopped = false
  let written = 0
  vm.runtime.setInterruptHandler(() => {
    if (Date.now() >= deadline) stopped = true
    return stopped
  })

  // Only primitives cross the boundary. The script cannot request a host object.
  const number = (handle: QuickJSHandle) => vm.getNumber(handle)
  const string = (handle: QuickJSHandle) => vm.getString(handle)
  const bridge = [
    vm.newFunction('find', (key, mode, root) => {
      const scope = root && number(root) ? doc.node(number(root)) : undefined
      if (number(mode) === 2) {
        const ids = doc.querySelectorAll(string(key), scope).map(node => node.nodeId)
        return vm.newString(JSON.stringify(ids))
      }
      const node = number(mode) ? doc.getElementById(string(key)) : doc.querySelector(string(key), scope)
      return vm.newNumber(node?.nodeId ?? 0)
    }),
    vm.newFunction('read', (handle, property) => {
      const id = number(handle)
      const name = string(property)
      if (id === 0) {
        if (name === 'title') return vm.newString(doc.title)
        if (name === 'userAgent') return vm.newString(host.userAgent)
        if (name === 'timeOrigin') return vm.newNumber(performance.timeOrigin + host.startedAt)
        if (name === 'now') return vm.newNumber(performance.now() - host.startedAt)
        const url = new URL(host.address())
        const fields = { href: url.href, protocol: url.protocol, host: url.host, hostname: url.hostname,
          port: url.port, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash }
        return vm.newString(fields[name as keyof typeof fields] ?? '')
      }
      const node = doc.node(id)
      if (name === 'textContent') return vm.newString(textOf(node))
      if (name === 'tagName') return vm.newString(node.tag.toUpperCase())
      if (name === 'value') return vm.newString(node.value ?? '')
      if (name === 'hidden') return vm.newString('hidden' in node.attrs ? 'hidden' : '')
      if (name.startsWith('style.')) return vm.newString(node.style?.[name.slice(6)] ?? '')
      const key = name.startsWith('attr.') ? name.slice(5) : name
      if (Object.hasOwn(node.attrs, key)) return vm.newString(node.attrs[key]!)
      return name.startsWith('attr.') ? vm.null : vm.newString('')
    }),
    vm.newFunction('write', (handle, property, data) => {
      const id = number(handle)
      const name = string(property)
      const value = string(data)
      written += name.length + value.length
      if (written > 512 * 1024) throw new Error('DOM update limit exceeded')
      if (id === 0) doc.title = value.replace(/\s+/g, ' ').trim().slice(0, 180)
      else doc.change(id, name, value)
    }),
    vm.newFunction('mutate', (action, id, value) => {
      const op = string(action)
      if (op === 'create') return vm.newNumber(doc.createElement(string(value)).nodeId)
      const node = doc.node(number(id))
      if (op === 'clone') return vm.newNumber(doc.clone(node, !!number(value)).nodeId)
      const before = op === 'before' ? node : undefined
      const parent = before ? node.parent : node
      if (!parent) return
      if (vm.typeof(value) === 'number') doc.insert(parent, doc.node(number(value)), before)
      else {
        const text = string(value)
        written += text.length + 1
        if (written > 512 * 1024) throw new Error('DOM update limit exceeded')
        doc.insert(parent, text, before)
      }
    }),
    vm.newFunction('encode', value => {
      const bytes = new TextEncoder().encode(string(value))
      if (bytes.length > 1024 * 1024) throw new Error('Text too long')
      return vm.newArrayBuffer(bytes.buffer)
    }),
    vm.newFunction('timer', (id, delay) => vm.newNumber(Number(host.timer(number(id), number(delay))))),
    vm.newFunction('history', (url, replace) => host.history(string(url), Boolean(number(replace)))),
    vm.newFunction('navigate', (url, replace) => host.navigate(string(url), Boolean(number(replace)))),
  ]
  const install = vm.unwrapResult(vm.evalCode(bindings, 'web-api.js'))
  const dispatch = vm.unwrapResult(vm.callFunction(install, vm.undefined, ...bridge))
  install.dispose()
  for (const handle of bridge) handle.dispose()

  function run(task: (context: QuickJSContext) => QuickJSHandle) {
    if (stopped) throw new Error('Script execution disabled until reload')
    deadline = Date.now() + 150
    try {
      const result = task(vm)
      const prevented = vm.typeof(result) === 'number' && vm.getNumber(result) === 1
      result.dispose()
      vm.unwrapResult(vm.runtime.executePendingJobs(1024))
      if (vm.runtime.hasPendingJob()) {
        stopped = true
        throw new Error('Microtask limit exceeded')
      }
      return prevented
    } finally {
      deadline = Infinity
    }
  }
  return {
    evaluate(source: string) {
      run(ctx => ctx.unwrapResult(ctx.evalCode(source, 'page.js', { type: 'global' })))
    },
    dispatch(id: number, type: string) {
      const handle = vm.newNumber(id)
      const event = vm.newString(type)
      try {
        return run(ctx => ctx.unwrapResult(ctx.callFunction(dispatch, ctx.undefined, handle, event)))
      } finally {
        handle.dispose()
        event.dispose()
      }
    },
    get stopped() { return stopped },
    dispose() {
      if (!vm.alive) return
      dispatch.dispose()
      vm.dispose()
    },
  }
}
