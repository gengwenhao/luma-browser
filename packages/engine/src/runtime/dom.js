// Node identities live in the page. Only integer handles and primitive data cross the VM boundary.
((bridge, createEvents, installGeometry, installMutations, createComponents, installTraversal, installAttributes, htmlElements, installFiles, privateSlot) => {
  const { read, write, mutate } = bridge
  const find = (key, kind, root) => bridge.find(JSON.stringify(String(key)), kind, root)
  const ids = new WeakMap()
  const wrappers = new Map()
  // A fetch can outlive the script's last reference to new Image() or a
  // removed script. Release its target as the final event starts dispatch.
  const loading = new Map()
  const formTargets = privateSlot()
  let links
  // Mirror only edges between materialized wrappers. A live parent keeps its
  // children's listeners and expando properties alive, and a held child keeps
  // the rest of its detached tree alive. The numeric lookup must not pin it.
  function link(node, parent) {
    const data = links(node)
    if (data.parent === parent) return
    if (data.parent) links(data.parent).members.delete(node)
    data.parent = parent
    if (parent) (links(parent).members ??= new Set()).add(node)
  }
  function unlinkChildren(parent) {
    const data = links(parent)
    for (const child of data.members ?? []) links(child).parent = null
    data.members = undefined
    data.elements = undefined
  }
  function retained() {
    const live = []
    for (const [id, ref] of wrappers) {
      if (ref.deref()) live.push(id)
      else {
        wrappers.delete(id)
        scripts.delete(id)
      }
    }
    return JSON.stringify(live)
  }
  const owners = privateSlot()
  const documentNodes = new Set()
  const shadows = privateSlot()
  const assignedSlots = privateSlot()
  const slotGroups = privateSlot()
  let hasShadows = false
  const declarative = new WeakSet()
  // Only script elements created through the DOM API are eligible, never parsed innerHTML.
  const scripts = new Set()
  function prepareScript(node) {
    const id = ids.get(node)
    if (!scripts.has(id) || node.ownerDocument !== doc || !node.isConnected) return
    const type = node.type.trim().toLowerCase()
    if (type !== 'module' && (node.noModule || type && !bridge.javaScriptType(type))) return
    if (node.hasAttribute('src') || type === 'module' && node.textContent) {
      scripts.delete(id)
      if (bridge.loadScript(id)) loading.set(id, node)
      else queueMicrotask(() => node.dispatchEvent(new Event('error')))
    } else if (node.textContent) {
      scripts.delete(id)
      bridge.inlineScript(id)
    }
  }
  const events = createEvents(wrap, bridge, preActivate, ids, assignedSlots, privateSlot, loading)
  const { start, eventProperty, watchChange, setHandler, reportError } = events
  const geometry = installGeometry(ids, bridge, wrap, { eventProperty, watchChange, privateSlot })
  const mutations = installMutations(bridge.report, snapshot, privateSlot)
  const html = 'http://www.w3.org/1999/xhtml'
  const svg = 'http://www.w3.org/2000/svg'
  const math = 'http://www.w3.org/1998/Math/MathML'
  const dataKey = key => 'data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  class DOMStringMap {}
  function dataset(node) {
    const valid = key => typeof key === 'string' && !/-[a-z]/.test(key)
    const get = key => valid(key) ? node.getAttribute(dataKey(key)) : null
    return new Proxy(new DOMStringMap(), {
      get(target, key) { return get(key) ?? Reflect.get(target, key) },
      has(target, key) { return key in target || get(key) !== null },
      set(target, key, value) {
        if (typeof key === 'symbol') return Reflect.set(target, key, value)
        if (!valid(key)) throw new DOMException('Invalid dataset key', 'SyntaxError')
        node.setAttribute(dataKey(key), value)
        return true
      },
      deleteProperty(target, key) {
        if (valid(key)) node.removeAttribute(dataKey(key))
        return Reflect.deleteProperty(target, key)
      },
      ownKeys(target) {
        const keys = node.getAttributeNames().filter(name => name.startsWith('data-') && !/[A-Z]/.test(name))
          .map(name => name.slice(5).replace(/-([a-z])/g, (_, letter) => letter.toUpperCase()))
        return keys.concat(Reflect.ownKeys(target))
      },
      getOwnPropertyDescriptor(target, key) {
        const value = get(key)
        return value === null ? Reflect.getOwnPropertyDescriptor(target, key)
          : { value, enumerable: true, writable: true, configurable: true }
      },
    })
  }
  const get = (node, key) => read(ids.get(node), key)
  const set = (node, key, value) => syncNames(write(ids.get(node), key, JSON.stringify(String(value ?? ''))))
  const asNode = value => value instanceof Node ? value : new Text(String(value))
  function convert(items) {
    if (items.length === 1) return asNode(items[0])
    const fragment = new DocumentFragment()
    for (const node of items.map(asNode)) fragment.appendChild(node)
    return fragment
  }
  let focused

  class Node extends EventTarget {
    #links = {}
    static { links = node => (formTargets.get(node) ?? node).#links }
    get ownerDocument() { return this.nodeType === 9 ? null : owners.get(this) ?? doc }
    get baseURI() { return this.ownerDocument && this.ownerDocument !== doc ? this.ownerDocument.URL : location.href }
    get parentNode() {
      if (this === doc) return null
      return documentNodes.has(this) ? doc : wrap(get(this, 'parent'))
    }
    get parentElement() { const p = this.parentNode; return p?.nodeType === 1 ? p : null }
    get childNodes() {
      if (!childLists.has(this)) {
        const list = this instanceof Document ? indexed : live
        childLists.set(this, list(new NodeList(), () => childrenOf(this)))
      }
      return childLists.get(this)
    }
    get firstChild() { return this === doc ? childrenOf(doc)[0] : wrap(get(this, 'first')) }
    get lastChild() { return this === doc ? childrenOf(doc).at(-1) : wrap(get(this, 'last')) }
    get previousSibling() {
      if (this === doc) return null
      if (!documentNodes.has(this)) return wrap(get(this, 'previous'))
      const list = childrenOf(doc)
      return list[list.indexOf(this) - 1] ?? null
    }
    get nextSibling() {
      if (this === doc) return null
      if (!documentNodes.has(this)) return wrap(get(this, 'next'))
      const list = childrenOf(doc)
      return list[list.indexOf(this) + 1] ?? null
    }
    get isConnected() {
      if (this.nodeType === 9 || documentNodes.has(this)) return true
      return this.ownerDocument === doc ? !!get(this, 'connected') : this.getRootNode({ composed: true }).nodeType === 9
    }
    getRootNode(options) {
      let node = this, parent
      while ((parent = node.parentNode ?? (options?.composed && node instanceof ShadowRoot && node.host))) node = parent
      return node
    }
    contains(node) {
      for (let n = node; n; n = n.parentNode) if (n === this) return true
      return false
    }
    compareDocumentPosition(other) {
      if (!(other instanceof Node)) throw new TypeError('Expected a node')
      if (other === this) return 0
      const parents = node => {
        const path = []
        for (; node; node = node.parentNode) path.push(node)
        return path
      }
      const a = parents(this), b = parents(other)
      if (a.at(-1) !== b.at(-1)) {
        const order = ids.get(a.at(-1)) < ids.get(b.at(-1)) ? Node.DOCUMENT_POSITION_FOLLOWING : Node.DOCUMENT_POSITION_PRECEDING
        return Node.DOCUMENT_POSITION_DISCONNECTED | Node.DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC | order
      }
      while (a.length && b.length && a.at(-1) === b.at(-1)) { a.pop(); b.pop() }
      if (!a.length) return Node.DOCUMENT_POSITION_FOLLOWING | Node.DOCUMENT_POSITION_CONTAINED_BY
      if (!b.length) return Node.DOCUMENT_POSITION_PRECEDING | Node.DOCUMENT_POSITION_CONTAINS
      for (let n = a.at(-1).nextSibling; n; n = n.nextSibling) if (n === b.at(-1)) return Node.DOCUMENT_POSITION_FOLLOWING
      return Node.DOCUMENT_POSITION_PRECEDING
    }
    isSameNode(node) { return this === node }
    isEqualNode(other) {
      if (this === other) return true
      if (!ids.has(other) || this.nodeType !== other.nodeType || this.nodeName !== other.nodeName ||
          this.namespaceURI !== other.namespaceURI || this.nodeValue !== other.nodeValue) return false
      if (this.nodeType === 1) {
        const attrs = [...this.attributes]
        if (attrs.length !== other.attributes.length || attrs.some(a => other.getAttribute(a.name) !== a.value)) return false
      }
      const a = childrenOf(this), b = childrenOf(other)
      return a.length === b.length && a.every((child, index) => child.isEqualNode(b[index]))
    }
    hasChildNodes() { return !!this.firstChild }
    get nodeValue() { return null }
    set nodeValue(value) {}
    get textContent() { return this === doc ? null : JSON.parse(get(this, 'textContent')) }
    set textContent(value) {
      if (this === doc) return
      if (this instanceof CharacterData) { this.data = value ?? ''; return }
      replaceContent(this, 'textContent', value)
    }
    cloneNode(deep = false) {
      return clone(this, this.ownerDocument, deep)
    }
    appendChild(node) { return this.insertBefore(node, null) }
    insertBefore(node, ref) { return insert(this, node, ref) }
    removeChild(node) {
      if (this === doc && documentNodes.has(node) && node !== doc.documentElement) {
        const change = { removedNodes: [node], previousSibling: node.previousSibling, nextSibling: node.nextSibling }
        documentNodes.delete(node)
        mutations.record(this, 'childList', change)
        return node
      }
      if (!ids.has(node) || node.parentNode !== this || this === doc) throw new Error('Not a child')
      const change = mutations.active() && { removedNodes: [node], previousSibling: node.previousSibling, nextSibling: node.nextSibling }
      preRemove(node)
      syncNames(mutate('remove', ids.get(this), ids.get(node)))
      link(node, null)
      links(this).elements = undefined
      syncSlots(this)
      if (components.active && this.isConnected) components.connect(node, false)
      if (change) mutations.record(this, 'childList', change)
      return node
    }
    replaceChild(node, old) {
      if (node !== old) { this.insertBefore(node, old); this.removeChild(old) }
      return old
    }
    remove() { this.parentNode?.removeChild(this) }
    before(...items) { for (const item of items) this.parentNode?.insertBefore(asNode(item), this) }
    after(...items) { const next = this.nextSibling; for (const item of items) this.parentNode?.insertBefore(asNode(item), next) }
    replaceWith(...items) { this.before(...items); if (!items.includes(this)) this.remove() }
  }
  const types = { ELEMENT_NODE: 1, ATTRIBUTE_NODE: 2, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9,
    DOCUMENT_TYPE_NODE: 10, DOCUMENT_FRAGMENT_NODE: 11,
    DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4,
    DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32 }
  Object.assign(Node, types)
  Object.assign(Node.prototype, types)

  function validateInsertion(parent, node, added, ref, replace = false) {
    const invalid = () => { throw new DOMException('Invalid child or position', 'HierarchyRequestError') }
    if (parent instanceof CharacterData || parent instanceof DocumentType || node instanceof Document ||
        node instanceof Attr || node.contains(parent)) invalid()
    if (!(parent instanceof Document)) {
      if (node instanceof DocumentType) invalid()
      return
    }
    // Check the final child list before moving anything. A document permits
    // at most one doctype, followed by at most one document element.
    const list = replace ? [] : childrenOf(parent)
    list.splice(ref ? list.indexOf(ref) : list.length, 0, ...added)
    let root, type
    for (const child of list) {
      if (child instanceof Text) invalid()
      if (child instanceof Element) {
        if (root) invalid()
        root = child
      }
      if (child instanceof DocumentType) {
        if (type || root) invalid()
        type = child
      }
    }
  }

  function insert(parent, node, ref, replace = false) {
    if (!(node instanceof Node)) throw new TypeError('Expected a node')
    if (ref != null && ref.parentNode !== parent) throw new DOMException('Not a child', 'NotFoundError')
    if (node === ref) return node
    const fragment = node.nodeType === 11
    const added = fragment ? childrenOf(node) : [node]
    validateInsertion(parent, node, added, ref, replace)
    if (!added.length && !replace) return node
    if (parent === doc) {
      if (replace) throw new DOMException('Cannot replace the active document', 'NotSupportedError')
      for (const child of added) child.remove()
      const list = childrenOf(doc)
      list.splice(ref ? list.indexOf(ref) : list.length, 0, ...added)
      documentNodes.clear()
      for (const child of list) documentNodes.add(child)
      for (const child of added) owners.set(child, doc)
      mutations.record(doc, 'childList', { addedNodes: added, previousSibling: added[0].previousSibling, nextSibling: ref ?? null })
      return node
    }
    if (documentNodes.has(node)) doc.removeChild(node)
    const removed = replace ? childrenOf(parent) : []
    if (removed.length) {
      preRemove(parent, true)
      if (parent instanceof Document) {
        for (const child of removed) mutate('remove', ids.get(parent), ids.get(child))
      } else set(parent, 'textContent', '')
      unlinkChildren(parent)
    }
    const old = fragment ? node : node.parentNode
    const wasConnected = components.active && !fragment && old && node.isConnected
    const watching = mutations.active()
    const prev = watching && !fragment ? node.previousSibling : null, next = watching && !fragment ? node.nextSibling : null
    const owner = parent.ownerDocument ?? parent
    // Finish the whole fragment before a connected callback or an inline
    // script can move one of the newly inserted nodes again.
    for (const child of added) {
      if (old) preRemove(child)
      syncNames(mutate('insert', ids.get(parent), ids.get(child), ids.get(ref) ?? 0))
      link(child, parent)
      if (child.ownerDocument !== owner) adopt(child, owner)
    }
    links(parent).elements = undefined
    if (old) links(old).elements = undefined
    if (old && old !== parent) syncSlots(old)
    syncSlots(parent)
    if (watching) {
      if (old && added.length) mutations.record(old, 'childList', { removedNodes: added, previousSibling: prev, nextSibling: next })
      if (added.length || removed.length) mutations.record(parent, 'childList', {
        addedNodes: added, removedNodes: removed, previousSibling: added[0]?.previousSibling ?? null, nextSibling: ref ?? null,
      })
    }
    if (removed.length && components.active && owner === doc && parent.isConnected) {
      for (const child of removed) components.connect(child, false)
    }
    if (wasConnected) components.connect(node, false)
    if (scripts.size) prepareScript(parent)
    for (const child of added) {
      if (child.nodeType !== 1 || owner !== doc || !components.active && !scripts.size || !child.isConnected) continue
      if (components.active) components.connect(child, true)
      for (const id of scripts) {
        const script = wrappers.get(id)?.deref()
        if (!script) scripts.delete(id)
        else if (child === script || child.contains(script)) prepareScript(script)
      }
    }
    return node
  }

  function replaceContent(node, name, value) {
    const target = node instanceof HTMLTemplateElement && name === 'innerHTML' ? node.content : node
    const connected = components.active && node.ownerDocument === doc && target.isConnected
    const removedNodes = (mutations.active() || connected) && childrenOf(target)
    preRemove(target, true)
    set(node, name, value)
    unlinkChildren(target)
    syncSlots(target)
    if (name === 'textContent' && scripts.size) prepareScript(node)
    if (connected) for (const child of removedNodes) components.connect(child, false)
    if (name === 'innerHTML' && (components.active || target.ownerDocument !== doc)) {
      for (const child of childrenOf(target)) {
        if (target.ownerDocument !== doc) adopt(child, target.ownerDocument)
        else if (connected) components.connect(child, true)
        else components.upgradeTree(child)
      }
    }
    if (removedNodes) {
      const addedNodes = childrenOf(target)
      if (addedNodes.length || removedNodes.length) mutations.record(target, 'childList', { removedNodes, addedNodes })
    }
  }

  class CharacterData extends Node {
    get data() { return this.textContent }
    set data(value) {
      const oldValue = this.data
      set(this, 'textContent', value)
      mutations.record(this, 'characterData', { oldValue })
    }
    get length() { return this.data.length }
    get nodeValue() { return this.data }
    set nodeValue(value) { this.data = value ?? '' }
    appendData(text) { this.data += text }
  }
  class Text extends CharacterData {
    constructor(value = '') { return wrap(mutate('#text', 0, JSON.stringify(String(value)))) }
  }
  class Comment extends CharacterData {
    constructor(value = '') { return wrap(mutate('#comment', 0, JSON.stringify(String(value)))) }
  }
  class CDATASection extends Text {}
  class ProcessingInstruction extends CharacterData {}

  // Read the backing tree even if a component overrides the childNodes getter.
  function childrenOf(node) {
    return node === doc ? [...documentNodes] : JSON.parse(get(node, 'children')).map(wrap)
  }
  function elementsOf(node) {
    return links(node).elements ??= childrenOf(node).filter(n => n.nodeType === 1)
  }
  const childLists = privateSlot()
  const elementLists = privateSlot()
  const sources = privateSlot()
  function items(list) { return sources.get(list)() }
  class NodeList {
    get length() { return items(this).length }
    item(index) { return items(this)[index >>> 0] ?? null }
    entries() { return Array.prototype.entries.call(this) }
    keys() { return Array.prototype.keys.call(this) }
    values() { return Array.prototype.values.call(this) }
    forEach(fn, receiver) { Array.prototype.forEach.call(this, fn, receiver) }
    [Symbol.iterator]() { return this.values() }
  }
  class HTMLCollection {
    get length() { return items(this).length }
    item(index) { return items(this)[index >>> 0] ?? null }
    namedItem(name) {
      const key = String(name)
      return key ? items(this).find(node => node.id === key || node.name === key) ?? null : null
    }
    *[Symbol.iterator]() {
      for (let i = 0; ; i++) {
        const nodes = items(this)
        if (i >= nodes.length) return
        yield nodes[i]
      }
    }
  }
  const indexKey = /^(0|[1-9]\d*)$/
  const isIndex = key => indexKey.test(key) && Number(key) < 0xffffffff
  const named = (target, key) => target instanceof NamedNodeMap ? target.getNamedItem(key) : target.namedItem?.(key)
  const indices = {
    get(target, key, list) {
      if (key in target || typeof key !== 'string') return Reflect.get(target, key, list)
      return isIndex(key) ? items(list)[key] : named(target, key) ?? undefined
    },
    has(target, key) {
      return key in target || typeof key === 'string' && (isIndex(key) ? Number(key) < items(target).length : !!named(target, key))
    },
    ownKeys(target) {
      const keys = [...items(target).keys()].map(String)
      if (target instanceof NamedNodeMap) keys.push(...namedKeys(target))
      return [...new Set([...keys, ...Reflect.ownKeys(target)])]
    },
    getOwnPropertyDescriptor(target, key) {
      if (typeof key === 'string' && isIndex(key) && Number(key) < items(target).length) {
        return { value: items(target)[key], enumerable: true, configurable: true }
      }
      if (target instanceof NamedNodeMap && namedKeys(target).includes(key)) {
        return { value: target.getNamedItem(key), configurable: true }
      }
      return Reflect.getOwnPropertyDescriptor(target, key)
    },
  }
  function indexed(target, source) {
    const list = new Proxy(target, indices)
    sources.set(target, source)
    sources.set(list, source)
    return list
  }
  function queryAll(root, selector, mode = 2) { return JSON.parse(find(selector, mode, ids.get(root))).map(wrap) }

  // Selector results and mutation records keep a snapshot. Recompute live
  // collections on demand at most once per document revision.
  function snapshot(nodes) { return indexed(new NodeList(), () => nodes) }
  function live(target, query) {
    let revision, result
    return indexed(target, () => {
      const current = read(0, 'revision')
      if (current !== revision) { result = query(); revision = current }
      return result
    })
  }
  class ParentNode {
    get children() {
      if (!elementLists.has(this)) {
        elementLists.set(this, indexed(new HTMLCollection(), () => elementsOf(this)))
      }
      return elementLists.get(this)
    }
    get childElementCount() { return elementsOf(this).length }
    get firstElementChild() { return elementsOf(this)[0] ?? null }
    get lastElementChild() { return elementsOf(this).at(-1) ?? null }
    append(...items) { if (items.length) this.appendChild(convert(items)) }
    prepend(...items) { if (items.length) this.insertBefore(convert(items), this.firstChild) }
    replaceChildren(...items) {
      if (!items.length && !(this instanceof Document)) replaceContent(this, 'textContent', '')
      else insert(this, convert(items), null, true)
    }
    querySelector(query) { return wrap(find(String(query), 0, ids.get(this))) }
    querySelectorAll(query) { return snapshot(queryAll(this, String(query))) }
    getElementsByTagName(name) {
      const tag = String(name)
      return live(new HTMLCollection(), () => {
        if (tag === '*' || /^[a-z][a-z0-9-]*$/.test(tag)) return queryAll(this, tag)
        return queryAll(this, '*').filter(node => node.localName === (node.namespaceURI === html ? tag.toLowerCase() : tag))
      })
    }
    getElementsByClassName(name) {
      const classes = String(name)
      return live(new HTMLCollection(), () => queryAll(this, classes, 4))
    }
  }
  class DocumentFragment extends Node {
    constructor() { return wrap(mutate('#document-fragment', 0, '""')) }
  }

  class ShadowRoot extends DocumentFragment {
    get innerHTML() { return childrenOf(this).map(serialize).join('') }
    set innerHTML(markup) { this.replaceChildren(document.createRange().createContextualFragment(markup)) }
    getElementById(id) { return queryAll(this, '[id]').find(n => n.id === String(id)) ?? null }
  }
  function attach(host, root, mode, slotAssignment = 'named') {
    Object.setPrototypeOf(root, ShadowRoot.prototype)
    Object.defineProperties(root, { host: { value: host }, mode: { value: mode }, slotAssignment: { value: slotAssignment } })
    shadows.set(host, root)
    hasShadows = true
    syncSlots(root)
    return root
  }

  // Assignment is synchronous. MutationObserver and slotchange share the
  // subsequent microtask, even if a script changes a slot several times.
  function syncSlots(parent, changedChildren = true) {
    if (!hasShadows || !parent || parent === doc) return
    for (const [id, ...groups] of JSON.parse(get(parent, 'slots'))) {
      const root = wrap(id)
      const previous = slotGroups.get(root) ?? new Map()
      const next = new Map()
      for (const [slot, nodes] of previous) {
        for (const node of nodes) if (assignedSlots.get(node) === slot) assignedSlots.delete(node)
      }
      for (const [key, ...children] of groups) {
        const slot = wrap(key), nodes = children.map(wrap)
        next.set(slot, nodes)
        for (const node of nodes) assignedSlots.set(node, slot)
        const old = previous.get(slot) ?? []
        if (nodes.length !== old.length || nodes.some((node, i) => node !== old[i]) ||
          changedChildren && slot === parent && !nodes.length) mutations.signal(slot)
      }
      for (const [slot, nodes] of previous) if (nodes.length && !next.has(slot)) mutations.signal(slot)
      slotGroups.set(root, next)
    }
  }

  const classLists = privateSlot(), tokenOwners = privateSlot()
  function token(value) {
    const name = String(value)
    if (!name) throw new DOMException('Empty token', 'SyntaxError')
    if (/[\t\n\f\r ]/.test(name)) throw new DOMException('Whitespace in token', 'InvalidCharacterError')
    return name
  }
  function updateTokens(list, names) {
    if (names.size || tokenOwners.get(list).hasAttribute('class')) list.value = [...names].join(' ')
  }
  class DOMTokenList {
    get length() { return items(this).length }
    get value() { return tokenOwners.get(this).getAttribute('class') ?? '' }
    set value(value) { tokenOwners.get(this).setAttribute('class', value) }
    item(index) { return items(this)[index >>> 0] ?? null }
    contains(name) { return items(this).includes(String(name)) }
    supports() { throw new TypeError('No supported tokens for class') }
    add(...names) {
      const tokens = new Set(items(this))
      for (const name of names) tokens.add(token(name))
      updateTokens(this, tokens)
    }
    remove(...names) {
      const tokens = new Set(items(this))
      for (const name of names) tokens.delete(token(name))
      updateTokens(this, tokens)
    }
    toggle(name, force) {
      const key = token(name), has = this.contains(key)
      const add = force === undefined ? !has : !!force
      if (add !== has) add ? this.add(key) : this.remove(key)
      return add
    }
    replace(oldName, newName) {
      const old = String(oldName), next = String(newName)
      if (!old || !next) throw new DOMException('Empty token', 'SyntaxError')
      token(old)
      token(next)
      const names = items(this)
      if (!names.includes(old)) return false
      updateTokens(this, new Set(names.map(key => key === old ? next : key)))
      return true
    }
    entries() { return Array.prototype.entries.call(this) }
    keys() { return Array.prototype.keys.call(this) }
    values() { return Array.prototype.values.call(this) }
    forEach(fn, receiver) { Array.prototype.forEach.call(this, fn, receiver) }
    [Symbol.iterator]() { return this.values() }
    toString() { return this.value }
  }

  const escaped = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  function serialize(node) {
    if (node.nodeType === 3) return escaped(node.data)
    if (node.nodeType === 8) return '<!--' + node.data + '-->'
    const tag = node.prefix ? node.prefix + ':' + node.localName : node.localName
    const attrs = Array.from(node.attributes, ({ name, value }) => ' ' + name + '="' + escaped(value).replace(/"/g, '&quot;') + '"').join('')
    const open = '<' + tag + attrs + '>'
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) return open
    return open + node.innerHTML + '</' + tag + '>'
  }

  const clicking = new WeakSet()
  const filters = new Map()
  const attrNames = new WeakMap()
  class Element extends Node {
    click() {
      if (clicking.has(this) || this.hasAttribute('disabled')) return
      clicking.add(this)
      try {
        const accepted = this.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, composed: true }))
        if (accepted && (this instanceof HTMLButtonElement && !this.type || this.type === 'submit')) {
          this.form?.requestSubmit(this)
        }
        if (accepted && this.tagName === 'A' && this.getAttribute('href')) location.assign(this.getAttribute('href'))
      } finally { clicking.delete(this) }
    }
    get shadowRoot() {
      const root = shadows.get(this)
      return root?.mode === 'open' ? root : null
    }
    attachShadow(options) {
      const mode = options?.mode
      const assignment = options?.slotAssignment ?? 'named'
      if (assignment !== 'named' && assignment !== 'manual') throw new TypeError('Invalid slot assignment')
      if (mode !== 'open' && mode !== 'closed') throw new TypeError('Invalid shadow mode')
      if (!get(this, 'canAttachShadow')) throw new DOMException('Invalid shadow host', 'NotSupportedError')
      const existing = shadows.get(this)
      if (existing) {
        if (existing.mode !== mode || !declarative.delete(existing)) throw new DOMException('Host already has a shadow tree', 'NotSupportedError')
        existing.replaceChildren()
        return existing
      }
      const root = new DocumentFragment()
      mutate('shadow', ids.get(this), ids.get(root), Number(assignment === 'manual'))
      return attach(this, root, mode, assignment)
    }
    get previousElementSibling() { let n = this.previousSibling; while (n && n.nodeType !== 1) n = n.previousSibling; return n }
    get nextElementSibling() { let n = this.nextSibling; while (n && n.nodeType !== 1) n = n.nextSibling; return n }
    get innerHTML() {
      if (this.localName === 'script' || this.localName === 'style') return this.textContent
      return childrenOf(this instanceof HTMLTemplateElement ? this.content : this).map(serialize).join('')
    }
    set innerHTML(value) { replaceContent(this, 'innerHTML', value) }
    get outerHTML() { return serialize(this) }
    insertAdjacentElement(position, element) {
      switch (String(position).toLowerCase()) {
        case 'beforebegin': return this.parentNode?.insertBefore(element, this) ?? null
        case 'afterbegin': return this.insertBefore(element, this.firstChild)
        case 'beforeend': return this.appendChild(element)
        case 'afterend': return this.parentNode?.insertBefore(element, this.nextSibling) ?? null
        default: throw new DOMException('Invalid position', 'SyntaxError')
      }
    }
    insertAdjacentHTML(position, html) { this.insertAdjacentElement(position, document.createRange().createContextualFragment(html)) }
    insertAdjacentText(position, text) { this.insertAdjacentElement(position, new Text(text)) }
    matches(selector) {
      const query = String(selector)
      // Tree walkers check many simple selectors against the same elements.
      // Only reject impossible matches here. Values still use the selector engine.
      let filter = filters.get(query)
      if (!filter && filters.size < 256 && query.length <= 200) {
        const attr = /^([a-z][\w-]*)?\[([a-z][a-z0-9-]*)(?:=(?:"[\w-]*"|'[\w-]*'|[\w-]+))?\]$/.exec(query)
        filter = {
          tag: attr?.[1] ?? /^(?:[\w-]+ )?([a-z][\w-]*)(?:[.#][\w-]+)*$/.exec(query)?.[1],
          name: attr?.[2],
        }
        filters.set(query, filter)
      }
      if (filter?.tag && this.namespaceURI === html && (this.localName !== filter.tag || query === filter.tag)) {
        return this.localName === filter.tag
      }
      // The details default action can toggle open outside the script realm.
      if (filter?.name && filter.name !== 'open') {
        let names = attrNames.get(this)
        if (!names) attrNames.set(this, names = JSON.parse(get(this, 'attributeNames')))
        if (!names.includes(filter.name)) return false
      }
      return !!find(query, 3, ids.get(this))
    }
    closest(selector) {
      for (let node = this; node; node = node.parentElement) if (node.matches(selector)) return node
      return null
    }
    get id() { return this.getAttribute('id') ?? '' }
    set id(value) { this.setAttribute('id', value) }
    get className() { return this.getAttribute('class') ?? '' }
    set className(value) { this.setAttribute('class', value) }
    get classList() {
      if (!classLists.has(this)) {
        const list = indexed(new DOMTokenList(), () => [...new Set(this.getAttribute('class')?.match(/[^\t\n\f\r ]+/g))])
        tokenOwners.set(list, this)
        classLists.set(this, list)
      }
      return classLists.get(this)
    }
    set classList(value) { this.classList.value = value }
  }
  function cached(node, key, value) {
    Object.defineProperty(node, key, { value, configurable: true })
    return value
  }

  function textFragment(node, value) {
    const owner = node.ownerDocument
    const fragment = owner.createDocumentFragment()
    const lines = (value === null ? '' : String(value)).split(/\r\n?|\n/)
    for (let i = 0; i < lines.length; i++) {
      if (i) fragment.appendChild(owner.createElement('br'))
      if (lines[i]) fragment.appendChild(owner.createTextNode(lines[i]))
    }
    return fragment
  }
  function mergeNext(node) {
    if (!(node instanceof Text)) return
    const next = node.nextSibling
    if (next instanceof Text) { node.appendData(next.data); next.remove() }
  }

  class HTMLElement extends Element {
    constructor() { return components.construct(new.target) }
    get innerText() { return this.isConnected ? JSON.parse(bridge.measure(ids.get(this), 'innerText')) : this.textContent }
    set innerText(value) { this.replaceChildren(textFragment(this, value)) }
    get outerText() { return this.innerText }
    set outerText(value) {
      const parent = this.parentNode
      if (!parent) throw new DOMException('The element has no parent', 'NoModificationAllowedError')
      const previous = this.previousSibling, next = this.nextSibling
      const fragment = textFragment(this, value)
      if (!fragment.firstChild) fragment.appendChild(this.ownerDocument.createTextNode(''))
      parent.replaceChild(fragment, this)
      mergeNext(next ? next.previousSibling : parent.lastChild)
      mergeNext(previous)
    }
    focus() {
      if (focused === this || !this.isConnected || this.disabled) return
      focused?.blur()
      focused = this
      set(this, 'focused', '1')
      this.dispatchEvent(new FocusEvent('focus'))
      this.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    }
    blur() {
      if (focused !== this) return
      focused = null
      set(this, 'focused', '')
      this.dispatchEvent(new FocusEvent('blur'))
      this.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    }
  }
  class SVGAnimatedString {
    constructor(node, attribute) { this.node = node; this.attribute = attribute }
    get baseVal() { return this.node.getAttribute(this.attribute) ?? '' }
    set baseVal(value) { this.node.setAttribute(this.attribute, value) }
    get animVal() { return this.baseVal }
  }
  class SVGElement extends Element {
    get className() { return cached(this, 'className', new SVGAnimatedString(this, 'class')) }
    get ownerSVGElement() { return this.parentElement?.closest('svg') ?? null }
  }
  class SVGSVGElement extends SVGElement {}
  class SVGImageElement extends SVGElement {
    get href() { return cached(this, 'href', new SVGAnimatedString(this, 'href')) }
  }
  class MathMLElement extends Element {}
  // Template contents share an inert document. Cloning there keeps custom
  // elements inert, while importing into the page upgrades them immediately.
  const templateOwners = privateSlot()
  class HTMLTemplateElement extends HTMLElement {
    get content() {
      const doc = this.ownerDocument
      let owner = templateOwners.get(doc)
      if (!owner) {
        owner = new Document()
        owner.head = owner.body = null
        Object.defineProperty(owner, 'contentType', { value: doc.contentType })
        templateOwners.set(doc, owner)
        templateOwners.set(owner, owner)
      }
      const fragment = links(this).content ??= wrap(mutate('content', ids.get(this)))
      return fragment.ownerDocument === owner ? fragment : adopt(fragment, owner)
    }
  }
  // Bypass own-property setters during native activation. Controlled inputs use
  // those setters to distinguish programmatic writes from a user's click.
  function preActivate(node) {
    if (!(node instanceof HTMLInputElement) || node.disabled) return
    const radio = node.type === 'radio'
    if (radio ? node.checked : node.type !== 'checkbox') return
    const previous = node.checked, mixed = node.indeterminate
    const peer = radio && node.name && queryAll(node.getRootNode(), 'input:checked')
      .find(el => el.type === 'radio' && el.name === node.name && el.form === node.form)
    if (!radio) node.indeterminate = false
    set(node, 'checked', previous ? '' : '1')
    return () => {
      set(node, 'checked', previous ? '1' : '')
      if (peer) set(peer, 'checked', '1')
      if (!radio) node.indeterminate = mixed
    }
  }
  class HTMLLabelElement extends HTMLElement {
    get htmlFor() { return this.getAttribute('for') ?? '' }
    set htmlFor(value) { this.setAttribute('for', value) }
    get control() {
      const selector = 'button,input,select,textarea'
      if (!this.hasAttribute('for')) return this.querySelector(selector)
      const item = this.getRootNode().getElementById?.(this.htmlFor)
      return item?.matches(selector) ? item : null
    }
    get form() { return this.control?.form ?? null }
  }
  const { selections, fileList } = installFiles(indexed, privateSlot)
  class HTMLInputElement extends HTMLElement {
    get files() {
      if (this.type !== 'file') return null
      if (!selections.has(this)) selections.set(this, fileList())
      return selections.get(this)
    }
    set files(list) {
      if (list == null) return
      if (!(list instanceof FileList)) throw new TypeError('Expected a FileList')
      if (this.type === 'file') selections.set(this, list)
    }
    get defaultChecked() { return this.hasAttribute('checked') }
    set defaultChecked(value) { this.toggleAttribute('checked', !!value) }
    get checked() { return !!get(this, 'checked') }
    set checked(value) { set(this, 'checked', value ? '1' : '') }
    get defaultValue() { return this.getAttribute('value') ?? '' }
    set defaultValue(value) { this.setAttribute('value', value) }
    get value() {
      if (this.type !== 'file') return JSON.parse(get(this, 'value'))
      return this.files.length ? 'C:\\fakepath\\' + this.files[0].name : ''
    }
    set value(value) {
      if (this.type === 'file') {
        if (String(value ?? '')) throw new DOMException('Cannot assign a file path', 'InvalidStateError')
        selections.delete(this)
        return
      }
      if (/^(hidden|button|submit|reset|image|radio|checkbox)$/.test(this.type)) this.defaultValue = value ?? ''
      else set(this, 'value', value)
    }
    get type() { return this.getAttribute('type')?.toLowerCase() || 'text' }
    set type(value) { this.setAttribute('type', value) }
    setSelectionRange(start, end) { this.selectionStart = start; this.selectionEnd = end }
    select() { this.setSelectionRange(0, this.value.length) }
  }
  class HTMLSelectElement extends HTMLElement {
    get options() { return this.getElementsByTagName('option') }
    get selectedOptions() { return live(new HTMLCollection(), () => JSON.parse(get(this, 'selectedOptions')).map(wrap)) }
    get length() { return this.options.length }
    get type() { return this.multiple ? 'select-multiple' : 'select-one' }
    get selectedIndex() { return queryAll(this, 'option').indexOf(this.selectedOptions[0]) }
    set selectedIndex(index) { set(this, 'selectedIndex', Number(index) | 0) }
    get value() { return this.selectedOptions[0]?.value ?? '' }
    set value(value) { this.selectedIndex = queryAll(this, 'option').findIndex(option => option.value === String(value)) }
    item(index) { return this.options.item(index) }
    add(option, before = null) {
      if (typeof before === 'number') before = this.item(before)
      const parent = before?.parentNode ?? this
      parent.insertBefore(option, before)
    }
    remove(index) {
      if (index === undefined) super.remove()
      else this.item(index)?.remove()
    }
  }
  class HTMLOptionElement extends HTMLElement {
    get text() { return this.textContent.replace(/[ \t\n\r\f]+/g, ' ').trim() }
    set text(value) { this.textContent = value }
    get label() { return this.getAttribute('label') || this.text }
    set label(value) { this.setAttribute('label', value) }
    get value() { return this.getAttribute('value') ?? this.text }
    set value(value) { this.setAttribute('value', value) }
    get index() {
      const select = this.closest('select')
      return select ? queryAll(select, 'option').indexOf(this) : 0
    }
    get form() { return this.closest('select')?.form ?? null }
    get selected() { return !!get(this, 'selected') }
    set selected(value) { set(this, 'selected', value ? '1' : '') }
    get defaultSelected() { return this.hasAttribute('selected') }
    set defaultSelected(value) { this.toggleAttribute('selected', !!value) }
  }
  function Option(text = '', value, defaultSelected = false, selected = false) {
    const item = doc.createElement('option')
    item.text = text
    if (value !== undefined) item.value = value
    if (defaultSelected) item.defaultSelected = true
    item.selected = selected
    return item
  }
  Option.prototype = HTMLOptionElement.prototype
  class HTMLTextAreaElement extends HTMLElement {
    get value() { return JSON.parse(get(this, 'value')) }
    set value(value) { set(this, 'value', value) }
    get type() { return 'textarea' }
  }
  class HTMLSlotElement extends HTMLElement {
    assign(...nodes) {
      const keys = new Set()
      for (const node of nodes) {
        if (!(node instanceof Element || node instanceof Text) || !ids.has(node)) throw new TypeError('Expected a slottable node')
        keys.add(ids.get(node))
      }
      for (const key of JSON.parse(bridge.assign(ids.get(this), JSON.stringify([...keys])))) syncSlots(wrap(key), false)
    }
    assignedNodes(options) {
      const root = this.getRootNode()
      if (!(root instanceof ShadowRoot)) return []
      const nodes = slotGroups.get(root)?.get(this) ?? []
      if (!options?.flatten) return nodes.slice()
      const list = nodes.length ? nodes : childrenOf(this).filter(n => n.nodeType === 1 || n.nodeType === 3)
      return list.flatMap(n => n instanceof HTMLSlotElement && n.getRootNode() instanceof ShadowRoot ? n.assignedNodes(options) : n)
    }
    assignedElements(options) { return this.assignedNodes(options).filter(n => n instanceof Element) }
  }
  class HTMLDivElement extends HTMLElement {}
  class HTMLHtmlElement extends HTMLElement {}
  class HTMLHeadElement extends HTMLElement {}
  class HTMLBodyElement extends HTMLElement {}
  class HTMLTitleElement extends HTMLElement {
    get text() { return this.textContent }
    set text(value) { this.textContent = value }
  }
  class HTMLSpanElement extends HTMLElement {}
  function tableChildren(node, ...names) {
    return elementsOf(node).filter(child => child.namespaceURI === html && names.includes(child.localName))
  }
  function deleteAt(list, index) {
    if (index === -1 && !list.length) return
    const item = list[index === -1 ? list.length - 1 : index]
    if (!item) throw new DOMException('Index outside collection', 'IndexSizeError')
    item.remove()
  }
  function insertAt(parent, list, index, tag) {
    if (index < -1 || index > list.length) throw new DOMException('Index outside collection', 'IndexSizeError')
    const before = list[index]
    if (parent instanceof HTMLTableElement) {
      const last = list[list.length - 1]
      parent = (before ?? last)?.parentNode ?? parent.tBodies[parent.tBodies.length - 1] ?? parent.createTBody()
    }
    return parent.insertBefore(parent.ownerDocument.createElement(tag), before ?? null)
  }
  class HTMLTableElement extends HTMLElement {
    get tHead() { return tableChildren(this, 'thead')[0] ?? null }
    get tFoot() { return tableChildren(this, 'tfoot')[0] ?? null }
    get tBodies() { return cached(this, 'tBodies', live(new HTMLCollection(), () => tableChildren(this, 'tbody'))) }
    get rows() {
      return cached(this, 'rows', live(new HTMLCollection(), () =>
        ['thead', 'tbody', 'tfoot'].flatMap(section =>
          tableChildren(this, section, section === 'tbody' ? 'tr' : section)
            .flatMap(child => child.localName === 'tr' ? [child] : tableChildren(child, 'tr')))))
    }
    createTBody() {
      const last = this.tBodies[this.tBodies.length - 1]
      return this.insertBefore(this.ownerDocument.createElement('tbody'), last?.nextSibling ?? null)
    }
    insertRow(index = -1) { return insertAt(this, this.rows, index | 0, 'tr') }
    deleteRow(index) { deleteAt(this.rows, index | 0) }
  }
  class HTMLTableSectionElement extends HTMLElement {
    get rows() { return cached(this, 'rows', live(new HTMLCollection(), () => tableChildren(this, 'tr'))) }
    insertRow(index = -1) { return insertAt(this, this.rows, index | 0, 'tr') }
    deleteRow(index) { deleteAt(this.rows, index | 0) }
  }
  class HTMLTableRowElement extends HTMLElement {
    get rowIndex() {
      const parent = this.parentElement
      const table = parent instanceof HTMLTableSectionElement ? parent.parentElement : parent
      return table instanceof HTMLTableElement ? Array.prototype.indexOf.call(table.rows, this) : -1
    }
    get sectionRowIndex() {
      const parent = this.parentElement
      return parent instanceof HTMLTableSectionElement || parent instanceof HTMLTableElement
        ? Array.prototype.indexOf.call(parent.rows, this) : -1
    }
    get cells() { return cached(this, 'cells', live(new HTMLCollection(), () => tableChildren(this, 'td', 'th'))) }
    insertCell(index = -1) { return insertAt(this, this.cells, index | 0, 'td') }
    deleteCell(index) { deleteAt(this.cells, index | 0) }
  }
  class HTMLScriptElement extends HTMLElement {
    static supports(type) { return type === 'classic' || type === 'module' }
    get text() { return this.textContent }
    set text(value) { this.textContent = value }
  }
  class HTMLLinkElement extends HTMLElement {}
  class HTMLStyleElement extends HTMLElement {}
  class MediaError {
    code = 4
    message = 'Media playback is unavailable'
  }
  MediaError.MEDIA_ERR_SRC_NOT_SUPPORTED = MediaError.prototype.MEDIA_ERR_SRC_NOT_SUPPORTED = 4
  const mediaLoads = new WeakMap()
  class HTMLMediaElement extends HTMLElement {
    get paused() { return true }
    get networkState() { return this.error ? 3 : mediaLoads.has(this) ? 2 : 0 }
    get currentSrc() { return '' }
    load() {
      clearTimeout(mediaLoads.get(this))
      mediaLoads.delete(this)
      this.error = null
      const src = this.src
      if (!src) return
      // No decoder is available. Report failure to the component asynchronously.
      const task = setTimeout(() => {
        this.dispatchEvent(new Event('loadstart'))
        if (mediaLoads.get(this) !== task) return
        mediaLoads.delete(this)
        if (src !== this.src) return
        this.error = new MediaError()
        this.dispatchEvent(new Event('error'))
      }, 0)
      mediaLoads.set(this, task)
    }
    get readyState() { return 0 }
    get duration() { return NaN }
    canPlayType() { return '' }
    pause() {}
    play() { return Promise.reject(new DOMException('Media playback is unavailable', 'NotSupportedError')) }
  }
  class HTMLVideoElement extends HTMLMediaElement {}
  class HTMLAudioElement extends HTMLMediaElement {}
  class HTMLCanvasElement extends HTMLElement {}
  class HTMLPictureElement extends HTMLElement {}
  class HTMLSourceElement extends HTMLElement {}
  class HTMLImageElement extends HTMLElement {
    get loading() { return this.getAttribute('loading')?.toLowerCase() === 'lazy' ? 'lazy' : 'eager' }
    set loading(value) { this.setAttribute('loading', value) }
    get complete() { return JSON.parse(get(this, 'picture'))?.complete ?? !this.getAttribute('src') }
    get naturalWidth() {
      const picture = JSON.parse(get(this, 'picture'))
      return picture ? Math.floor(picture.width / picture.density) : 0
    }
    get naturalHeight() {
      const picture = JSON.parse(get(this, 'picture'))
      return picture ? Math.floor(picture.height / picture.density) : 0
    }
    get currentSrc() {
      const src = JSON.parse(get(this, 'picture'))?.src
      if (!src) return ''
      return resolveURL(src, this.baseURI)?.href ?? ''
    }
    decode() {
      const src = this.currentSrc
      return new Promise((resolve, reject) => {
        const finish = () => {
          this.removeEventListener('load', finish)
          this.removeEventListener('error', finish)
          if (this.naturalWidth && this.currentSrc === src) resolve()
          else reject(new DOMException('Image could not be decoded', 'EncodingError'))
        }
        if (this.complete) finish()
        else {
          this.addEventListener('load', finish)
          this.addEventListener('error', finish)
        }
      })
    }
  }
  class HTMLIFrameElement extends HTMLElement {}
  class HTMLButtonElement extends HTMLElement {}
  // Reflected URLs keep the browser's parser even if an application installs
  // a URL polyfill. Pass only strings and the resulting URL fields across.
  function resolveURL(input, base, ...change) {
    if (input === null) return
    try { return JSON.parse(bridge.url(JSON.stringify([input, base, ...change]))) } catch { return null }
  }
  class HTMLAnchorElement extends HTMLElement {
    toString() { return this.href }
    get text() { return this.textContent }
    set text(value) { this.textContent = value }
  }
  const { tags, HTMLUnknownElement } = htmlElements(HTMLElement, reflect, cached)
  const validName = name => !!bridge.customName(JSON.stringify(name))
  for (const key of ['origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'username', 'password']) {
    for (const type of [HTMLAnchorElement, tags.area]) Object.defineProperty(type.prototype, key, {
      get() { return resolveURL(this.getAttribute('href'), this.baseURI)?.[key] ?? (key === 'protocol' ? ':' : '') },
      set: key === 'origin' ? undefined : function (value) {
        const url = resolveURL(this.getAttribute('href'), this.baseURI, key, String(value))
        if (url) this.href = url.href
      },
    })
  }
  class RadioNodeList extends NodeList {
    get value() {
      return items(this).find(node => node.type === 'radio' && node.checked)?.value ?? ''
    }
    set value(value) {
      const key = String(value)
      const match = items(this).find(node => node.type === 'radio' && node.value === key)
      if (match) match.checked = true
    }
  }
  function namedControl(source, key) {
    if (!key) return null
    const matches = () => source().filter(node => node.id === key || node.name === key)
    const nodes = matches()
    return nodes.length > 1 ? live(new RadioNodeList(), matches) : nodes[0] ?? null
  }
  class HTMLFormControlsCollection extends HTMLCollection {
    namedItem(name) { return namedControl(sources.get(this), String(name)) }
  }
  const formControls = privateSlot()
  // Form names can shadow built-ins, including "elements" and "submit". Keep
  // the collection private and resolve owners in the host, in tree order.
  function formWrapper(defaults, id) {
    const past = new Map()
    const groups = new Map()
    const target = Object.create(HTMLFormElement.prototype)
    let revision, controls, images, names
    function refresh() {
      const current = read(0, 'revision')
      if (current !== revision) {
        const [fields, pictures, keys] = JSON.parse(read(id, 'controls'))
        names = new Set(keys)
        controls = fields.map(wrap)
        images = pictures.map(wrap)
        revision = current
        for (const [key, node] of past) if (!controls.includes(node) && !images.includes(node)) past.delete(key)
        groups.clear()
      }
      return controls
    }
    const list = indexed(new HTMLFormControlsCollection(), refresh)
    function lookup(key) {
      if (typeof key !== 'string' || !key || Object.hasOwn(target, key)) return
      if (indexKey.test(key)) return refresh()[key]
      refresh()
      if (!names.has(key)) return past.get(key)
      if (groups.has(key)) return groups.get(key)
      const result = list.namedItem(key) ?? namedControl(() => { refresh(); return images }, key)
      if (result instanceof Element) past.set(key, result)
      if (result instanceof RadioNodeList) groups.set(key, result)
      return result ?? past.get(key)
    }
    const form = new Proxy(target, {
      get(node, key, receiver) {
        if (Object.hasOwn(node, key)) return Reflect.get(node, key, receiver)
        return lookup(key) ?? Reflect.get(defaults, key, receiver)
      },
      has(node, key) { return key in defaults || key in node || !!lookup(key) },
      defineProperty(node, key, desc) { return !lookup(key) && Reflect.defineProperty(node, key, desc) },
      deleteProperty(node, key) { return !lookup(key) && Reflect.deleteProperty(node, key) },
      preventExtensions() { return false },
      ownKeys(node) { return [...new Set([...Object.keys(list), ...Reflect.ownKeys(node)])] },
      getOwnPropertyDescriptor(node, key) {
        const value = lookup(key)
        return value ? { value, configurable: true, enumerable: indexKey.test(key) } : Reflect.getOwnPropertyDescriptor(node, key)
      },
    })
    formControls.set(form, list)
    return form
  }
  class HTMLFormElement extends HTMLElement {
    get elements() { return formControls.get(this) }
    get length() { return formControls.get(this).length }
    get method() { return (this.getAttribute('method') || 'get').toLowerCase() }
    set method(value) { this.setAttribute('method', value) }
    get enctype() {
      const type = this.getAttribute('enctype')?.toLowerCase()
      return type === 'text/plain' || type === 'multipart/form-data' ? type : 'application/x-www-form-urlencoded'
    }
    set enctype(value) { this.setAttribute('enctype', value) }
    get encoding() { return this.enctype }
    set encoding(value) { this.enctype = value }
    submit() { if (this.isConnected && this.ownerDocument === doc) bridge.submit(ids.get(this)) }
    requestSubmit(submitter = null) {
      if (submitter && (submitter.form !== this || (submitter.type || 'submit') !== 'submit')) throw new TypeError('Invalid submitter')
      if (this.dispatchEvent(new SubmitEvent('submit', { submitter, bubbles: true, cancelable: true })) &&
        this.isConnected && this.ownerDocument === doc) bridge.submit(ids.get(submitter ?? this))
    }
  }
  class HTMLFieldSetElement extends HTMLElement {}
  class HTMLObjectElement extends HTMLElement {}
  class HTMLOutputElement extends HTMLElement {}
  const constructors = { ...tags, html: HTMLHtmlElement, head: HTMLHeadElement, body: HTMLBodyElement, title: HTMLTitleElement,
    select: HTMLSelectElement, option: HTMLOptionElement,
    fieldset: HTMLFieldSetElement, object: HTMLObjectElement, output: HTMLOutputElement,
    table: HTMLTableElement, tr: HTMLTableRowElement, thead: HTMLTableSectionElement, tbody: HTMLTableSectionElement, tfoot: HTMLTableSectionElement,
    label: HTMLLabelElement, video: HTMLVideoElement, audio: HTMLAudioElement, canvas: HTMLCanvasElement, slot: HTMLSlotElement, div: HTMLDivElement, span: HTMLSpanElement,
    script: HTMLScriptElement, link: HTMLLinkElement, style: HTMLStyleElement, input: HTMLInputElement, textarea: HTMLTextAreaElement, template: HTMLTemplateElement,
    picture: HTMLPictureElement, source: HTMLSourceElement, img: HTMLImageElement, iframe: HTMLIFrameElement,
    button: HTMLButtonElement, a: HTMLAnchorElement, form: HTMLFormElement }
  for (const type of [HTMLElement, SVGElement, MathMLElement]) Object.defineProperty(type.prototype, 'dataset', {
    configurable: true, enumerable: true, get() { return cached(this, 'dataset', dataset(this)) },
  })
  function reflect(proto, keys, boolean = false) {
    for (const name of keys) Object.defineProperty(proto, name, {
      configurable: true, enumerable: true,
      get() { return boolean ? this.hasAttribute(name) : this.getAttribute(name) ?? '' },
      set(value) { if (boolean) this.toggleAttribute(name, !!value); else this.setAttribute(name, value) },
    })
  }
  reflect(HTMLElement.prototype, ['title', 'name', 'lang', 'dir', 'role', 'slot'])
  reflect(HTMLElement.prototype, ['hidden', 'inert'], true)
  reflect(HTMLOptionElement.prototype, ['disabled'], true)
  for (const type of [HTMLInputElement, HTMLTextAreaElement, HTMLButtonElement, HTMLSelectElement]) {
    reflect(type.prototype, ['disabled', 'readOnly', 'required', 'multiple', 'autofocus'], true)
    reflect(type.prototype, ['placeholder'])
  }
  for (const type of [HTMLInputElement, HTMLTextAreaElement, HTMLButtonElement, HTMLSelectElement, HTMLFieldSetElement, HTMLObjectElement, HTMLOutputElement]) {
    Object.defineProperty(type.prototype, 'form', { get() { return wrap(get(this, 'form')) } })
  }
  HTMLInputElement.prototype.indeterminate = false
  reflect(HTMLButtonElement.prototype, ['type', 'value'])
  HTMLMediaElement.prototype.error = null
  reflect(HTMLMediaElement.prototype, ['preload'])
  reflect(HTMLMediaElement.prototype, ['autoplay', 'controls', 'loop', 'muted'], true)
  reflect(HTMLVideoElement.prototype, ['width', 'height', 'poster'])
  reflect(HTMLImageElement.prototype, ['alt', 'srcset', 'sizes', 'decoding', 'crossOrigin'])
  reflect(HTMLSourceElement.prototype, ['type', 'srcset', 'sizes', 'media'])
  for (const name of ['width', 'height']) Object.defineProperty(HTMLImageElement.prototype, name, {
    get() { return this.getBoundingClientRect()[name] || Number(this.getAttribute(name)) || (name === 'width' ? this.naturalWidth : this.naturalHeight) },
    set(value) { this.setAttribute(name, Number(value) >>> 0) },
  })
  reflect(HTMLScriptElement.prototype, ['type', 'nonce', 'crossOrigin', 'integrity'])
  reflect(HTMLScriptElement.prototype, ['async', 'defer', 'noModule'], true)
  reflect(HTMLAnchorElement.prototype, ['rel', 'target', 'download'])
  reflect(HTMLLinkElement.prototype, ['rel', 'type', 'media'])
  reflect(HTMLStyleElement.prototype, ['type', 'media'])
  reflect(HTMLStyleElement.prototype, ['disabled'], true)
  for (const [type, key] of [[HTMLMediaElement, 'src'], [HTMLImageElement, 'src'], [HTMLSourceElement, 'src'], [HTMLScriptElement, 'src'], [HTMLLinkElement, 'href'],
    [tags.area, 'href'], [tags.base, 'href'], [tags.embed, 'src'], [tags.frame, 'src'], [tags.track, 'src'],
    [tags.q, 'cite'], [tags.ins, 'cite'], [HTMLIFrameElement, 'src'], [HTMLAnchorElement, 'href'], [HTMLFormElement, 'action']]) {
    Object.defineProperty(type.prototype, key, {
      get() {
        const value = this.getAttribute(key)
        if (value === null) return ''
        return resolveURL(value, this.baseURI)?.href ?? value
      },
      set(value) { this.setAttribute(key, value) },
    })
  }

  function owned(owner, node) {
    if (owner !== doc) owners.set(node, owner)
    return node
  }
  function adopt(node, owner) {
    owners.set(node, owner)
    for (const child of childrenOf(node)) adopt(child, owner)
    return node
  }
  function clone(node, owner, deep) {
    if (node instanceof ShadowRoot) throw new DOMException('Cannot clone a shadow root', 'NotSupportedError')
    const copy = wrap(mutate('clone', ids.get(node), Number(!!deep)))
    if (owner && owner !== doc) return adopt(copy, owner)
    components.upgradeTree(copy)
    return copy
  }

  class DocumentType extends Node {
    constructor() { throw new TypeError('Illegal constructor') }
    get textContent() { return null }
    set textContent(value) {}
    cloneNode() { return this.ownerDocument.implementation.createDocumentType(this.name, this.publicId, this.systemId) }
    isEqualNode(other) {
      return other instanceof DocumentType && this.name === other.name &&
        this.publicId === other.publicId && this.systemId === other.systemId
    }
  }
  function prolog(owner, root) {
    return JSON.parse(get(root, 'prolog')).map(entry => typeof entry === 'string'
      ? owner.createComment(entry) : owner.implementation.createDocumentType(...entry))
  }
  class DOMParser {
    parseFromString(input, type) {
      if (type !== 'text/html') throw new TypeError('Only HTML documents are supported')
      return detached(wrap(mutate('parseHTML', 0, JSON.stringify(String(input)))))
    }
  }
  function detached(root) {
    const other = new Document()
    Object.defineProperty(other, 'contentType', { value: 'text/html' })
    for (const child of prolog(other, root)) other.appendChild(child)
    other.appendChild(root)
    other.head = other.querySelector('head')
    other.body = other.querySelector('body')
    return other
  }
  class DOMImplementation {
    constructor(owner) { owners.set(this, owner) }
    hasFeature() { return true }
    createDocumentType(name, publicId, systemId) {
      if (arguments.length < 3) throw new TypeError('Expected three arguments')
      name = String(name)
      if (/[\0\t\n\f\r >]/.test(name)) throw new DOMException('Invalid doctype name', 'InvalidCharacterError')
      // Like processing instructions, doctypes use inert, non-rendering
      // handles so sibling order and adoption use the normal tree operations.
      const type = Object.setPrototypeOf(owners.get(this).createComment(''), DocumentType.prototype)
      type.nodeType = 10
      type.nodeName = name
      return Object.defineProperties(type, {
        name: { value: name }, publicId: { value: String(publicId) }, systemId: { value: String(systemId) },
      })
    }
    createDocument(namespace, qualifiedName, doctype = null) {
      if (arguments.length < 2) throw new TypeError('Expected two arguments')
      if (doctype !== null && !(doctype instanceof DocumentType)) throw new TypeError('Expected a DocumentType')
      const other = new XMLDocument()
      const contentType = namespace === svg ? 'image/svg+xml' : namespace === html ? 'application/xhtml+xml' : 'application/xml'
      Object.defineProperty(other, 'contentType', { value: contentType })
      const root = qualifiedName === null || String(qualifiedName) === '' ? null : other.createElementNS(namespace, qualifiedName)
      if (doctype) other.appendChild(doctype)
      if (root) other.appendChild(root)
      return other
    }
    createHTMLDocument(title) {
      // The detached tree shares node handles, never the active document's script or navigation state.
      const other = new DOMParser().parseFromString('<!doctype html>', 'text/html')
      if (title !== undefined) {
        const element = other.head.appendChild(other.createElement('title'))
        element.appendChild(other.createTextNode(String(title)))
      }
      return other
    }
  }

  // HTMLAllCollection is callable but acts like undefined in legacy feature tests.
  const allElements = privateSlot()
  class HTMLAllCollection {
    constructor() { throw new TypeError('Illegal constructor') }
    get length() { return items(this).length }
    item(name = undefined) {
      if (name === undefined) return null
      const key = `${name}`
      return isIndex(key) ? items(this)[key] ?? null : this.namedItem(key)
    }
    namedItem(name) {
      if (!arguments.length) throw new TypeError('Missing name')
      const key = `${name}`
      if (!key) return null
      const matches = () => items(this).filter(node => node.id === key ||
        /^(a|button|embed|form|frame|frameset|iframe|img|input|map|meta|object|select|textarea)$/.test(node.localName) &&
        node.getAttribute('name') === key)
      const result = matches()
      return result.length > 1 ? live(new HTMLCollection(), matches) : result[0] ?? null
    }
    [Symbol.iterator]() { return items(this)[Symbol.iterator]() }
  }
  function all(doc) {
    const callable = Object.setPrototypeOf(key => list.item(key), HTMLAllCollection.prototype)
    delete callable.name
    delete callable.length
    const list = live(callable, () => queryAll(doc, '*'))
    bridge.markAll(list)
    return list
  }

  function elementName(name) {
    if (!/^(?:[A-Za-z][^\0\t\n\f\r />]*|[:_\u0080-\u{10ffff}][A-Za-z0-9._:\u0080-\u{10ffff}-]*)$/u.test(name)) {
      throw new DOMException('Invalid element name', 'InvalidCharacterError')
    }
    return name
  }
  const create = (name, namespace, prefix) => wrap(mutate('create', 0, JSON.stringify([name, namespace ?? '', prefix])))
  function makeElement(owner, namespace, name, prefix = null) {
    const node = owned(owner, create(name, namespace, prefix))
    if (owner.contentType !== 'text/html' && namespace === html) node.nodeName = node.tagName = prefix ? prefix + ':' + name : name
    if (node instanceof HTMLScriptElement) scripts.add(ids.get(node))
    return owner === doc && namespace === html ? components.initialize(node) : node
  }
  class Document extends Node {
    constructor() {
      const owner = Object.setPrototypeOf(new DocumentFragment(), new.target.prototype)
      Object.assign(owner, { nodeType: 9, nodeName: '#document', readyState: 'complete', location: null,
        compatMode: 'CSS1Compat', characterSet: 'UTF-8' })
      return owner
    }
    get all() {
      if (!allElements.has(this)) allElements.set(this, all(this))
      return allElements.get(this)
    }
    get implementation() { return cached(this, 'implementation', new DOMImplementation(this)) }
    cloneNode(deep = false) {
      const copy = this instanceof XMLDocument ? new XMLDocument() : new Document()
      Object.defineProperties(copy, { contentType: { value: this.contentType }, URL: { value: this.URL } })
      copy.compatMode = this.compatMode
      if (deep) for (const child of childrenOf(this)) copy.appendChild(copy.importNode(child, true))
      if (!(copy instanceof XMLDocument)) {
        copy.head = copy.querySelector('head')
        copy.body = copy.querySelector('body')
      }
      return copy
    }
    get doctype() { return childrenOf(this).find(n => n instanceof DocumentType) ?? null }
    get documentElement() { return this.firstElementChild }
    get charset() { return this.characterSet }
    get inputEncoding() { return this.characterSet }
    get textContent() { return null }
    set textContent(value) {}
    get defaultView() { return this === doc ? globalThis : null }
    get scrollingElement() { return this.documentElement }
    elementFromPoint(x, y) { return this.elementsFromPoint(x, y)[0] ?? null }
    elementsFromPoint(x, y) {
      if (this !== doc) return []
      const hits = JSON.parse(bridge.measure(0, 'point:' + Number(x) + ':' + Number(y)))
      const result = new Set()
      for (const id of hits) {
        let node = wrap(id), root
        while ((root = node.getRootNode()) instanceof ShadowRoot) node = root.host
        result.add(node)
      }
      return [...result]
    }
    get activeElement() { return focused?.ownerDocument === this && focused.isConnected ? focused : this.body }
    get URL() { return this === doc ? location.href : 'about:blank' }
    get documentURI() { return this.URL }
    get domain() { return this === doc && read(0, 'origin') !== 'null' ? read(0, 'hostname') : '' }
    set domain(value) { /* This browsing context never relaxes the origin. */ }
    get contentType() { return this === doc ? 'text/html' : 'application/xml' }
    get forms() { return this.getElementsByTagName('form') }
    get currentScript() { return this === doc ? wrap(read(0, 'currentScript')) : null }
    get scripts() { return this.getElementsByTagName('script') }
    get images() { return this.getElementsByTagName('img') }
    get links() { return live(new HTMLCollection(), () => queryAll(this, 'a[href],area[href]')) }
    get cookie() { return this === doc ? read(0, 'cookie') : '' }
    set cookie(line) { if (this === doc) write(0, 'cookie', JSON.stringify(String(line))) }
    get title() {
      if (this === doc) return JSON.parse(read(0, 'title'))
      return (this.head?.querySelector('title')?.textContent ?? '').replace(/[\t\n\f\r ]+/g, ' ').trim()
    }
    set title(value) {
      if (this === doc) return write(0, 'title', JSON.stringify(String(value)))
      if (!this.head) return
      const title = this.head.querySelector('title') ?? this.head.appendChild(this.createElement('title'))
      title.textContent = value
    }
    getElementsByName(name) {
      const key = String(name)
      return live(new NodeList(), () => queryAll(this, '[name]').filter(
        node => node.namespaceURI === html && node.getAttribute('name') === key))
    }
    getElementById(name) {
      if (this === doc) return wrap(find(String(name), 1))
      return queryAll(this, '[id]').find(node => node.id === String(name)) ?? null
    }
    createElement(name) {
      if (!arguments.length) throw new TypeError('Expected an element name')
      const local = elementName(String(name))
      return this.contentType === 'text/html' ? makeElement(this, html, local.replace(/[A-Z]/g, c => c.toLowerCase()))
        : makeElement(this, this.contentType === 'application/xhtml+xml' ? html : null, local)
    }
    createElementNS(namespace, name) {
      if (arguments.length < 2) throw new TypeError('Expected two arguments')
      const qualifiedName = qualified(namespace, name, elementName)
      const colon = qualifiedName.name.indexOf(':')
      return makeElement(this, qualifiedName.namespace, qualifiedName.name.slice(colon + 1),
        colon < 0 ? null : qualifiedName.name.slice(0, colon))
    }
    createTextNode(value) { return owned(this, new Text(value)) }
    createComment(value) { return owned(this, new Comment(value)) }
    createCDATASection() { throw new DOMException('CDATA requires an XML document', 'NotSupportedError') }
    createProcessingInstruction(target, data) {
      if (!/^[A-Za-z_][\w.-]*$/.test(target) || String(data).includes('?>')) {
        throw new DOMException('Invalid processing instruction', 'InvalidCharacterError')
      }
      return owned(this, wrap(mutate('#comment', 0, JSON.stringify(String(data)), String(target))))
    }
    createDocumentFragment() { return owned(this, new DocumentFragment()) }
    importNode(node, deep = false) {
      if (!(node instanceof Node)) throw new TypeError('Expected a node')
      if (node instanceof Document) throw new DOMException('Cannot import a document', 'NotSupportedError')
      if (node instanceof Attr || node instanceof DocumentType) {
        const copy = node.cloneNode()
        owners.set(copy, this)
        return copy
      }
      return clone(node, this, deep)
    }
    adoptNode(node) { node.remove(); return adopt(node, this) }
    createEvent(name) {
      if (name === 'CustomEvent') return new CustomEvent('')
      if (name === 'MouseEvents' || name === 'MouseEvent') return new MouseEvent('')
      return new Event('')
    }
    hasFocus() { return !!this.activeElement }
  }
  class XMLDocument extends Document {
    get body() { return null }
    get head() { return null }
    createCDATASection(value) {
      if (String(value).includes(']]>')) throw new DOMException('Invalid CDATA', 'InvalidCharacterError')
      return owned(this, wrap(mutate('#text', 0, JSON.stringify(String(value)), '#cdata-section')))
    }
  }
  // ParentNode is a Web IDL mixin. Libraries read descriptors from each prototype.
  for (const proto of [Element.prototype, Text.prototype]) Object.defineProperty(proto, 'assignedSlot', {
    configurable: true, enumerable: true, get() {
      const slot = assignedSlots.get(this)
      return slot?.getRootNode().mode === 'open' ? slot : null
    },
  })
  const { constructor, ...parentMembers } = Object.getOwnPropertyDescriptors(ParentNode.prototype)
  for (const type of [Element, Document, DocumentFragment]) Object.defineProperties(type.prototype, parentMembers)

  function saveAttribute(node, name, attributeName, attributeNamespace, value, oldValue) {
    attrNames.delete(node)
    const operation = value === null ? 'remove.' : 'attr.'
    syncNames(write(ids.get(node), operation + name, JSON.stringify(value ?? ''), JSON.stringify(attributeNamespace ?? '')))
    if (!attributeNamespace && name === 'type' && node instanceof HTMLInputElement && node.type !== 'file') selections.delete(node)
    if (!attributeNamespace && name.startsWith('on')) contentHandler(node, name.slice(2), value)
    if (!attributeNamespace && attributeName === 'slot') syncSlots(node.parentNode, false)
    if (!attributeNamespace && attributeName === 'name' && node instanceof HTMLSlotElement) syncSlots(node, false)
    mutations.record(node, 'attributes', { attributeName, attributeNamespace, oldValue })
    components.changed(node, attributeName, oldValue, value, attributeNamespace)
    if (value !== null && !attributeNamespace && name === 'src' && scripts.size) prepareScript(node)
    if (!attributeNamespace && node instanceof HTMLImageElement && /^(src|srcset|sizes|loading)$/.test(name)) {
      if (get(node, 'loading')) loading.set(ids.get(node), node)
      else loading.delete(ids.get(node))
    }
  }
  const { Attr, NamedNodeMap, namedKeys, qualified } = installAttributes(Node, Element, Document, owners, get, saveAttribute, indexed, privateSlot)

  function Audio(src) {
    const audio = doc.createElement('audio')
    audio.preload = 'auto'
    if (src !== undefined) audio.src = src
    return audio
  }
  Audio.prototype = HTMLAudioElement.prototype
  function Image(width, height) {
    const image = doc.createElement('img')
    if (width !== undefined) image.width = width
    if (height !== undefined) image.height = height
    return image
  }
  Image.prototype = HTMLImageElement.prototype
  Object.assign(globalThis, { Node, Attr, NamedNodeMap, DOMTokenList, DOMStringMap, Document, DocumentType, XMLDocument, DOMParser, DOMImplementation, Element, HTMLElement, SVGElement, SVGSVGElement, SVGImageElement, SVGAnimatedString, MathMLElement,
    CharacterData, Text, Comment, CDATASection, ProcessingInstruction, DocumentFragment, ShadowRoot, HTMLTemplateElement, HTMLInputElement, HTMLTextAreaElement,
    HTMLFormControlsCollection, RadioNodeList, MediaError, HTMLMediaElement, HTMLUnknownElement,
    HTMLAllCollection, HTMLCollection, NodeList, Audio, Image, Option })
  const interfaces = new Set(Object.values(constructors))
  for (const type of interfaces) globalThis[type.name] = type

  // Frameworks use the Web IDL brand to leave native DOM nodes out of reactive proxies.
  for (const type of [HTMLCollection, HTMLFormControlsCollection, NodeList, RadioNodeList, NamedNodeMap, DOMTokenList, DOMStringMap, Attr, Node, Document, Text, Comment, DocumentFragment, ShadowRoot, Element, HTMLElement,
    SVGElement, SVGSVGElement, SVGImageElement, MathMLElement, HTMLUnknownElement, XMLDocument, DocumentType, CDATASection, ProcessingInstruction, ...interfaces]) {
    Object.defineProperty(type.prototype, Symbol.toStringTag, { value: type.name, configurable: true })
  }

  // HTML GlobalEventHandlers and WindowEventHandlers. The event property
  // and dispatch work for script-created events even without a native device.
  const eventTypes = new Set((
    'abort auxclick beforeinput beforematch beforetoggle blur cancel canplay canplaythrough change click close command ' +
    'contextlost contextmenu contextrestored copy cuechange cut dblclick drag dragend dragenter dragleave dragover ' +
    'dragstart drop durationchange emptied ended error focus formdata input invalid keydown keypress keyup load ' +
    'loadeddata loadedmetadata loadstart mousedown mouseenter mouseleave mousemove mouseout mouseover mouseup ' +
    'paste pause play playing progress ratechange reset resize scroll scrollend securitypolicyviolation seeked seeking ' +
    'select slotchange stalled submit suspend timeupdate toggle volumechange waiting wheel pointerdown pointerup ' +
    'compositionstart compositionend animationstart animationiteration animationend animationcancel transitionstart ' +
    'transitionrun transitioncancel transitionend webkitAnimationEnd webkitAnimationIteration webkitAnimationStart webkitTransitionEnd'
  ).split(' '))
  const windowEvents = ('afterprint beforeprint beforeunload hashchange languagechange message messageerror offline online ' +
    'pagehide pagereveal pageshow pageswap popstate rejectionhandled storage unhandledrejection unload').split(' ')
  const reflected = new Set(['blur', 'error', 'focus', 'load', 'resize', 'scroll', ...windowEvents])
  const prefixed = new Map([...eventTypes].filter(type => type.startsWith('webkit')).map(type => [type.toLowerCase(), type]))
  function contentHandler(node, type, source) {
    if (!(node instanceof HTMLElement || node instanceof SVGElement)) return
    const body = node instanceof HTMLBodyElement || node instanceof tags.frameset
    const target = body && reflected.has(type) ? node.ownerDocument.defaultView : node
    type = prefixed.get(type) ?? type
    if (target && (target === globalThis || eventTypes.has(type))) setHandler(target, type, null, source)
  }
  function wrap(id) {
    if (!id) return null
    const known = wrappers.get(id)?.deref()
    if (known) return known
    const [tag, namespace, prefix, xmlName, parent, handlers] = JSON.parse(read(id, 'identity'))
    const special = tag.startsWith('#')
    const type = tag === '#text' ? Text : tag === '#comment' ? Comment : tag === '#document-fragment' ? DocumentFragment
      : namespace === svg ? (tag === 'svg' ? SVGSVGElement : tag === 'image' ? SVGImageElement : SVGElement) : namespace === math ? MathMLElement
      : namespace === html ? (Object.hasOwn(constructors, tag) ? constructors[tag] : validName(tag) ? HTMLElement : HTMLUnknownElement) : Element
    let node = Object.setPrototypeOf(new Node(), type.prototype)
    node.nodeType = special ? (type === Text ? 3 : type === Comment ? 8 : 11) : 1
    const name = prefix ? prefix + ':' + tag : tag
    node.nodeName = namespace === html ? name.toUpperCase() : name
    // XML text and instructions use the same storage as text and comments.
    // Keep their type on the handle so deep clones and imports preserve it.
    if (xmlName) {
      Object.setPrototypeOf(node, type === Text ? CDATASection.prototype : ProcessingInstruction.prototype)
      node.nodeType = type === Text ? 4 : 7
      node.nodeName = xmlName
      if (type === Comment) node.target = xmlName
    }
    if (!special) {
      node.namespaceURI = namespace
      node.prefix = prefix
      node.tagName = node.nodeName
      node.localName = tag
    }
    if (type === HTMLFormElement) {
      const raw = node
      node = formWrapper(raw, id)
      formTargets.set(node, raw)
    }
    ids.set(node, id)
    wrappers.set(id, new WeakRef(node))
    if (parent) {
      const ancestor = wrap(parent)
      link(node, ancestor)
      if (owners.has(ancestor)) owners.set(node, owners.get(ancestor))
    }
    if (handlers) for (const [type, source] of handlers) contentHandler(node, type, source)
    return node
  }

  geometry.install(Element.prototype)
  const doc = Object.setPrototypeOf(new Node(), Document.prototype)
  ids.set(doc, 0)
  Object.assign(doc, { nodeType: 9, nodeName: '#document', readyState: 'loading',
    hidden: false, visibilityState: 'visible', referrer: '', compatMode: read(0, 'compatMode'), characterSet: 'UTF-8',
    head: doc.querySelector('head'), body: doc.querySelector('body') })
  const root = doc.querySelector('html')
  for (const node of prolog(doc, root)) documentNodes.add(node)
  documentNodes.add(root)
  class Window extends EventTarget {}
  // Libraries detect supported event names using e.g. 'onkeydown' in element.
  for (const type of eventTypes) {
    for (const proto of [HTMLElement.prototype, SVGElement.prototype, Document.prototype, globalThis]) eventProperty(proto, type)
  }
  for (const type of windowEvents) eventProperty(globalThis, type)
  for (const type of reflected) {
    eventProperty(HTMLBodyElement.prototype, type, true)
    eventProperty(tags.frameset.prototype, type, true)
  }
  for (const proto of [Document.prototype, Element.prototype, DocumentFragment.prototype]) {
    const keys = ['append', 'prepend', 'replaceChildren']
    if (proto === Element.prototype) keys.push('after', 'before', 'remove', 'replaceWith', 'slot')
    const unscopables = Object.create(null)
    for (const key of keys) unscopables[key] = true
    Object.defineProperty(proto, Symbol.unscopables, { value: unscopables, configurable: true })
  }
  eventProperty(Document.prototype, 'readystatechange')
  eventProperty(ShadowRoot.prototype, 'slotchange')
  globalThis.Window = Window
  // HTML named access lives below Window's own APIs. Assignments on window
  // shadow the name without modifying the element or the prototype.
  const byName = name => JSON.parse(find(name, 5))
  const namedProperties = Object.create(EventTarget.prototype)
  function syncNames(changes) {
    if (!changes) return
    const [added, removed] = JSON.parse(changes)
    for (const key of removed) delete namedProperties[key]
    for (const key of added) {
      if (key in namedProperties) continue
      Object.defineProperty(namedProperties, key, {
        configurable: true,
        get() {
          const matches = byName(key)
          return matches.length > 1 ? live(new HTMLCollection(), () => byName(key).map(wrap)) : wrap(matches[0])
        },
        set(value) { Object.defineProperty(this, key, { value, writable: true, enumerable: true, configurable: true }) },
      })
    }
  }
  syncNames(read(0, 'windowNames'))
  for (const [host, root, mode] of JSON.parse(read(0, 'declarativeRoots'))) {
    declarative.add(attach(wrap(host), wrap(root), mode))
  }
  Object.setPrototypeOf(Window.prototype, namedProperties)
  Object.setPrototypeOf(globalThis, Window.prototype)
  const components = createComponents(
    (name, prefix) => create(name, html, prefix),
    (root, tag = '') => JSON.parse(find(tag, 6, ids.get(root))).map(wrap),
    node => bridge.defined(ids.get(node)), validName, reportError)
  const preRemove = installTraversal(geometry.range)
  function parsed(payload) {
    syncNames(read(0, 'windowNames'))
    doc.body ??= doc.querySelector('body')
    for (const [id, previous, ...added] of JSON.parse(payload)) {
      const parent = wrap(id)
      links(parent).elements = undefined
      syncSlots(parent)
      if (mutations.active()) mutations.record(parent, 'childList', { addedNodes: added.map(wrap), previousSibling: wrap(previous) })
      if (components.active) for (const item of added) {
        const node = wrap(item)
        if (node.nodeType === 1 && node.isConnected) components.connect(node, true)
      }
    }
  }
  return { doc, start, geometry, ids, parsed, retained, events, fileList }
})
