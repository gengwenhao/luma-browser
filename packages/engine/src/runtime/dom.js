// Node identities live in the page. Only integer handles and primitive data cross the VM boundary.
((bridge, createEvents, installGeometry, installMutations, createComponents, installTraversal) => {
  const { find, read, write, mutate } = bridge
  const ids = new WeakMap()
  const wrappers = new Map()
  const owners = new WeakMap()
  const shadows = new WeakMap()
  const styleObjects = new WeakMap()
  // Only script elements created through the DOM API are eligible, never parsed innerHTML.
  const scripts = new Set()
  function prepareScript(node) {
    if (!scripts.has(node) || node.ownerDocument !== doc || !node.isConnected) return
    const type = node.type.trim().toLowerCase()
    if (type !== 'module' && (node.noModule || !['', 'text/javascript', 'application/javascript'].includes(type))) return
    if (node.hasAttribute('src') || type === 'module' && node.textContent) {
      scripts.delete(node)
      bridge.loadScript(ids.get(node))
    } else if (node.textContent) {
      scripts.delete(node)
      try { (0, eval)(node.textContent) } catch (error) { bridge.report(String(error)) }
    }
  }
  const { start, eventProperty } = createEvents(wrap, bridge, preActivate, ids)
  const geometry = installGeometry(ids, bridge)
  const mutations = installMutations(bridge.report, snapshot)
  const html = 'http://www.w3.org/1999/xhtml'
  const svg = 'http://www.w3.org/2000/svg'
  const math = 'http://www.w3.org/1998/Math/MathML'
  const dataKey = key => 'data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const property = key => String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const get = (node, key) => read(ids.get(node), key)
  const set = (node, key, value) => write(ids.get(node), key, String(value ?? ''))
  const asNode = value => ids.has(value) ? value : new Text(String(value))
  const collection = values => Object.assign(values, { item(index) { return this[index] ?? null } })
  let focused

  class Node extends EventTarget {
    get ownerDocument() { return this.nodeType === 9 ? null : owners.get(this) ?? doc }
    get baseURI() { return this.ownerDocument && this.ownerDocument !== doc ? this.ownerDocument.URL : location.href }
    get parentNode() {
      if (this === doc) return null
      return this === doc.documentElement ? doc : wrap(get(this, 'parent'))
    }
    get parentElement() { const p = this.parentNode; return p?.nodeType === 1 ? p : null }
    get childNodes() {
      if (!childLists.has(this)) childLists.set(this, live(new NodeList(), () => childrenOf(this)))
      return childLists.get(this)
    }
    get firstChild() { return this === doc ? doc.documentElement : wrap(get(this, 'first')) }
    get lastChild() { return this === doc ? doc.documentElement : wrap(get(this, 'last')) }
    get previousSibling() { return this === doc ? null : wrap(get(this, 'previous')) }
    get nextSibling() { return this === doc ? null : wrap(get(this, 'next')) }
    get isConnected() {
      if (this.nodeType === 9) return true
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
      if (!ids.has(other)) throw new TypeError('Expected a node')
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
        const attrs = this.attributes
        if (attrs.length !== other.attributes.length || attrs.some(a => other.getAttribute(a.name) !== a.value)) return false
      }
      const a = childrenOf(this), b = childrenOf(other)
      return a.length === b.length && a.every((child, index) => child.isEqualNode(b[index]))
    }
    hasChildNodes() { return !!this.firstChild }
    get nodeValue() { return null }
    set nodeValue(value) {}
    get textContent() { return this === doc ? null : get(this, 'textContent') }
    set textContent(value) {
      if (this === doc) return
      if (this instanceof CharacterData) { this.data = value ?? ''; return }
      replaceContent(this, 'textContent', value)
    }
    cloneNode(deep = false) { return wrap(mutate('clone', ids.get(this), Number(!!deep))) }
    appendChild(node) { return this.insertBefore(node, null) }
    insertBefore(node, ref) {
      if (!ids.has(node) || node === doc || this === doc || this instanceof CharacterData) throw new TypeError('Invalid node')
      if (ref != null && ref.parentNode !== this) throw new Error('Not a child')
      if (node === ref) return node
      if (node.contains(this)) throw new Error('Cannot insert an ancestor')
      if (node.nodeType === 11) {
        for (const child of childrenOf(node)) this.insertBefore(child, ref)
        return node
      }
      const old = node.parentNode
      const wasConnected = components.active && old && node.isConnected
      const watching = mutations.active()
      const prev = watching && node.previousSibling, next = watching && node.nextSibling
      if (old) preRemove(node)
      mutate('insert', ids.get(this), ids.get(node), ids.get(ref) ?? 0)
      elements.delete(this)
      if (old) elements.delete(old)
      const owner = this.ownerDocument ?? this
      if (node.ownerDocument !== owner) adopt(node, owner)
      if (wasConnected) components.connect(node, false)
      if (owner === doc && components.active && node.nodeType === 1 && node.isConnected) components.connect(node, true)
      if (scripts.size) {
        if (scripts.has(this)) prepareScript(this)
        if (scripts.has(node)) prepareScript(node)
        else if (node.nodeType === 1 && node.isConnected) for (const script of scripts) {
          if (node.contains(script)) prepareScript(script)
        }
      }
      if (watching) {
        if (old) mutations.record(old, 'childList', { removedNodes: [node], previousSibling: prev, nextSibling: next })
        mutations.record(this, 'childList', { addedNodes: [node], previousSibling: node.previousSibling, nextSibling: ref ?? null })
      }
      return node
    }
    removeChild(node) {
      if (!ids.has(node) || node.parentNode !== this || this === doc) throw new Error('Not a child')
      const change = mutations.active() && { removedNodes: [node], previousSibling: node.previousSibling, nextSibling: node.nextSibling }
      preRemove(node)
      mutate('remove', ids.get(this), ids.get(node))
      elements.delete(this)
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
  const types = { ELEMENT_NODE: 1, TEXT_NODE: 3, COMMENT_NODE: 8, DOCUMENT_NODE: 9, DOCUMENT_FRAGMENT_NODE: 11,
    DOCUMENT_POSITION_DISCONNECTED: 1, DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4,
    DOCUMENT_POSITION_CONTAINS: 8, DOCUMENT_POSITION_CONTAINED_BY: 16, DOCUMENT_POSITION_IMPLEMENTATION_SPECIFIC: 32 }
  Object.assign(Node, types)
  Object.assign(Node.prototype, types)

  function replaceContent(node, name, value) {
    const target = node instanceof HTMLTemplateElement && name === 'innerHTML' ? node.content : node
    const connected = components.active && node.ownerDocument === doc && target.isConnected
    const removedNodes = (mutations.active() || connected) && childrenOf(target)
    preRemove(target, true)
    set(node, name, value)
    elements.delete(target)
    if (name === 'textContent' && scripts.has(node)) prepareScript(node)
    if (connected) {
      for (const child of removedNodes) components.connect(child, false)
      if (name === 'innerHTML') for (const child of target.children) components.connect(child, true)
    }
    if (removedNodes) mutations.record(target, 'childList', { removedNodes, addedNodes: childrenOf(target) })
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
    constructor(value = '') { return wrap(mutate('#text', 0, String(value))) }
  }
  class Comment extends CharacterData {
    constructor(value = '') { return wrap(mutate('#comment', 0, String(value))) }
  }
  class CDATASection extends Text {}
  class ProcessingInstruction extends CharacterData {}

  // Read the backing tree even if a component overrides the childNodes getter.
  function childrenOf(node) {
    return node === doc ? [doc.documentElement] : JSON.parse(get(node, 'children')).map(wrap)
  }
  function elementsOf(node) {
    if (!elements.has(node)) elements.set(node, childrenOf(node).filter(n => n.nodeType === 1))
    return elements.get(node)
  }
  const childLists = new WeakMap()
  const elementLists = new WeakMap()
  const elements = new WeakMap()
  const sources = new WeakMap()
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
    [Symbol.iterator]() { return Array.prototype.values.call(this) }
  }
  const indexKey = /^(0|[1-9]\d*)$/
  const indices = {
    get(target, key, list) {
      if (key in target || typeof key !== 'string') return Reflect.get(target, key, list)
      return indexKey.test(key) ? items(list)[key] : target.namedItem?.(key) ?? undefined
    },
    has(target, key) {
      return key in target || typeof key === 'string' && indexKey.test(key) && Number(key) < items(target).length
    },
  }
  function indexed(target, source) {
    const list = new Proxy(target, indices)
    sources.set(target, source)
    sources.set(list, source)
    return list
  }
  function queryAll(root, selector) { return JSON.parse(find(selector, 2, ids.get(root))).map(wrap) }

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
    append(...items) { for (const item of items) this.appendChild(asNode(item)) }
    prepend(...items) { const first = this.firstChild; for (const item of items) this.insertBefore(asNode(item), first) }
    replaceChildren(...items) { this.textContent = ''; this.append(...items) }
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
      const classes = String(name).trim().split(/\s+/)
      return live(new HTMLCollection(), () => classes[0] ? queryAll(this, '[class]').filter(
        node => classes.every(token => node.classList.contains(token))) : [])
    }
  }
  class DocumentFragment extends Node {
    constructor() { return wrap(mutate('#document-fragment', 0, '')) }
  }

  class ShadowRoot extends DocumentFragment {
    get innerHTML() { return childrenOf(this).map(serialize).join('') }
    set innerHTML(markup) { this.replaceChildren(document.createRange().createContextualFragment(markup)) }
    getElementById(id) { return queryAll(this, '[id]').find(n => n.id === String(id)) ?? null }
  }

  function tokens(node) {
    const list = () => new Set((node.getAttribute('class') ?? '').split(/\s+/).filter(Boolean))
    const change = (names, add) => {
      const items = list()
      for (const name of names) add ? items.add(name) : items.delete(name)
      node.setAttribute('class', [...items].join(' '))
    }
    return {
      get length() { return list().size },
      get value() { return node.getAttribute('class') ?? '' },
      set value(value) { node.setAttribute('class', value) },
      contains: name => list().has(name),
      add(...names) { change(names, true) },
      remove(...names) { change(names, false) },
      toggle(name, force) {
        const add = force === undefined ? !list().has(name) : !!force
        change([name], add)
        return add
      },
      [Symbol.iterator]() { return list().values() },
      toString() { return this.value },
    }
  }

  function styleFor(node) {
    const values = {
      get cssText() { return node.getAttribute('style') ?? '' },
      set cssText(value) { node.setAttribute('style', value) },
      getPropertyValue(key) { return get(node, 'style.' + key) },
      setProperty(key, value) {
        value = String(value ?? '')
        const oldValue = node.getAttribute('style')
        if (!/!\s*important/i.test(oldValue ?? '') && values.getPropertyValue(key) === value) return
        set(node, 'style.' + key, value)
        mutations.record(node, 'attributes', { attributeName: 'style', oldValue })
      },
      removeProperty(key) { const old = values.getPropertyValue(key); if (old) values.setProperty(key, ''); return old },
    }
    return new Proxy(values, {
      get: (target, key) => key in target ? target[key] : values.getPropertyValue(property(key)),
      set(target, key, value) {
        if (key === 'cssText') values.cssText = value
        else values.setProperty(property(key), value)
        return true
      },
    })
  }

  const escaped = text => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  function serialize(node) {
    if (node.nodeType === 3) return escaped(node.data)
    if (node.nodeType === 8) return '<!--' + node.data + '-->'
    const tag = node.localName
    const attrs = node.attributes.map(({ name, value }) => ' ' + name + '="' + escaped(value).replace(/"/g, '&quot;') + '"').join('')
    const open = '<' + tag + attrs + '>'
    if (/^(area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/.test(tag)) return open
    return open + node.innerHTML + '</' + tag + '>'
  }

  const clicking = new WeakSet()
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
      if (mode !== 'open' && mode !== 'closed') throw new TypeError('Invalid shadow mode')
      if (shadows.has(this)) throw new DOMException('Host already has a shadow tree', 'NotSupportedError')
      const root = Object.setPrototypeOf(new DocumentFragment(), ShadowRoot.prototype)
      Object.defineProperties(root, { host: { value: this }, mode: { value: mode } })
      mutate('shadow', ids.get(this), ids.get(root))
      shadows.set(this, root)
      return root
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
    get attributes() {
      const items = collection(Object.entries(JSON.parse(get(this, 'attributes')))
        .map(([name, value]) => ({ name, value, localName: name, nodeName: name, nodeValue: value, ownerElement: this })))
      items.getNamedItem = name => items.find(a => a.name === attributeKey(this, name)) ?? null
      return items
    }
    getAttributeNode(name) { return this.attributes.getNamedItem(name) }
    hasAttributes() { return this.attributes.length > 0 }
    getAttributeNames() { return this.attributes.map(attr => attr.name) }
    getAttribute(name) { return get(this, 'attr.' + attributeKey(this, name)) }
    hasAttribute(name) { return this.getAttribute(name) !== null }
    setAttribute(name, value) {
      const attributeName = attributeKey(this, name)
      const observed = components.observes(this, attributeName)
      const oldValue = (mutations.active() || observed) && this.getAttribute(attributeName)
      set(this, 'attr.' + attributeName, String(value))
      if (observed) components.changed(this, attributeName, oldValue, String(value))
      if (attributeName === 'src' && scripts.has(this)) prepareScript(this)
      mutations.record(this, 'attributes', { attributeName, oldValue })
    }
    removeAttribute(name) {
      const attributeName = attributeKey(this, name)
      const oldValue = this.getAttribute(attributeName)
      if (oldValue === null) return
      set(this, 'remove.' + attributeName, '')
      if (components.observes(this, attributeName)) components.changed(this, attributeName, oldValue, null)
      mutations.record(this, 'attributes', { attributeName, oldValue })
    }
    toggleAttribute(name, force) {
      const present = this.hasAttribute(name)
      const enabled = force === undefined ? !present : !!force
      if (enabled && !present) this.setAttribute(name, '')
      if (!enabled && present) this.removeAttribute(name)
      return enabled
    }
    setAttributeNS(namespace, name, value) { this.setAttribute(name, value) }
    removeAttributeNS(namespace, name) { this.removeAttribute(name) }
    matches(selector) {
      const query = String(selector)
      // Plain HTML tag names are already available in this realm.
      if (this.namespaceURI === html && /^[a-z][a-z0-9-]*$/.test(query)) return this.localName === query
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
    get classList() { return cached(this, 'classList', tokens(this)) }
    get style() {
      if (!styleObjects.has(this)) styleObjects.set(this, styleFor(this))
      return styleObjects.get(this)
    }
    set style(value) { this.style.cssText = value }
    get dataset() {
      return cached(this, 'dataset', new Proxy({}, {
        get: (_, key) => this.getAttribute(dataKey(key)) ?? undefined,
        set: (_, key, value) => { this.setAttribute(dataKey(key), value); return true },
        deleteProperty: (_, key) => { this.removeAttribute(dataKey(key)); return true },
      }))
    }
  }
  function attributeKey(node, key) { return node.namespaceURI === html ? String(key).toLowerCase() : String(key) }
  function cached(node, key, value) {
    Object.defineProperty(node, key, { value, configurable: true })
    return value
  }

  class HTMLElement extends Element {
    constructor() { return components.construct(new.target) }
    get innerText() { return this.textContent }
    set innerText(value) { this.textContent = value }
    focus() {
      if (focused === this || !this.isConnected || this.disabled) return
      focused?.blur()
      focused = this
      this.dispatchEvent(new FocusEvent('focus'))
      this.dispatchEvent(new FocusEvent('focusin', { bubbles: true }))
    }
    blur() {
      if (focused !== this) return
      focused = null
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
  class MathMLElement extends Element {}
  class HTMLTemplateElement extends HTMLElement {
    get content() { return wrap(mutate('content', ids.get(this))) }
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
  class HTMLInputElement extends HTMLElement {
    get defaultChecked() { return this.hasAttribute('checked') }
    set defaultChecked(value) { this.toggleAttribute('checked', !!value) }
    get checked() { return !!get(this, 'checked') }
    set checked(value) { set(this, 'checked', value ? '1' : '') }
    get defaultValue() { return this.getAttribute('value') ?? '' }
    set defaultValue(value) { this.setAttribute('value', value) }
    get value() { return get(this, 'value') }
    set value(value) { set(this, 'value', value) }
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
    get value() { return get(this, 'value') }
    set value(value) { set(this, 'value', value) }
    get type() { return 'textarea' }
  }
  class HTMLSlotElement extends HTMLElement {
    assignedNodes(options) {
      const root = this.getRootNode()
      const nodes = root.host ? childrenOf(root.host).filter(n => (n.slot ?? '') === this.name) : []
      if (!options?.flatten) return nodes
      return (nodes.length ? nodes : childrenOf(this)).flatMap(n => n instanceof HTMLSlotElement ? n.assignedNodes(options) : n)
    }
    assignedElements(options) { return this.assignedNodes(options).filter(n => n instanceof Element) }
  }
  class HTMLDivElement extends HTMLElement {}
  class HTMLSpanElement extends HTMLElement {}
  class HTMLScriptElement extends HTMLElement {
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
  class HTMLCanvasElement extends HTMLElement {
    getContext() { return null }
  }
  class HTMLImageElement extends HTMLElement {
    get complete() { return JSON.parse(get(this, 'picture'))?.complete ?? !this.getAttribute('src') }
    get naturalWidth() { return JSON.parse(get(this, 'picture'))?.width ?? 0 }
    get naturalHeight() { return JSON.parse(get(this, 'picture'))?.height ?? 0 }
    get currentSrc() {
      const src = JSON.parse(get(this, 'picture'))?.src
      if (!src) return ''
      try { return new URL(src, this.baseURI).href } catch { return '' }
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
  class HTMLAnchorElement extends HTMLElement {
    toString() { return this.href }
    get text() { return this.textContent }
    set text(value) { this.textContent = value }
  }
  for (const key of ['origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash', 'username', 'password']) {
    Object.defineProperty(HTMLAnchorElement.prototype, key, {
      get() { return URL.parse(this.href)?.[key] ?? '' },
      set: key === 'origin' ? undefined : function (value) {
        const url = URL.parse(this.href)
        if (url) { url[key] = value; this.href = url.href }
      },
    })
  }
  class HTMLFormElement extends HTMLElement {
    get elements() {
      return live(new HTMLCollection(), () => queryAll(this.ownerDocument, 'input,textarea,button,select').filter(n => n.form === this))
    }
    get length() { return this.elements.length }
    get method() { return (this.getAttribute('method') || 'get').toLowerCase() }
    set method(value) { this.setAttribute('method', value) }
    submit() { if (this.isConnected && this.ownerDocument === doc) bridge.submit(ids.get(this)) }
    requestSubmit(submitter = null) {
      if (submitter && (submitter.form !== this || (submitter.type || 'submit') !== 'submit')) throw new TypeError('Invalid submitter')
      if (this.dispatchEvent(new SubmitEvent('submit', { submitter, bubbles: true, cancelable: true })) &&
        this.isConnected && this.ownerDocument === doc) bridge.submit(ids.get(submitter ?? this))
    }
  }
  const constructors = { select: HTMLSelectElement, option: HTMLOptionElement,
    label: HTMLLabelElement, video: HTMLVideoElement, audio: HTMLAudioElement, canvas: HTMLCanvasElement, slot: HTMLSlotElement, div: HTMLDivElement, span: HTMLSpanElement,
    script: HTMLScriptElement, link: HTMLLinkElement, style: HTMLStyleElement, input: HTMLInputElement, textarea: HTMLTextAreaElement, template: HTMLTemplateElement,
    img: HTMLImageElement, iframe: HTMLIFrameElement, button: HTMLButtonElement, a: HTMLAnchorElement, form: HTMLFormElement }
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
    Object.defineProperty(type.prototype, 'form', { get() { return wrap(get(this, 'form')) } })
  }
  HTMLInputElement.prototype.indeterminate = false
  reflect(HTMLButtonElement.prototype, ['type', 'value'])
  HTMLMediaElement.prototype.error = null
  reflect(HTMLMediaElement.prototype, ['preload'])
  reflect(HTMLMediaElement.prototype, ['autoplay', 'controls', 'loop', 'muted'], true)
  reflect(HTMLVideoElement.prototype, ['width', 'height', 'poster'])
  reflect(HTMLCanvasElement.prototype, ['width', 'height'])
  reflect(HTMLImageElement.prototype, ['alt', 'srcset', 'sizes', 'loading', 'decoding', 'crossOrigin'])
  for (const name of ['width', 'height']) Object.defineProperty(HTMLImageElement.prototype, name, {
    get() { return this.getBoundingClientRect()[name] || Number(this.getAttribute(name)) || (name === 'width' ? this.naturalWidth : this.naturalHeight) },
    set(value) { this.setAttribute(name, Number(value) >>> 0) },
  })
  reflect(HTMLScriptElement.prototype, ['type', 'nonce', 'crossOrigin'])
  reflect(HTMLScriptElement.prototype, ['async', 'defer', 'noModule'], true)
  reflect(HTMLAnchorElement.prototype, ['rel', 'target', 'download'])
  reflect(HTMLLinkElement.prototype, ['rel', 'type', 'media'])
  reflect(HTMLStyleElement.prototype, ['type', 'media'])
  reflect(HTMLStyleElement.prototype, ['disabled'], true)
  for (const [type, key] of [[HTMLMediaElement, 'src'], [HTMLImageElement, 'src'], [HTMLScriptElement, 'src'], [HTMLLinkElement, 'href'],
    [HTMLIFrameElement, 'src'], [HTMLAnchorElement, 'href'], [HTMLFormElement, 'action']]) {
    Object.defineProperty(type.prototype, key, {
      get() {
        const value = this.getAttribute(key)
        if (value === null) return ''
        try { return new URL(value, this.baseURI).href } catch { return value }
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

  class DOMParser {
    parseFromString(input, type) {
      if (type !== 'text/html') throw new TypeError('Only HTML documents are supported')
      return detached(wrap(mutate('parseHTML', 0, String(input))))
    }
  }
  function detached(root) {
    const other = Object.setPrototypeOf(new DocumentFragment(), Document.prototype)
    Object.assign(other, { nodeType: 9, nodeName: '#document', readyState: 'complete', documentElement: root })
    other.appendChild(root)
    other.head = other.querySelector('head')
    other.body = other.querySelector('body')
    return other
  }
  class DOMImplementation {
    hasFeature() { return true }
    createHTMLDocument(title) {
      // The detached tree shares node handles, never the active document's script or navigation state.
      const other = new DOMParser().parseFromString('', 'text/html')
      if (title !== undefined) other.title = title
      return other
    }
  }

  // document.all is a live, callable collection. QuickJS doesn't expose the
  // legacy [[IsHTMLDDA]] flag, so Boolean() and typeof still use JS semantics.
  const allElements = new WeakMap()
  class HTMLAllCollection {}
  function all(doc) {
    const elements = () => queryAll(doc, '*')
    const named = key => {
      if (!key) return null
      const matches = elements().filter(node => node.id === key ||
        /^(a|button|embed|form|frame|frameset|iframe|img|input|map|meta|object|select|textarea)$/.test(node.localName) &&
        node.getAttribute('name') === key)
      return matches.length > 1 ? collection(matches) : matches[0] ?? null
    }
    const item = key => key == null ? null : /^(0|[1-9]\d*)$/.test(key) ? elements()[key] ?? null : named(String(key))
    const callable = Object.setPrototypeOf(key => item(key), HTMLAllCollection.prototype)
    Object.defineProperty(callable, 'length', { get: () => elements().length })
    delete callable.name
    Object.assign(callable, { item, namedItem: named, [Symbol.iterator]() { return elements()[Symbol.iterator]() } })
    return new Proxy(callable, {
      get(target, key) { return typeof key !== 'string' || key in target ? target[key] : item(key) ?? undefined },
    })
  }

  class Document extends Node {
    get all() {
      if (!allElements.has(this)) allElements.set(this, all(this))
      return allElements.get(this)
    }
    get implementation() { return cached(this, 'implementation', new DOMImplementation()) }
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
    get contentType() { return 'text/html' }
    get forms() { return this.getElementsByTagName('form') }
    get currentScript() { return this === doc ? wrap(read(0, 'currentScript')) : null }
    get scripts() { return this.getElementsByTagName('script') }
    get images() { return this.getElementsByTagName('img') }
    get links() { return live(new HTMLCollection(), () => queryAll(this, 'a[href],area[href]')) }
    get cookie() { return this === doc ? read(0, 'cookie') : '' }
    set cookie(line) { if (this === doc) write(0, 'cookie', String(line)) }
    get title() { return this === doc ? read(0, 'title') : this.head.querySelector('title')?.textContent ?? '' }
    set title(value) {
      if (this === doc) return write(0, 'title', String(value))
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
    createElement(name) { return this.createElementNS(html, String(name).toLowerCase()) }
    createElementNS(namespace, name) {
      const node = owned(this, wrap(mutate('create', 0, String(name), String(namespace ?? ''))))
      if (node instanceof HTMLScriptElement) scripts.add(node)
      return this === doc ? components.upgrade(node) : node
    }
    createTextNode(value) { return owned(this, new Text(value)) }
    createComment(value) { return owned(this, new Comment(value)) }
    createCDATASection() { throw new DOMException('CDATA requires an XML document', 'NotSupportedError') }
    createProcessingInstruction(target, data) {
      if (!/^[A-Za-z_][\w.-]*$/.test(target) || String(data).includes('?>')) {
        throw new DOMException('Invalid processing instruction', 'InvalidCharacterError')
      }
      const item = Object.setPrototypeOf(this.createComment(data), ProcessingInstruction.prototype)
      item.nodeType = 7
      item.nodeName = item.target = String(target)
      return item
    }
    createDocumentFragment() { return owned(this, new DocumentFragment()) }
    importNode(node, deep = false) { return adopt(node.cloneNode(deep), this) }
    adoptNode(node) { node.remove(); return adopt(node, this) }
    createEvent(name) {
      if (name === 'CustomEvent') return new CustomEvent('')
      if (name === 'MouseEvents' || name === 'MouseEvent') return new MouseEvent('')
      return new Event('')
    }
    hasFocus() { return !!this.activeElement }
  }
  // ParentNode is a Web IDL mixin. Libraries read descriptors from each prototype.
  const { constructor, ...parentMembers } = Object.getOwnPropertyDescriptors(ParentNode.prototype)
  for (const type of [Element, Document, DocumentFragment]) Object.defineProperties(type.prototype, parentMembers)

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
  Object.assign(globalThis, { Node, Document, DOMParser, DOMImplementation, Element, HTMLElement, SVGElement, SVGSVGElement, SVGAnimatedString, MathMLElement,
    CharacterData, Text, Comment, CDATASection, ProcessingInstruction, DocumentFragment, ShadowRoot, HTMLTemplateElement, HTMLInputElement, HTMLTextAreaElement,
    HTMLSelectElement, HTMLOptionElement, Option, HTMLLabelElement, HTMLButtonElement, HTMLImageElement, HTMLIFrameElement, HTMLAnchorElement, HTMLFormElement,
    MediaError, HTMLMediaElement, HTMLVideoElement, HTMLAudioElement, HTMLCanvasElement,
    HTMLSlotElement, HTMLDivElement, HTMLSpanElement, HTMLScriptElement, HTMLLinkElement, HTMLStyleElement, HTMLAllCollection, HTMLCollection, NodeList, Audio, Image })

  // Frameworks use the Web IDL brand to leave native DOM nodes out of reactive proxies.
  for (const type of [HTMLCollection, NodeList, Node, Document, Text, Comment, DocumentFragment, ShadowRoot, Element, HTMLElement,
    SVGElement, SVGSVGElement, MathMLElement, ...Object.values(constructors)]) {
    Object.defineProperty(type.prototype, Symbol.toStringTag, { value: type.name, configurable: true })
  }

  function wrap(id) {
    if (!id) return null
    if (wrappers.has(id)) return wrappers.get(id)
    const tag = read(id, 'tag')
    const special = tag.startsWith('#')
    const namespace = special ? null : read(id, 'namespace')
    const type = tag === '#text' ? Text : tag === '#comment' ? Comment : tag === '#document-fragment' ? DocumentFragment
      : namespace === svg ? (tag === 'svg' ? SVGSVGElement : SVGElement) : namespace === math ? MathMLElement
      : namespace === html ? (Object.hasOwn(constructors, tag) ? constructors[tag] : HTMLElement) : Element
    const node = Object.create(type.prototype)
    node.nodeType = special ? (type === Text ? 3 : type === Comment ? 8 : 11) : 1
    node.nodeName = namespace === html ? tag.toUpperCase() : tag
    ids.set(node, id)
    wrappers.set(id, node)
    if (!special) {
      node.namespaceURI = namespace
      node.tagName = node.nodeName
      node.localName = tag
    }
    return node
  }

  geometry.install(Element.prototype)
  const doc = Object.create(Document.prototype)
  ids.set(doc, 0)
  Object.assign(doc, { nodeType: 9, nodeName: '#document', readyState: 'loading',
    hidden: false, visibilityState: 'visible', referrer: '', compatMode: 'CSS1Compat', characterSet: 'UTF-8',
    documentElement: doc.querySelector('html'), head: doc.querySelector('head'), body: doc.querySelector('body') })
  class Window extends EventTarget {}
  // Libraries detect supported event names using e.g. 'onkeydown' in element.
  for (const type of ['click', 'dblclick', 'keydown', 'keyup', 'keypress', 'beforeinput', 'input', 'change',
    'submit', 'reset', 'focus', 'blur', 'mousedown', 'mouseup', 'mousemove', 'pointerdown', 'pointerup',
    'scroll', 'wheel', 'load', 'error', 'compositionstart', 'compositionend']) {
    for (const target of [HTMLElement, SVGElement, Document, Window]) eventProperty(target.prototype, type)
  }
  globalThis.Window = Window
  Object.setPrototypeOf(globalThis, Window.prototype)
  const components = createComponents(name => wrap(mutate('create', 0, name, html)), shadows, bridge.report)
  const preRemove = installTraversal(geometry.range)
  return { doc, start, geometry, ids }
})
