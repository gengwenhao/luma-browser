// Runs in QuickJS. A host event yields after each listener. Script dispatch stays on the caller's stack.
((wrap, { listen, report }) => {
  const targets = new WeakMap()
  const active = new WeakSet()
  const clicking = new WeakSet()

  class Event {
    constructor(type, options = {}) {
      this.type = String(type)
      this.bubbles = !!options.bubbles
      this.cancelable = !!options.cancelable
      this.defaultPrevented = false
      this.target = this.currentTarget = null
      this.eventPhase = 0
      this.isTrusted = false
    }
    preventDefault() { if (this.cancelable && !this.passive) this.defaultPrevented = true }
    stopPropagation() { this.cancelBubble = true }
    stopImmediatePropagation() { this.immediate = this.cancelBubble = true }
    composedPath() { return this.path?.slice() ?? [] }
  }
  class CustomEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.detail = options.detail ?? null }
  }
  Object.assign(globalThis, { Event, CustomEvent })

  function attach(object, id) {
    const handlers = new Map()
    targets.set(object, handlers)
    const capture = opts => typeof opts === 'boolean' ? opts : !!opts?.capture
    function update(type) {
      if (type === 'click' && id > 0) listen(id, Number(handlers.has(type) || typeof object.onclick === 'function'))
    }
    object.addEventListener = (type, fn, options) => {
      if (typeof fn !== 'function' && typeof fn?.handleEvent !== 'function') return
      type = String(type)
      const list = handlers.get(type) ?? []
      const useCapture = capture(options)
      if (list.some(item => item.fn === fn && item.capture === useCapture)) return
      list.push({ fn, capture: useCapture, once: !!options?.once, passive: !!options?.passive })
      handlers.set(type, list)
      update(type)
    }
    object.removeEventListener = (type, fn, options) => {
      const list = handlers.get(String(type))
      if (!list) return
      const index = list.findIndex(item => item.fn === fn && item.capture === capture(options))
      if (index < 0) return
      list[index].removed = true
      list.splice(index, 1)
      if (!list.length) handlers.delete(String(type))
      update(String(type))
    }
    object.dispatchEvent = event => {
      for (const unused of dispatch(object, event)) { /* nested script call */ }
      return !event.defaultPrevented
    }
    if (id > 0) {
      let onclick = null
      Object.defineProperty(object, 'onclick', {
        get: () => onclick,
        set(value) { onclick = typeof value === 'function' ? value : null; update('click') },
      })
      object.click = () => {
        if (clicking.has(object) || object.hasAttribute('disabled')) return
        clicking.add(object)
        try {
          const accepted = object.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }))
          if (accepted && object.tagName === 'A' && object.getAttribute('href')) location.assign(object.getAttribute('href'))
        } finally { clicking.delete(object) }
      }
    }
    return object
  }

  function* dispatch(target, event) {
    if (!(event instanceof Event) || active.has(event)) throw new TypeError('Invalid event')
    const path = [target]
    while (path.at(-1).parentNode && path.length < 132) path.push(path.at(-1).parentNode)
    if (path.at(-1) === document) path.push(globalThis)
    active.add(event)
    event.path = path
    event.target = target
    event.cancelBubble = event.immediate = false
    const type = event.type

    function* invoke(current, capture) {
      event.currentTarget = current
      event.eventPhase = target === current ? 2 : capture ? 1 : 3
      const handlers = targets.get(current)?.get(type)
      if (handlers) for (const entry of handlers.slice()) {
        if (entry.capture !== capture || entry.removed) continue
        if (entry.once) current.removeEventListener(type, entry.fn, capture)
        event.passive = entry.passive
        try {
          if (typeof entry.fn === 'function') entry.fn.call(current, event)
          else entry.fn.handleEvent(event)
        } catch (error) { report(String(error)) }
        yield
        event.passive = false
        if (event.immediate) return
      }
      if (capture) return
      const handler = current['on' + type]
      if (typeof handler === 'function') {
        try { if (handler.call(current, event) === false) event.preventDefault() }
        catch (error) { report(String(error)) }
        yield
      }
    }
    try {
      for (let i = path.length - 1; i >= 0 && !event.cancelBubble; i--) yield* invoke(path[i], true)
      for (const current of path) {
        if (event.cancelBubble || (current !== target && !event.bubbles)) break
        yield* invoke(current, false)
      }
      return event.defaultPrevented
    } finally {
      active.delete(event)
      event.path = event.currentTarget = null
      event.eventPhase = 0
    }
  }

  function start(id, type) {
    if (type === 'DOMContentLoaded') document.readyState = 'interactive'
    if (type === 'load') document.readyState = 'complete'
    const target = id === 0 ? document : id === -1 ? globalThis : wrap(id)
    const bubbles = type === 'click' || type === 'input' || type === 'DOMContentLoaded'
    const event = new Event(type, { bubbles, cancelable: type === 'click' })
    event.isTrusted = true
    return dispatch(target, event)
  }
  return { attach, start }
})
