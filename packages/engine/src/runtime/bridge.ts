import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten'
import { textOf, type PageDocument } from '../dom/index.ts'
import type { RuntimeHost } from './index.ts'

export function createBridge(vm: QuickJSContext, doc: PageDocument, host: RuntimeHost) {
  let written = 0
  let messages = 0
  // Only primitives cross the boundary. The script cannot request a host object.
  const number = (handle: QuickJSHandle) => vm.getNumber(handle)
  const string = (handle: QuickJSHandle) => vm.getString(handle)
  const bridge: Record<string, (...args: QuickJSHandle[]) => QuickJSHandle | void> = {
    find: (key, mode, root) => {
      const scope = root && number(root) ? doc.node(number(root)) : undefined
      if (number(mode) === 2) {
        const ids = doc.querySelectorAll(string(key), scope).map(node => node.nodeId)
        return vm.newString(JSON.stringify(ids))
      }
      const node = number(mode) ? doc.getElementById(string(key)) : doc.querySelector(string(key), scope)
      return vm.newNumber(node?.nodeId ?? 0)
    },
    read: (handle, property) => {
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
      if (name === 'parent') return vm.newNumber(node.parent?.nodeId ?? 0)
      if (name === 'textContent') return vm.newString(textOf(node))
      if (name === 'tagName') return vm.newString(node.tag.toUpperCase())
      if (name === 'value') return vm.newString(node.value ?? '')
      if (name === 'hidden') return vm.newString('hidden' in node.attrs ? 'hidden' : '')
      if (name.startsWith('style.')) {
        const key = name.slice(6)
        return vm.newString(doc.inlineStyle?.(id, key) ?? node.style?.[key] ?? '')
      }
      const key = name.startsWith('attr.') ? name.slice(5) : name
      if (Object.hasOwn(node.attrs, key)) return vm.newString(node.attrs[key]!)
      return name.startsWith('attr.') ? vm.null : vm.newString('')
    },
    write: (handle, property, data) => {
      const id = number(handle)
      const name = string(property)
      const value = string(data)
      written += name.length + value.length
      if (written > 512 * 1024) throw new Error('DOM update limit exceeded')
      if (id === 0) doc.title = value.replace(/\s+/g, ' ').trim().slice(0, 180)
      else doc.change(id, name, value)
      host.trace?.({ phase: 'write', node: id, revision: doc.revision })
    },
    mutate: (action, id, value) => {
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
      host.trace?.({ phase: 'write', node: parent.nodeId, revision: doc.revision })
    },
    encode: value => {
      const bytes = new TextEncoder().encode(string(value))
      if (bytes.length > 1024 * 1024) throw new Error('Text too long')
      return vm.newArrayBuffer(bytes.buffer)
    },
    url: (input, base, property, value) => {
      const address = new URL(string(input), base ? string(base) : undefined)
      if (property) {
        const key = string(property)
        if (!['href', 'host', 'hostname', 'protocol', 'port', 'pathname', 'search', 'hash', 'username', 'password'].includes(key)) {
          throw new TypeError('Unknown URL property')
        }
        Reflect.set(address, key, string(value))
      }
      const { href, origin, host, hostname, protocol, port, pathname, search, hash, username, password } = address
      return vm.newString(JSON.stringify({ href, origin, host, hostname, protocol, port, pathname, search, hash, username, password }))
    },
    params: (data, serialize) => {
      const raw = string(data)
      if (raw.length > 256 * 1024) throw new RangeError('Query too long')
      if (!number(serialize)) return vm.newString(JSON.stringify([...new URLSearchParams(raw)]))
      const entries: unknown = JSON.parse(raw)
      if (!Array.isArray(entries) || !entries.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(part => typeof part === 'string'))) throw new TypeError('Invalid search parameters')
      return vm.newString(new URLSearchParams(entries).toString())
    },
    timer: (id, delay) => vm.newNumber(Number(host.timer(number(id), number(delay)))),
    history: (url, replace) => host.history(string(url), Boolean(number(replace))),
    navigate: (url, replace) => host.navigate(string(url), Boolean(number(replace))),
    reload: () => host.reload(),
    log: (level, message) => {
      if (++messages > 256) return
      const event = string(level)
      host.trace?.({ phase: 'console', event })
      // A website's text stays out of the terminal unless an embedder explicitly consumes it.
      host.onConsole?.(event, string(message).slice(0, 1024).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))
    },
    report: value => host.report(string(value)),
    listen: (id, flag) => host.listen(number(id), !!number(flag)),
    observe: flag => host.observe(!!number(flag)),
    measure: (id, kind) => vm.newString(host.measure(number(id), string(kind))),
    request: (id, url, method) => host.request(number(id), string(url), string(method)),
    animation: (id, cancel) => vm.newNumber(Number(host.animation(number(id), !!number(cancel)))),
  }
  const api = vm.newObject()
  for (const [name, fn] of Object.entries(bridge)) {
    vm.newFunction(name, fn).consume(handle => vm.setProp(api, name, handle))
  }
  return api
}
