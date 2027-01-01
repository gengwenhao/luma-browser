import postcss from 'postcss'
import type { QuickJSContext, QuickJSHandle } from 'quickjs-emscripten'
import { attributes, canAttachShadow, checked, createDeclaration, customName, isCheckable, slotAssignments, textOf, selectedOptions, optionSelected, type Element, type PageDocument } from '../dom/index.ts'
import type { RuntimeHost } from './index.ts'
import type { databaseBindings } from './database.ts'
import { createIntl } from './intl.ts'
import { windowNames } from './names.ts'

export function createBridge(vm: QuickJSContext, doc: PageDocument, host: RuntimeHost,
  execution: { database: ReturnType<typeof databaseBindings>; currentScript: number; written: number
    inlineScript(id: number, source: string): void; layoutTime<T>(read: () => T): T }) {
  const { database } = execution
  const intl = createIntl()
  const sheets = new Map<number, { css: string }>()
  // A new shadow root or a slot reassignment affects the host's subtree,
  // without invalidating the styles of every other component in the page.
  function invalidateScope(root: Element) {
    if (doc.invalidateLayout && root !== doc.documentElement) doc.invalidateLayout(root)
    else doc.revision++
  }
  const decoders = new Map<number, TextDecoder>()
  const names = windowNames(doc)
  let totalWritten = 0
  let messages = 0
  function account(length: number) {
    // Nested scripts and microtasks share one allowance. Also bound the whole
    // document, without charging a failed write to every subsequent callback.
    if (length > 512 * 1024 || execution.written + length > 1024 * 1024 || totalWritten + length > 6 * 1024 * 1024) {
      throw new Error('DOM update limit exceeded')
    }
    execution.written += length
    totalWritten += length
  }
  // Only primitives cross the boundary. The script cannot request a host object.
  const number = (handle: QuickJSHandle) => vm.getNumber(handle)
  const string = (handle: QuickJSHandle) => vm.getString(handle)
  // The QuickJS C string adapter stops at NUL and removes a leading BOM.
  // Encode DOM strings in both directions, including unpaired surrogates.
  function domString(handle: QuickJSHandle) {
    const value: unknown = JSON.parse(string(handle))
    if (typeof value !== 'string') throw new TypeError('Expected a DOM string')
    return value
  }
  function classTokens(value: string) {
    const text = doc.compatMode === 'BackCompat' ? value.replace(/[A-Z]/g, c => c.toLowerCase()) : value
    return text.match(/[^\t\n\f\r ]+/g) ?? []
  }
  function withBuffer<T>(source: QuickJSHandle, max: number, read: (bytes: Uint8Array) => T) {
    const buffer = vm.getArrayBuffer(source)
    try {
      if (buffer.value.byteLength > max) throw new TypeError('Buffer too large')
      return read(buffer.value)
    } finally { buffer.dispose() }
  }
  // A single detached declaration per page is sufficient. Read from the actual
  // style attribute after DOM writes, including direct setAttribute() calls.
  let declaration: ReturnType<typeof createDeclaration> | undefined
  let cssText = ''
  const bridge: Record<string, (...args: QuickJSHandle[]) => QuickJSHandle | void> = {
    canvas: (id, op, payload, source, data) => {
      const command = (bytes?: Uint8Array) => host.canvas?.(number(id), string(op), string(payload), number(source), bytes) ?? 'null'
      try {
        const result = data ? withBuffer(data, 16 * 1024 * 1024, command) : command()
        return typeof result === 'string' ? vm.newString(result) : vm.newArrayBuffer(Uint8Array.from(result).buffer)
      } catch (error) {
        return vm.newString(JSON.stringify({ error: error instanceof DOMException ? error.name : 'TypeError' }))
      }
    },
    declaration: (id, op, key, data, priority) => execution.layoutTime(() => {
      const action = string(op), name = string(key)
      const source = doc.node(number(id)).attrs.style ?? ''
      const style = declaration ??= createDeclaration()
      if (action === 'supports') return vm.newString(JSON.stringify(name in style))
      if (action === 'keyframe') {
        const value = domString(data)
        if (value.length > 2048) return vm.newString('')
        style.cssText = ''
        style.setProperty(name, value)
        const parsed = style.getPropertyValue(name)
        style.cssText = cssText = ''
        return vm.newString(parsed)
      }
      if (source !== cssText) {
        style.cssText = source
        cssText = source
      }
      if (action === 'names') return vm.newString(JSON.stringify(Array.from(style)))
      if (action === 'value') return vm.newString(JSON.stringify(style.getPropertyValue(name)))
      if (action === 'priority') return vm.newString(JSON.stringify(style.getPropertyPriority(name)))
      if (action === 'text') return vm.newString(JSON.stringify(style.cssText))
      const value = domString(data)
      if (value.length > 512 * 1024) throw new Error('DOM update limit exceeded')
      const before = style.cssText
      if (action === 'replace') style.cssText = value
      else style.setProperty(name, value, string(priority))
      cssText = style.cssText
      return vm.newString(JSON.stringify(action === 'replace' || cssText !== before ? cssText : null))
    }),
    customName: name => vm.newNumber(Number(customName(domString(name)))),
    defined: id => {
      const node = doc.node(number(id))
      node.defined = true
      invalidateScope(node)
      if (node.styleRevision != null) node.styleRevision = doc.revision
      if (node.parent) node.parent.childStyleRevision = doc.revision
    },
    find: (key, mode, root) => {
      const scope = root && number(root) ? doc.node(number(root)) : undefined
      const kind = number(mode), query = domString(key)
      if (kind === 5) return vm.newString(JSON.stringify(names.lookup(query)))
      if (kind === 6) {
        // Custom element reactions use shadow-including tree order. Take the
        // snapshot before any constructor can move a sibling or attach a root.
        const result: number[] = []
        function collect(node: Element) {
          if ((query ? node.tag === query : node.tag.includes('-')) && node.namespace === 'http://www.w3.org/1999/xhtml') result.push(node.nodeId)
          if (node.shadowRoot) collect(node.shadowRoot)
          for (const child of node.children) if (typeof child !== 'string') collect(child)
        }
        collect(scope ?? doc.documentElement)
        return vm.newString(JSON.stringify(result))
      }
      if (kind === 3 && scope) return vm.newNumber(Number(doc.matches(scope, query)))
      if (kind === 2 || kind === 4) {
        // Filter in the host before allocating guest wrappers. Class tokens can
        // contain punctuation and need not be valid CSS identifiers.
        const classes = kind === 4 ? [...new Set(classTokens(query))] : null
        if (classes?.length === 0) return vm.newString('[]')
        const nodes = doc.querySelectorAll(classes ? '[class]' : query, scope)
        const matches = classes ? nodes.filter(node => {
          const names = new Set(classTokens(node.attrs.class ?? ''))
          return classes.length <= names.size && classes.every(name => names.has(name))
        }) : nodes
        return vm.newString(JSON.stringify(matches.map(node => node.nodeId)))
      }
      const node = kind ? doc.getElementById(query) : doc.querySelector(query, scope)
      return vm.newNumber(node?.nodeId ?? 0)
    },
    read: (handle, property) => {
      const id = number(handle)
      const name = string(property)
      if (id === 0) {
        if (name === 'windowNames') return vm.newString(names.update(doc.documentElement, true) ?? '')
        if (name === 'declarativeRoots') return vm.newString(JSON.stringify(doc.declarativeRoots ?? []))
        if (name === 'compatMode') return vm.newString(doc.compatMode ?? 'CSS1Compat')
        if (name === 'revision') return vm.newNumber(doc.revision)
        if (name === 'historyLength') return vm.newNumber(host.historyLength())
        if (name === 'historyState') return vm.newNumber(host.historyState())
        if (name === 'currentScript') return vm.newNumber(execution.currentScript)
        if (name === 'cookies') return vm.newString(JSON.stringify(host.cookies?.(host.address()) ?? []))
        if (name === 'cookie') return vm.newString(host.cookie?.(host.address()) ?? '')
        if (name === 'title') return vm.newString(JSON.stringify(doc.title))
        if (name === 'language') return vm.newString(navigator.language)
        if (name === 'userAgent') return vm.newString(host.userAgent)
        if (name === 'timeOrigin') return vm.newNumber(performance.timeOrigin + host.startedAt)
        if (name === 'resources') {
          const records = host.timings?.splice(0) ?? []
          return vm.newString(JSON.stringify(records.map(([url, type, start, end]) => [url, type, start - host.startedAt, end - host.startedAt])))
        }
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
      if (name === 'slots') {
        let root = node
        while (root.parent) root = root.parent
        const scopes = []
        for (const scope of [node.shadowRoot, root]) {
          if (!scope?.host) continue
          const groups = slotAssignments(scope, doc.childNodes(scope.host))
          scopes.push([scope.nodeId, ...Array.from(groups, ([slot, list]) => [slot.nodeId, ...list.map(n => n.nodeId)])])
        }
        return vm.newString(JSON.stringify(scopes))
      }
      if (name === 'canAttachShadow') return vm.newNumber(Number(canAttachShadow(node)))
      if (name === 'controls') {
        let root = node
        while (root.parent) root = root.parent
        const controls: number[] = [], images: number[] = [], fields = new Set<string>()
        const elements = root === doc.documentElement ? doc.elements() : doc.querySelectorAll('*', root)
        for (const field of elements) {
          if (doc.formOwner(field.nodeId) !== node) continue
          if (field.tag === 'input' && field.attrs.type?.toLowerCase() === 'image') continue
          if (field.attrs.id) fields.add(field.attrs.id)
          if (field.attrs.name) fields.add(field.attrs.name)
          if (field.tag === 'img') images.push(field.nodeId)
          else controls.push(field.nodeId)
        }
        return vm.newString(JSON.stringify([controls, images, [...fields]]))
      }
      if (name === 'picture') return vm.newString(JSON.stringify(node.picture ?? null))
      if (name === 'loading') return vm.newNumber(Number(!!node.picture?.pending))
      if (name === 'identity') {
        let handlers: [string, string][] | undefined
        for (const key in node.attrs) if (key.startsWith('on')) (handlers ??= []).push([key.slice(2), node.attrs[key]!])
        return vm.newString(JSON.stringify([node.tag, node.namespace || null, node.prefix, node.xmlName, node.parent?.nodeId, handlers]))
      }
      if (name === 'prolog') return vm.newString(JSON.stringify(node.prolog ?? []))
      if (name === 'first' || name === 'last') {
        return vm.newNumber(doc.childNodes(node).at(name === 'first' ? 0 : -1)?.nodeId ?? 0)
      }
      if (name === 'previous' || name === 'next') {
        const siblings = node.parent && doc.childNodes(node.parent)
        const index = siblings?.indexOf(node) ?? -1
        return vm.newNumber(siblings?.[index + (name === 'next' ? 1 : -1)]?.nodeId ?? 0)
      }
      if (name === 'children') return vm.newString(JSON.stringify(doc.childNodes(node).map(child => child.nodeId)))
      if (name === 'attributes') return vm.newString(JSON.stringify(attributes(node)))
      if (name === 'attributeNames') return vm.newString(JSON.stringify(Object.keys(node.attrs)))
      if (name === 'parent') return vm.newNumber(node.parent?.nodeId ?? 0)
      if (name === 'textContent') return vm.newString(JSON.stringify(textOf(node)))
      if (name === 'selectedOptions') return vm.newString(JSON.stringify(selectedOptions(node).map(option => option.nodeId)))
      if (name === 'selected') return vm.newNumber(Number(optionSelected(node)))
      if (name === 'checked') return vm.newNumber(Number(checked(node)))
      if (name === 'value') return vm.newString(JSON.stringify(node.value ?? node.attrs.value ?? (isCheckable(node) ? 'on' : '')))
      if (name === 'hidden') return vm.newString('hidden' in node.attrs ? 'hidden' : '')
      if (name.startsWith('attr.') || name.startsWith('attribute.')) {
        const detail = name.startsWith('attribute.')
        const key = name.slice(detail ? 10 : 5)
        const list = node.attributeList
        if (list) {
          const match = list.find(attr => attr.name === key)
          return match ? vm.newString(JSON.stringify(detail ? match : match.value)) : vm.null
        }
        if (!Object.hasOwn(node.attrs, key)) return vm.null
        const value = node.attrs[key]!
        return vm.newString(JSON.stringify(detail ? { name: key, namespace: null, value } : value))
      }
      if (Object.hasOwn(node.attrs, name)) return vm.newString(JSON.stringify(node.attrs[name]!))
      return vm.newString('')
    },
    write: (handle, property, data, ns) => {
      const id = number(handle)
      const name = string(property)
      const value = domString(data)
      const namespace = ns ? domString(ns) || null : undefined
      account(name.length + value.length + (namespace?.length ?? 0))
      let changed
      if (name === 'adoptedStyle') {
        const root = id === 0 ? doc.documentElement : doc.node(id)
        if (id && !root.host) throw new Error('Invalid style scope')
        root.adoptedStyles = value ? value.split(',').map(key => {
          const sheet = sheets.get(Number(key))
          if (!sheet) throw new Error('Unknown stylesheet')
          return sheet
        }) : []
        invalidateScope(root.host ?? root)
      } else if (id === 0 && name === 'cookie') {
        if (value.length <= 4096) host.cookie?.(host.address(), value)
        return
      } else if (id === 0) doc.title = value.replace(/\s+/g, ' ').trim().slice(0, 180)
      else {
        const content = name === 'textContent' || name === 'innerHTML'
        if (content || !namespace && /^(?:attr\.|remove\.)?(id|name)$/.test(name)) {
          changed = names.update(doc.node(id), content, () => doc.change(id, name, value, namespace))
        } else doc.change(id, name, value, namespace)
        if (!namespace && /^(?:attr|remove)\.(width|height)$/.test(name) && doc.node(id).tag === 'canvas') {
          host.canvas?.(id, 'resize', '[]', 0)
        }
        if (/^(?:attr|remove)\.(?:xlink:)?href$/.test(name) && doc.node(id).tag === 'image') host.image(id)
        else if (!namespace && /^(?:attr|remove)\.(?:src|srcset|sizes|type|media|loading)$/.test(name)) {
          const node = doc.node(id)
          if (node.tag === 'img') host.image(id)
          if (node.tag === 'source' && node.parent?.tag === 'picture') host.image(node.parent.nodeId)
        } else if (name === 'innerHTML' && /<(?:img|image)\b/i.test(value)) {
          const node = doc.node(id)
          if (node.tag !== 'template') for (const img of doc.querySelectorAll('img,image', node)) host.image(img.nodeId)
        }
      }
      host.trace?.({ phase: 'write', node: id, revision: doc.revision })
      if (changed) return vm.newString(changed)
    },
    assign: (id, list) => {
      const slot = doc.node(number(id))
      if (slot.tag !== 'slot') throw new TypeError('Invalid slot')
      const children = (JSON.parse(string(list)) as number[]).map(key => doc.node(key))
      const changed = new Set([slot])
      for (const child of slot.assigned ?? []) child.manualSlot = undefined
      for (const child of children) {
        if (child.manualSlot) changed.add(child.manualSlot)
        child.manualSlot = slot
      }
      for (const previous of changed) previous.assigned = previous.assigned?.filter(n => n.manualSlot === previous)
      slot.assigned = children
      for (const target of changed) invalidateScope(target)
      return vm.newString(JSON.stringify(Array.from(changed, n => n.nodeId)))
    },
    mutate: (action, id, value, reference) => {
      const op = string(action)
      if (op === 'parseHTML') {
        const markup = domString(value)
        account(markup.length + 1)
        return vm.newNumber(doc.parseHTML(markup).nodeId)
      }
      if (op === 'create') {
        const fields: unknown = JSON.parse(string(value))
        if (!Array.isArray(fields)) throw new TypeError('Expected an element name')
        const [local, namespace, prefix] = fields
        if (typeof local !== 'string' || typeof namespace !== 'string' || prefix !== null && typeof prefix !== 'string') {
          throw new TypeError('Invalid element name')
        }
        account(local.length + namespace.length + (prefix?.length ?? 0) + 1)
        return vm.newNumber(doc.createElement(local, namespace, prefix ?? undefined).nodeId)
      }
      if (op === '#text' || op === '#comment' || op === '#document-fragment') {
        const data = domString(value)
        const xmlName = reference && string(reference)
        account(data.length + (xmlName?.length ?? 0) + 1)
        return vm.newNumber(doc.createData(op, data, xmlName).nodeId)
      }
      const node = doc.node(number(id))
      if (op === 'clone') return vm.newNumber(doc.clone(node, !!number(value)).nodeId)
      if (op === 'content') return vm.newNumber(doc.templateContent(node).nodeId)
      const child = doc.node(number(value))
      const previous = child.parent
      let changed
      if (op === 'shadow') {
        if (node.shadowRoot || child.tag !== '#document-fragment' || child.host || child.parent) throw new Error('Invalid shadow root')
        node.shadowRoot = child
        child.host = node
        child.manual = !!reference && !!number(reference)
        invalidateScope(node)
      } else if (op === 'remove') {
        if (child.parent !== node) throw new Error('Not a child')
        changed = names.update(child, true, () => doc.remove(child))
      } else if (op === 'insert') {
        let depth = 0
        for (let ancestor: typeof node | undefined = node; ancestor; ancestor = ancestor.parent ?? ancestor.host) {
          if (ancestor === child || ++depth > 128) throw new Error('Invalid insertion')
        }
        const before = reference && number(reference) ? doc.node(number(reference)) : undefined
        changed = names.update(child, true, () => doc.insert(node, child, before))
      }
      if (child.tag === 'source') {
        if (previous?.tag === 'picture' && previous !== node) host.image(previous.nodeId)
        if (node.tag === 'picture') host.image(node.nodeId)
      } else if (child.tag === 'img' || child.tag === 'image') host.image(child.nodeId)
      host.trace?.({ phase: 'write', node: node.nodeId, revision: doc.revision })
      if (changed) return vm.newString(changed)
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
      const text = withBuffer(source, 4 * 1024 * 1024, bytes => decoder.decode(bytes, { stream: more }))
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
    url: data => {
      // JSON preserves NUL and leading BOM across the VM's C string interface.
      const [input, base, key, value] = JSON.parse(string(data))
      let address = new URL(input, base ?? undefined)
      if (key) {
        if (!['href', 'host', 'hostname', 'protocol', 'port', 'pathname', 'search', 'hash', 'username', 'password'].includes(key)) {
          throw new TypeError('Unknown URL property')
        }
        Reflect.set(address, key, value)
      }
      // URL Standard, opaque path state. Older Node parsers leave the space
      // immediately before a query or fragment unescaped.
      if (!address.host && !address.pathname.startsWith('/') && address.pathname.endsWith(' ')) {
        const end = address.protocol.length + address.pathname.length
        if (end < address.href.length) address = new URL(address.href.slice(0, end - 1) + '%20' + address.href.slice(end))
      }
      const { href, origin, host, hostname, protocol, port, pathname, search, hash, username, password } = address
      return vm.newString(JSON.stringify({ href, origin, host, hostname, protocol, port, pathname, search, hash, username, password }))
    },
    params: (data, serialize) => {
      const raw = string(data)
      if (raw.length > 256 * 1024) throw new RangeError('Query too long')
      if (!number(serialize)) return vm.newString(JSON.stringify([...new URLSearchParams(JSON.parse(raw))]))
      const entries: unknown = JSON.parse(raw)
      if (!Array.isArray(entries) || !entries.every(pair => Array.isArray(pair) && pair.length === 2 &&
        pair.every(part => typeof part === 'string'))) throw new TypeError('Invalid search parameters')
      return vm.newString(new URLSearchParams(entries).toString())
    },
    databaseTypes: () => vm.newString(database.schema),
    database: (id, action, key, input, range) =>
      vm.newString(database.call(number(id), string(action), string(key), string(input), number(range))),
    storage: (area, op, key, value) => {
      const result = host.storage(!!number(area), string(op), key ? string(key) : '', value ? string(value) : '')
      return result === null ? vm.null : vm.newString(result)
    },
    timer: (id, delay) => vm.newNumber(Number(host.timer(number(id), number(delay)))),
    timerScript: source => {
      const code = domString(source)
      if (code.length > 512 * 1024) throw new RangeError('Timer source too long')
      execution.inlineScript(0, code)
    },
    history: (url, replace) => host.history(string(url), Boolean(number(replace))),
    go: delta => host.go(number(delta)),
    submit: id => {
      const address = host.address()
      const url = doc.formURL(number(id), address)
      if (url && url.origin === new URL(address).origin) host.navigate(url.href, false)
    },
    navigate: (url, replace) => host.navigate(string(url), Boolean(number(replace))),
    reload: () => host.reload(),
    scroll: (y, x, relative, behavior) => host.scroll(number(y), number(x), !!number(relative), string(behavior)),
    scrollElement: (id, x, y, relative, behavior) =>
      host.scrollElement(number(id), number(x), number(y), !!number(relative), string(behavior)),
    log: (level, message) => {
      if (++messages > 256) return
      const event = string(level)
      host.trace?.({ phase: 'console', event })
      // A website's text stays out of the terminal unless an embedder explicitly consumes it.
      host.onConsole?.(event, string(message).slice(0, 1024).replace(/[\u0000-\u001f\u007f-\u009f]/g, ' '))
    },
    report: (value, diagnostic) => host.report(string(value), !!diagnostic && !!number(diagnostic)),
    listen: (id, flag, pointer, wheel) => host.listen(number(id), !!number(flag), !!number(pointer), !!number(wheel)),
    observe: flag => host.observe(!!number(flag)),
    queueIntersections: () => host.queueIntersections(),
    measure: (id, kind) => vm.newString(execution.layoutTime(() => host.measure(number(id), string(kind)))),
    inlineScript: id => {
      const node = doc.node(number(id))
      if (node.tag === 'script') execution.inlineScript(node.nodeId, textOf(node))
    },
    loadScript: id => vm.newNumber(Number(host.loadScript(number(id)))),
    javaScriptType: type => vm.newNumber(Number(host.javaScriptType(string(type)))),
    createFont: (family, src, weight, style, range) => {
      const size = string(family).length + string(src).length + string(weight).length + string(style).length + string(range).length
      account(size + 1)
      if (size > 32768) return vm.newNumber(0)
      return vm.newNumber(host.createFont(string(family), string(src), string(weight), string(style), string(range)))
    },
    attachFont: (id, enabled) => host.attachFont(number(id), !!number(enabled)),
    loadFont: id => host.loadFont(number(id)),
    loadModule: (id, base, name) => host.loadModule(number(id), string(base), string(name)),
    request: (id, url, method, redirect, headers, include, data) => {
      const body = data && withBuffer(data, 256 * 1024, bytes => Uint8Array.from(bytes))
      host.request(number(id), string(url), string(method), string(redirect), headers && string(headers), body, !!include && !!number(include))
    },
    animation: (id, cancel) => vm.newNumber(Number(host.animation(number(id), !!number(cancel)))),
    animatedStyle: (id, data) => {
      const node = doc.node(number(id))
      const text = string(data)
      if (text.length > 32768) throw new RangeError('Animation style too large')
      node.animated = text ? JSON.parse(text) : undefined
      invalidateScope(node)
      if (node.styleRevision != null) node.styleRevision = doc.revision
    },
  }
  const api = vm.newObject()
  for (const [name, fn] of Object.entries(bridge)) {
    vm.newFunction(name, fn).consume(handle => vm.setProp(api, name, handle))
  }
  return api
}
