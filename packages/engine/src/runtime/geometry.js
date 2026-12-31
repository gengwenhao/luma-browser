// All coordinates come from the current layout. No CSS or text measurement runs in the VM.
((ids, { measure, animation, observe, report }) => {
  const read = (id, kind) => JSON.parse(measure(id, kind))
  const viewport = () => read(0, 'viewport')
  for (const [key, name] of Object.entries({ innerWidth: 'width', innerHeight: 'height', scrollY: 'scrollY' })) {
    Object.defineProperty(globalThis, key, { get: () => viewport()[name] })
  }
  globalThis.scrollX = 0
  globalThis.devicePixelRatio = 1
  globalThis.getComputedStyle = node => {
    const id = ids.get(node)
    if (!id) throw new TypeError('Expected an element')
    const get = key => read(id, 'style')[key] ?? ''
    return new Proxy({ getPropertyValue: get }, {
      get(target, key) {
        if (typeof key !== 'string' || key in target) return target[key]
        return get(key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()))
      },
    })
  }

  function attach(node, id) {
    node.getBoundingClientRect = () => {
      const { x, y, width, height } = read(id, 'rect')
      const rect = { x, y, width, height, top: y, left: x, right: x + width, bottom: y + height }
      return { ...rect, toJSON: () => rect }
    }
    for (const [name, axis] of Object.entries({ offsetWidth: 'width', offsetHeight: 'height', clientWidth: 'width', clientHeight: 'height' })) {
      Object.defineProperty(node, name, { get() {
        const rect = node === document.documentElement && name.startsWith('client') ? viewport() : read(id, 'rect')
        return Math.round(rect[name] ?? rect[axis])
      } })
    }
  }

  const callbacks = new Map()
  let nextId = 1
  globalThis.requestAnimationFrame = fn => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    const id = nextId++
    if (animation(id, 0)) callbacks.set(id, fn)
    return id
  }
  globalThis.cancelAnimationFrame = id => {
    callbacks.delete(Number(id))
    animation(Number(id), 1)
  }
  function* frame(payload) {
    const time = performance.now()
    for (const id of JSON.parse(payload)) {
      const fn = callbacks.get(id)
      if (!fn) continue
      callbacks.delete(id)
      try { fn.call(globalThis, time) } catch (error) { report(String(error)) }
      yield
    }
  }
  const observers = new Set()
  globalThis.ResizeObserver = class ResizeObserver {
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      this.callback = callback
      this.targets = new Map()
    }
    observe(node) {
      if (!ids.has(node)) throw new TypeError('Expected an element')
      if (!this.targets.has(node)) this.targets.set(node, null)
      observers.add(this)
      observe(1)
    }
    unobserve(node) {
      this.targets.delete(node)
      if (!this.targets.size) this.disconnect()
    }
    disconnect() {
      this.targets.clear()
      observers.delete(this)
      observe(Number(observers.size > 0))
    }
  }
  function* notify() {
    for (let pass = 0; pass < 8; pass++) {
      let changed = false
      for (const observer of [...observers]) {
        const entries = []
        for (const [target, previous] of observer.targets) {
          const box = read(ids.get(target), 'rect')
          const width = box.contentWidth ?? box.width, height = box.contentHeight ?? box.height
          if (width === previous?.width && height === previous?.height) continue
          observer.targets.set(target, { width, height })
          const size = { inlineSize: width, blockSize: height }
          entries.push({ target, contentRect: { x: 0, y: 0, width, height, top: 0, left: 0, right: width, bottom: height },
            contentBoxSize: [size], borderBoxSize: [{ inlineSize: box.width, blockSize: box.height }] })
        }
        if (entries.length) {
          changed = true
          try { observer.callback(entries, observer) } catch (error) { report(String(error)) }
          yield
        }
      }
      if (!changed) return
    }
    report('ResizeObserver loop limit exceeded')
  }
  return { attach, frame, notify }
})
