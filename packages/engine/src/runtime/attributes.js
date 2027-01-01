// DOM distinguishes the first matching qualified name from a (namespace,
// local name) pair. Attr objects stay live until removed or replaced.
((Node, Element, Document, owners, get, save, indexed, privateSlot) => {
  const bindings = privateSlot(), nodes = privateSlot(), maps = privateSlot(), elements = privateSlot()
  const lower = name => String(name).replace(/[A-Z]/g, c => c.toLowerCase())
  const html = node => node.namespaceURI === 'http://www.w3.org/1999/xhtml' && node.ownerDocument.contentType === 'text/html'
  const key = (node, name) => html(node) ? lower(name) : String(name)
  const ns = value => value == null ? null : String(value) || null
  const local = row => row.namespace ? row.name.slice(row.name.indexOf(':') + 1) : row.name
  const identity = row => JSON.stringify([row.namespace, local(row)])
  const rows = node => JSON.parse(get(node, 'attributes'))
  const first = (node, name) => JSON.parse(get(node, 'attribute.' + key(node, name)))
  function byNS(node, namespace, name) {
    namespace = ns(namespace)
    name = String(name)
    return rows(node).find(row => row.namespace === namespace && local(row) === name)
  }
  function valid(name) {
    if (!name || /[\0\t\n\f\r />=]/.test(name)) throw new DOMException('Invalid attribute name', 'InvalidCharacterError')
    return name
  }
  function qualified(namespace, name, validate = valid) {
    namespace = ns(namespace)
    name = String(name)
    const colon = name.indexOf(':')
    const prefix = colon < 0 ? null : name.slice(0, colon)
    if (prefix !== null && (!prefix || /[\0\t\n\f\r />]/.test(prefix))) throw new DOMException('Invalid prefix', 'InvalidCharacterError')
    validate(name.slice(colon + 1))
    if (prefix && !namespace || prefix === 'xml' && namespace !== 'http://www.w3.org/XML/1998/namespace' ||
      (prefix === 'xmlns' || name === 'xmlns') !== (namespace === 'http://www.w3.org/2000/xmlns/')) {
      throw new DOMException('Invalid attribute namespace', 'NamespaceError')
    }
    return { namespace, name, value: '' }
  }

  class Attr extends Node {
    constructor(doc, row, element = null) {
      super()
      owners.set(this, doc)
      bindings.set(this, { row, element })
    }
    get nodeType() { return 2 }
    get name() { return bindings.get(this).row.name }
    get nodeName() { return this.name }
    get localName() { return local(bindings.get(this).row) }
    get namespaceURI() { return bindings.get(this).row.namespace }
    get prefix() { return this.name === this.localName ? null : this.name.slice(0, this.name.indexOf(':')) }
    get specified() { return true }
    get ownerElement() { return bindings.get(this).element }
    get parentNode() { return null }
    get firstChild() { return null }
    get lastChild() { return null }
    get previousSibling() { return null }
    get nextSibling() { return null }
    get isConnected() { return false }
    get value() {
      const { element, row } = bindings.get(this)
      return element ? byNS(element, row.namespace, local(row))?.value ?? '' : row.value
    }
    set value(value) {
      const { element, row } = bindings.get(this)
      if (element) change(element, { ...row, value: this.value }, String(value))
      else row.value = String(value)
    }
    get nodeValue() { return this.value }
    set nodeValue(value) { this.value = value ?? '' }
    get textContent() { return this.value }
    set textContent(value) { this.value = value ?? '' }
    cloneNode() { return new Attr(this.ownerDocument, { ...bindings.get(this).row, value: this.value }) }
  }
  function owned(node, row, attr) {
    if (!row) return null
    if (!nodes.has(node)) nodes.set(node, new Map())
    const cache = nodes.get(node), id = identity(row)
    if (!cache.has(id)) cache.set(id, attr ?? new Attr(node.ownerDocument, row, node))
    return cache.get(id)
  }
  function change(node, row, value, replacement) {
    if (!row) return
    const cache = nodes.get(node), id = identity(row)
    const old = cache?.get(id)
    if (old && (value === null || replacement)) {
      bindings.set(old, { element: null, row })
      cache.delete(id)
    }
    if (replacement) {
      const state = bindings.get(replacement)
      state.element = node
      owners.set(replacement, node.ownerDocument)
      owned(node, state.row, replacement)
      row = { ...state.row, value: row.value }
    }
    save(node, row.name, local(row), row.namespace, value, row.value)
  }
  function attach(node, attr) {
    if (!bindings.has(attr)) throw new TypeError('Expected an Attr')
    if (attr.ownerElement === node) return attr
    if (attr.ownerElement) throw new DOMException('Attribute already in use', 'InUseAttributeError')
    const row = byNS(node, attr.namespaceURI, attr.localName)
    const old = owned(node, row)
    change(node, row ?? { ...bindings.get(attr).row, value: null }, attr.value, attr)
    return old
  }
  function remove(node, attr) {
    if (!attr || attr.ownerElement !== node) throw new DOMException('Attribute not found', 'NotFoundError')
    change(node, { ...bindings.get(attr).row, value: attr.value }, null)
    return attr
  }
  class NamedNodeMap {
    get length() { return rows(elements.get(this)).length }
    item(index) { return this[index >>> 0] ?? null }
    getNamedItem(name) { return elements.get(this).getAttributeNode(name) }
    getNamedItemNS(ns, name) { return elements.get(this).getAttributeNodeNS(ns, name) }
    setNamedItem(attr) { return attach(elements.get(this), attr) }
    setNamedItemNS(attr) { return attach(elements.get(this), attr) }
    removeNamedItem(name) { return remove(elements.get(this), this.getNamedItem(name)) }
    removeNamedItemNS(ns, name) { return remove(elements.get(this), this.getNamedItemNS(ns, name)) }
    [Symbol.iterator]() { return Array.prototype.values.call(this) }
  }
  function namedKeys(map) {
    const node = elements.get(map)
    return rows(node).map(row => row.name).filter(name => name === key(node, name) && !(name in map))
  }
  class Attributes {
    get attributes() {
      if (!maps.has(this)) {
        const target = new NamedNodeMap()
        const map = indexed(target, () => rows(this).map(row => owned(this, row)))
        elements.set(target, this)
        elements.set(map, this)
        maps.set(this, map)
      }
      return maps.get(this)
    }
    getAttributeNode(name) { return owned(this, first(this, name)) }
    getAttributeNodeNS(ns, name) { return owned(this, byNS(this, ns, name)) }
    setAttributeNode(attr) { return attach(this, attr) }
    setAttributeNodeNS(attr) { return attach(this, attr) }
    removeAttributeNode(attr) {
      if (!bindings.has(attr)) throw new TypeError('Expected an Attr')
      return remove(this, attr)
    }
    hasAttributes() { return rows(this).length > 0 }
    getAttributeNames() { return rows(this).map(row => row.name) }
    getAttribute(name) { return JSON.parse(get(this, 'attr.' + key(this, name))) }
    getAttributeNS(ns, name) { return byNS(this, ns, name)?.value ?? null }
    hasAttribute(name) { return this.getAttribute(name) !== null }
    hasAttributeNS(ns, name) { return !!byNS(this, ns, name) }
    setAttribute(name, value) {
      name = valid(key(this, name))
      change(this, first(this, name) ?? { name, namespace: null, value: null }, String(value))
    }
    setAttributeNS(ns, name, value) {
      const row = qualified(ns, name)
      change(this, byNS(this, row.namespace, local(row)) ?? { ...row, value: null }, String(value))
    }
    removeAttribute(name) { change(this, first(this, name), null) }
    removeAttributeNS(ns, name) { change(this, byNS(this, ns, name), null) }
    toggleAttribute(name, force) {
      name = valid(String(name))
      const present = this.hasAttribute(name)
      const enabled = force === undefined ? !present : !!force
      if (enabled && !present) this.setAttribute(name, '')
      if (!enabled && present) this.removeAttribute(name)
      return enabled
    }
  }
  const { constructor, ...methods } = Object.getOwnPropertyDescriptors(Attributes.prototype)
  Object.defineProperties(Element.prototype, methods)
  Object.assign(Document.prototype, {
    createAttribute(name) {
      name = valid(this.contentType === 'text/html' ? lower(name) : String(name))
      return new Attr(this, { name, namespace: null, value: '' })
    },
    createAttributeNS(ns, name) { return new Attr(this, qualified(ns, name)) },
  })
  return { Attr, NamedNodeMap, namedKeys, qualified }
})
