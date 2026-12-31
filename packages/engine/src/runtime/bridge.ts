import postcss from 'postcss'
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten'
import { checked, isCheckable, textOf, selectedOptions, optionSelected, type PageDocument } from '../dom/index.ts'
import type { RuntimeHost } from './index.ts'
import { createIntl } from './intl.ts'

export function createBridge(vm: QuickJSContext, doc: PageDocument, host: RuntimeHost, currentScript: () => number) {
  const intl = createIntl()
  const sheets = new Map<number, { css: string }>()
  const decoders = new Map<number, TextDecoder>()
  let written = 0
  let messages = 0
  function account(length: number) {
    written += length
    if (written > 512 * 1024) throw new Error('DOM update limit exceeded')
  }
  // Only primitives cross the boundary. The script cannot request a host object.
  const number = (handle: QuickJSHandle) => vm.getNumber(handle)
  const string = (handle: QuickJSHandle) => vm.getString(handle)
  function withBuffer<T>(source: QuickJSHandle, max: number, read: (bytes: Uint8Array) => T) {
    const buffer = vm.getArrayBuffer(source)
    try {
      if (buffer.value.byteLength > max) throw new TypeError('Buffer too large')
      return read(buffer.value)
    } finally { buffer.dispose() }
  }
  const bridge: Record<string, (...args: QuickJSHandle[]) => QuickJSHandle | void> = {
    find: (key, mode, root) => {
      const scope = root && number(root) ? doc.node(number(root)) : undefined
      if (number(mode) === 3 && scope) return vm.newNumber(Number(doc.matches(scope, string(key))))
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
        if (name === 'revision') return vm.newNumber(doc.revision)
        if (name === 'historyLength') return vm.newNumber(host.historyLength())
        if (name === 'historyState') return vm.newNumber(host.historyState())
        if (name === 'currentScript') return vm.newNumber(currentScript())
        if (name === 'cookies') return vm.newString(JSON.stringify(host.cookies?.(host.address()) ?? []))
        if (name === 'cookie') return vm.newString(host.cookie?.(host.address()) ?? '')
        if (name === 'title') return vm.newString(doc.title)
        if (name === 'language') return vm.newString(navigator.language)
        if (name === 'userAgent') return vm.newString(host.userAgent)
        if (name === 'timeOrigin') return vm.newNumber(performance.timeOrigin + host.startedAt)
        if (name === 'redirectCount') return vm.newNumber(host.redirectCount ?? 0)
        if (name === 'responseStart' || name === 'responseEnd') return vm.newNumber(performance.timeOrigin + (host[name] ?? host.startedAt))
        if (name === 'now') return vm.newNumber(performance.now() - host.startedAt)
        const url = new URL(host.address())
        const fields = { href: url.href, protocol: url.protocol, host: url.host, hostname: url.hostname,
          port: url.port, origin: url.origin, pathname: url.pathname, search: url.search, hash: url.hash }
        return vm.newString(fields[name as keyof typeof fields] ?? '')
      }
      const node = doc.node(id)
      if (name === 'connected') {
        let root = node
        while (root.parent || root.host) root = root.parent ?? root.host!
        return vm.newNumber(Number(root === doc.documentElement))
      }
      if (name === 'form') return vm.newNumber(doc.formOwner(id)?.nodeId ?? 0)
      if (name === 'picture') return vm.newString(JSON.stringify(node.picture ?? null))
      if (name === 'tag') return vm.newString(node.tag)
      if (name === 'namespace') return vm.newString(node.namespace ?? '')
      if (name === 'first' || name === 'last') {
        return vm.newNumber(doc.childNodes(node).at(name === 'first' ? 0 : -1)?.nodeId ?? 0)
      }
      if (name === 'previous' || name === 'next') {
        const siblings = node.parent && doc.childNodes(node.parent)
        const index = siblings?.indexOf(node) ?? -1
        return vm.newNumber(siblings?.[index + (name === 'next' ? 1 : -1)]?.nodeId ?? 0)
      }
      if (name === 'children') return vm.newString(JSON.stringify(doc.childNodes(node).map(child => child.nodeId)))
      if (name === 'attributes') return vm.newString(JSON.stringify(node.attrs))
      if (name === 'parent') return vm.newNumber(node.parent?.nodeId ?? 0)
      if (name === 'textContent') return vm.newString(textOf(node))
      if (name === 'selectedOptions') return vm.newString(JSON.stringify(selectedOptions(node).map(option => option.nodeId)))
      if (name === 'selected') return vm.newNumber(Number(optionSelected(node)))
      if (name === 'checked') return vm.newNumber(Number(checked(node)))
      if (name === 'value') return vm.newString(node.value ?? node.attrs.value ?? (isCheckable(node) ? 'on' : ''))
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
      account(name.length + value.length)
      if (name === 'adoptedStyle') {
        const root = id === 0 ? doc.documentElement : doc.node(id)
        if (id && !root.host) throw new Error('Invalid style scope')
        root.adoptedStyles = value ? value.split(',').map(key => {
          const sheet = sheets.get(Number(key))
          if (!sheet) throw new Error('Unknown stylesheet')
          return sheet
        }) : []
        doc.revision++
      } else if (id === 0 && name === 'cookie') {
        if (value.length <= 4096) host.cookie?.(host.address(), value)
        return
      } else if (id === 0) doc.title = value.replace(/\s+/g, ' ').trim().slice(0, 180)
      else {
        doc.change(id, name, value)
        if (/^(?:attr|remove)\.(?:src|srcset|sizes)$/.test(name)) host.image(id)
      }
      host.trace?.({ phase: 'write', node: id, revision: doc.revision })
    },
    mutate: (action, id, value, reference) => {
      const op = string(action)
      if (op === 'parseHTML') {
        const markup = string(value)
        account(markup.length + 1)
        return vm.newNumber(doc.parseHTML(markup).nodeId)
      }
      if (op === 'create') return vm.newNumber(doc.createElement(string(value), reference ? string(reference) : undefined).nodeId)
      if (op === '#text' || op === '#comment' || op === '#document-fragment') {
        const data = string(value)
        account(data.length + 1)
        return vm.newNumber(doc.createData(op, data).nodeId)
      }
      const node = doc.node(number(id))
      if (op === 'clone') return vm.newNumber(doc.clone(node, !!number(value)).nodeId)
      if (op === 'content') return vm.newNumber(doc.templateContent(node).nodeId)
      const child = doc.node(number(value))
      if (op === 'shadow') {
        if (node.shadowRoot || child.tag !== '#document-fragment' || child.host || child.parent) throw new Error('Invalid shadow root')
        node.shadowRoot = child
        child.host = node
        doc.revision++
      } else if (op === 'remove') {
        if (child.parent !== node) throw new Error('Not a child')
        doc.remove(child)
      } else if (op === 'insert') {
        let depth = 0
        for (let ancestor: typeof node | undefined = node; ancestor; ancestor = ancestor.parent ?? ancestor.host) {
          if (ancestor === child || ++depth > 128) throw new Error('Invalid insertion')
        }
        doc.insert(node, child, reference && number(reference) ? doc.node(number(reference)) : undefined)
      }
      host.trace?.({ phase: 'write', node: node.nodeId, revision: doc.revision })
    },
    sheet: (key, data) => {
      const id = number(key) || sheets.size + 1
      const css = string(data)
      account(css.length + 1)
      const sheet = sheets.get(id)
      if (sheet) {
        sheet.css = css
        doc.revision++
      } else sheets.set(id, { css })
      return vm.newNumber(id)
    },
    rules: value => {
      const css = string(value)
      if (css.length > 512 * 1024) throw new Error('Stylesheet too large')
      const rules = postcss.parse(css).nodes.filter(n => n.type === 'rule' || n.type === 'atrule')
      return vm.newString(JSON.stringify(rules.map(rule => [rule.toString(), rule.type === 'rule' ? rule.selector : ''])))
    },
    intl: (config, operation, data) => {
      const value = intl(string(config), string(operation), string(data))
      return value === undefined ? vm.undefined : vm.newString(JSON.stringify(value))
    },
    encode: value => {
      const bytes = new TextEncoder().encode(JSON.parse(string(value)))
      if (bytes.length > 2 * 1024 * 1024) throw new Error('Text too long')
      return vm.newArrayBuffer(bytes.buffer)
    },
    decode: (key, source, label, fatal, bom, stream) => {
      const id = number(key)
      const decoder = decoders.get(id) ?? new TextDecoder(string(label), { fatal: !!number(fatal), ignoreBOM: !!number(bom) })
      if (!id) return vm.newString(decoder.encoding)
      decoders.delete(id)
      const more = !!number(stream)
      if (more && decoders.size >= 32) throw new Error('Too many decoder streams')
      const text = withBuffer(source, 2 * 1024 * 1024, bytes => decoder.decode(bytes, { stream: more }))
      if (more) decoders.set(id, decoder)
      return vm.newString(JSON.stringify(text))
    },
    base64: (input, decode) => {
      const data: string = JSON.parse(string(input))
      if (data.length > 1024 * 1024) throw new Error('Input too large')
      return vm.newString(JSON.stringify(number(decode) ? atob(data) : btoa(data)))
    },
    random: length => {
      const size = number(length)
      if (!Number.isInteger(size) || size < 0 || size > 65536) throw new RangeError('Invalid byte count')
      return vm.newArrayBuffer(crypto.getRandomValues(new Uint8Array(size)).buffer)
    },
    uuid: () => vm.newString(crypto.randomUUID()),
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
    storage: (area, op, key, value) => {
      const result = host.storage(!!number(area), string(op), key ? string(key) : '', value ? string(value) : '')
      return result === null ? vm.null : vm.newString(result)
    },
    timer: (id, delay) => vm.newNumber(Number(host.timer(number(id), number(delay)))),
    history: (url, replace) => host.history(string(url), Boolean(number(replace))),
    go: delta => host.go(number(delta)),
    submit: id => {
      const address = host.address()
      const url = doc.formURL(number(id), address)
      if (url && url.origin === new URL(address).origin) host.navigate(url.href, false)
    },
    navigate: (url, replace) => host.navigate(string(url), Boolean(number(replace))),
    reload: () => host.reload(),
    scroll: y => host.scroll(number(y)),
    log: (level, message) => {
      if (++messages > 256) return
      const event = string(level)
      host.trace?.({ phase: 'console', event })
      // A website's text stays out of the terminal unless an embedder explicitly consumes it.
      host.onConsole?.(event, string(message).slice(0, 1024).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))
    },
    report: value => host.report(string(value)),
    listen: (id, flag, pointer) => host.listen(number(id), !!number(flag), !!number(pointer)),
    observe: flag => host.observe(!!number(flag)),
    measure: (id, kind) => vm.newString(host.measure(number(id), string(kind))),
    loadScript: id => host.loadScript(number(id)),
    loadModule: (id, base, name) => host.loadModule(number(id), string(base), string(name)),
    request: (id, url, method, redirect, headers, data) => {
      const body = data && withBuffer(data, 256 * 1024, bytes => Uint8Array.from(bytes))
      host.request(number(id), string(url), string(method), string(redirect), headers && string(headers), body)
    },
    animation: (id, cancel) => vm.newNumber(Number(host.animation(number(id), !!number(cancel)))),
  }
  const api = vm.newObject()
  for (const [name, fn] of Object.entries(bridge)) {
    vm.newFunction(name, fn).consume(handle => vm.setProp(api, name, handle))
  }
  return api
}
