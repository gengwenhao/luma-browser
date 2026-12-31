// One registry per page. Upgrade an existing wrapper in place so listeners and references survive.
((create, shadows, report) => {
  const definitions = new Map()
  const names = new Map()
  const upgraded = new WeakMap()
  const waiting = new Map()
  let constructing

  function invoke(node, callback, ...args) {
    try { node[callback]?.(...args) } catch (error) { report(String(error)) }
  }

  function upgrade(node) {
    const definition = definitions.get(node.localName)
    if (!definition || upgraded.has(node) || !(node instanceof HTMLElement)) return node
    const previous = constructing
    constructing = node
    try {
      Object.setPrototypeOf(node, definition.type.prototype)
      if (Reflect.construct(definition.type, []) !== node) throw new TypeError('Invalid custom element constructor')
      upgraded.set(node, definition)
    } catch (error) {
      report(String(error))
      return node
    } finally { constructing = previous }
    for (const name of definition.attributes) {
      if (node.hasAttribute(name)) invoke(node, 'attributeChangedCallback', name, null, node.getAttribute(name))
    }
    if (node.isConnected) invoke(node, 'connectedCallback')
    return node
  }

  function visit(node, fn) {
    if (node.nodeType === 1) fn(node)
    const root = shadows.get(node)
    if (root) visit(root, fn)
    for (const child of node.children ?? []) visit(child, fn)
  }
  class CustomElementRegistry {
    define(name, type) {
      if (!/^[a-z][\w.]*-[\w.-]*$/.test(name) || name !== name.toLowerCase() || typeof type !== 'function') {
        throw new TypeError('Invalid custom element definition')
      }
      if (names.has(type) || definitions.has(name)) throw new DOMException('Already defined', 'NotSupportedError')
      const attributes = new Set(type.prototype.attributeChangedCallback ? type.observedAttributes ?? [] : [])
      definitions.set(name, { type, attributes })
      names.set(type, name)
      for (const node of document.querySelectorAll(name)) upgrade(node)
      waiting.get(name)?.resolve(type)
      waiting.delete(name)
    }
    get(name) { return definitions.get(name)?.type }
    getName(type) { return names.get(type) ?? null }
    whenDefined(name) {
      if (this.get(name)) return Promise.resolve(this.get(name))
      if (!waiting.has(name)) {
        let resolve
        const promise = new Promise(done => { resolve = done })
        waiting.set(name, { promise, resolve })
      }
      return waiting.get(name).promise
    }
    upgrade(root) { visit(root, upgrade) }
  }
  Object.assign(globalThis, { CustomElementRegistry, customElements: new CustomElementRegistry() })
  return {
    upgrade,
    construct(type) {
      if (constructing && constructing.constructor === type) {
        const node = constructing
        constructing = null
        return node
      }
      const name = names.get(type)
      if (!name) throw new TypeError('Illegal constructor')
      const node = Object.setPrototypeOf(create(name), type.prototype)
      upgraded.set(node, definitions.get(name))
      return node
    },
    get active() { return definitions.size > 0 },
    connect(root, connected) {
      visit(root, node => {
        if (upgraded.has(node)) invoke(node, connected ? 'connectedCallback' : 'disconnectedCallback')
        else if (connected) upgrade(node)
      })
    },
    observes(node, name) { return upgraded.get(node)?.attributes.has(name) },
    changed(node, name, before, after) { invoke(node, 'attributeChangedCallback', name, before, after) },
  }
})
