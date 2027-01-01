// A registry belongs to the page. Upgrade existing wrappers in place so
// listeners and references survive, including elements inside shadow trees.
((create, candidates, defined, validName, exception) => {
  const definitions = new Map()
  const names = new Map()
  const upgraded = new WeakMap()
  const failed = new WeakSet()
  const waiting = new Map()
  const reactions = new WeakMap()
  let constructing

  function enqueue(node, fn, ...args) {
    if (!fn) return
    let queue = reactions.get(node)
    if (!queue) reactions.set(node, queue = [])
    queue.push({ fn, args })
  }

  // A callback that changes another attribute runs a nested reaction step.
  // It drains the same queue, including earlier, still pending callbacks.
  function invoke(node) {
    const queue = reactions.get(node)
    while (queue?.length) {
      const { fn, args } = queue.shift()
      try { fn.apply(node, args) } catch (error) { exception(error) }
    }
  }

  function upgrade(node, fresh = false) {
    const definition = definitions.get(node.localName)
    if (!definition || upgraded.has(node) || failed.has(node)) return node
    const previous = constructing
    const prefix = node.prefix
    const tag = node.localName
    failed.add(node)
    if (fresh && prefix) {
      node.prefix = null
      node.tagName = node.nodeName = tag.toUpperCase()
    }
    if (!fresh && definition.attributes.size) {
      for (const attr of node.attributes) if (definition.attributes.has(attr.localName)) {
        enqueue(node, definition.attributeChangedCallback, attr.localName, null, attr.value, attr.namespaceURI)
      }
    }
    if (!fresh && node.isConnected) enqueue(node, definition.connectedCallback)
    constructing = { node, type: definition.type }
    try {
      Object.setPrototypeOf(node, definition.type.prototype)
      const constructed = Reflect.construct(definition.type, [])
      if (!(constructed instanceof HTMLElement)) throw new TypeError('Expected an HTML element')
      if (fresh && (constructed !== node || node.hasAttributes() || node.firstChild || node.parentNode || node.ownerDocument !== document)) {
        throw new DOMException('Invalid state after custom element construction', 'NotSupportedError')
      }
      if (constructed !== node) throw new TypeError('Invalid custom element constructor')
      if (fresh && prefix) {
        node.prefix = prefix
        node.tagName = node.nodeName = (prefix + ':' + tag).toUpperCase()
      }
      failed.delete(node)
      upgraded.set(node, definition)
      defined(node)
    } catch (error) {
      reactions.delete(node)
      exception(error)
      if (!fresh) return node
      const fallback = Object.setPrototypeOf(create(tag, prefix), HTMLUnknownElement.prototype)
      failed.add(fallback)
      return fallback
    } finally { constructing = previous }
    invoke(node)
    return node
  }

  function visit(root, connected) {
    if (!definitions.size) return
    const nodes = candidates(root)
    for (const node of nodes) {
      const definition = upgraded.get(node)
      if (!definition && connected !== false) enqueue(node, upgrade, node)
      else if (definition && connected !== undefined) enqueue(node, connected ? definition.connectedCallback : definition.disconnectedCallback)
    }
    for (const node of nodes) invoke(node)
  }
  class CustomElementRegistry {
    define(name, type) {
      name = String(name)
      if (typeof type !== 'function' || !type.prototype) throw new TypeError('Expected a constructor')
      if (!validName(name)) throw new DOMException('Invalid custom element name', 'SyntaxError')
      if (names.has(type) || definitions.has(name)) throw new DOMException('Already defined', 'NotSupportedError')
      const definition = { type, attributes: new Set() }
      for (const key of ['connectedCallback', 'disconnectedCallback', 'attributeChangedCallback']) {
        const callback = type.prototype[key]
        if (callback !== undefined && typeof callback !== 'function') throw new TypeError('Expected a callback')
        definition[key] = callback
      }
      if (definition.attributeChangedCallback) definition.attributes = new Set(Array.from(type.observedAttributes ?? [], String))
      definitions.set(name, definition)
      names.set(type, name)
      for (const node of candidates(document, name)) upgrade(node)
      waiting.get(name)?.resolve(type)
      waiting.delete(name)
    }
    get(name) { return definitions.get(String(name))?.type }
    getName(type) { return names.get(type) ?? null }
    whenDefined(name) {
      name = String(name)
      if (!validName(name)) return Promise.reject(new DOMException('Invalid custom element name', 'SyntaxError'))
      if (this.get(name)) return Promise.resolve(this.get(name))
      if (!waiting.has(name)) {
        let resolve
        const promise = new Promise(done => { resolve = done })
        waiting.set(name, { promise, resolve })
      }
      return waiting.get(name).promise
    }
    upgrade(root) {
      if (!(root instanceof Node)) throw new TypeError('Expected a node')
      visit(root)
    }
  }
  Object.assign(globalThis, { CustomElementRegistry, customElements: new CustomElementRegistry() })
  return {
    initialize(node) { return upgrade(node, true) },
    upgradeTree: visit,
    construct(type) {
      if (constructing?.type === type) {
        const { node } = constructing
        constructing = null
        return node
      }
      const name = names.get(type)
      if (!name) throw new TypeError('Illegal constructor')
      const node = Object.setPrototypeOf(create(name), type.prototype)
      upgraded.set(node, definitions.get(name))
      defined(node)
      return node
    },
    get active() { return definitions.size > 0 },
    connect: visit,
    changed(node, name, before, after, namespace = null) {
      const definition = upgraded.get(node)
      if (definition?.attributes.has(name)) {
        enqueue(node, definition.attributeChangedCallback, name, before, after, namespace)
        invoke(node)
      }
    },
  }
})
