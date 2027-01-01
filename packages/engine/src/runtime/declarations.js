// Inline declarations read the current attribute. Computed declarations read
// the current cascade and are read-only. Both retain a live, indexed view.
((bridge, ids, privateSlot) => {
  const inline = privateSlot()
  const operations = privateSlot()
  const index = key => typeof key === 'string' && /^(0|[1-9]\d*)$/.test(key)
  const property = key => key === 'cssFloat' ? 'float'
    : key.replace(/^webkit[A-Z]/, name => '-' + name).replace(/[A-Z]/g, c => '-' + c.toLowerCase())

  class CSSStyleDeclaration {
    constructor() { throw new TypeError('Illegal constructor') }
    get parentRule() { return null }
    get length() { return operations.get(this).names().length }
    get cssText() { return operations.get(this).read('text') }
    set cssText(value) { operations.get(this).write('replace', '', String(value ?? '')) }
    item(i) { return operations.get(this).names()[i >>> 0] ?? '' }
    getPropertyValue(name) { return operations.get(this).read('value', String(name)) }
    getPropertyPriority(name) { return operations.get(this).read('priority', String(name)) }
    setProperty(name, value, priority = '') {
      operations.get(this).write('set', String(name), String(value ?? ''), String(priority ?? ''))
    }
    removeProperty(name) {
      const old = this.getPropertyValue(name)
      this.setProperty(name, '')
      return old
    }
    [Symbol.iterator]() { return operations.get(this).names()[Symbol.iterator]() }
  }

  function declaration(node, pseudo) {
    const id = ids.get(node), computed = pseudo !== undefined
    const name = pseudo ? /^::?(before|after)$/i.exec(String(pseudo))?.[1].toLowerCase() : ''
    const style = key => name === undefined ? key === '*' ? [] : ''
      : JSON.parse(bridge.measure(id, 'style:' + (name ? name + ':' : '') + key))
    const read = (op, key = '') => computed ? op === 'value' ? style(key) : ''
      : JSON.parse(bridge.declaration(id, op, key))
    const names = () => computed ? style('*') : read('names')
    function write(op, key, value, priority = '') {
      if (computed) throw new DOMException('Computed styles are read-only', 'NoModificationAllowedError')
      const css = JSON.parse(bridge.declaration(id, op, key, JSON.stringify(value), priority))
      if (css !== null) node.setAttribute('style', css)
    }

    const result = new Proxy(Object.create(CSSStyleDeclaration.prototype), {
      get(target, key, receiver) {
        if (typeof key !== 'string' || key in target) return Reflect.get(target, key, receiver)
        return index(key) ? names()[key] : read('value', property(key))
      },
      set(target, key, value, receiver) {
        if (typeof key !== 'string' || key in target) return Reflect.set(target, key, value, receiver)
        if (index(key)) return false
        write('set', property(key), String(value ?? ''))
        return true
      },
      has(target, key) {
        if (key in target || typeof key !== 'string') return key in target
        return index(key) ? Number(key) < names().length : JSON.parse(bridge.declaration(id, 'supports', key))
      },
      ownKeys: target => [...names().keys()].map(String).concat(Reflect.ownKeys(target)),
      getOwnPropertyDescriptor(target, key) {
        if (!index(key)) return Reflect.getOwnPropertyDescriptor(target, key)
        const value = names()[key]
        if (value !== undefined) return { configurable: true, enumerable: true, value }
      },
    })
    operations.set(result, { names, read, write })
    return result
  }

  globalThis.CSSStyleDeclaration = CSSStyleDeclaration
  Object.defineProperty(Element.prototype, 'style', {
    configurable: true, enumerable: true,
    get() {
      if (!inline.has(this)) inline.set(this, declaration(this))
      return inline.get(this)
    },
    set(value) { this.style.cssText = value },
  })
  globalThis.getComputedStyle = (node, pseudo = '') => {
    if (!ids.get(node) || !(node instanceof Element)) throw new TypeError('Expected an element')
    return declaration(node, pseudo)
  }
})
