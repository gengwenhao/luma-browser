// Runs in QuickJS. A host event yields after each listener. Script dispatch stays on the caller's stack.
((wrap, { listen, report }, preActivate, ids) => {
  const targets = new WeakMap()
  const active = new WeakSet()
  function listeners(object) {
    if (!targets.has(object)) targets.set(object, new Map())
    return targets.get(object)
  }

  const capture = opts => typeof opts === 'boolean' ? opts : !!opts?.capture
  const press = ['pointerdown', 'pointerup', 'mousedown', 'mouseup']
  function update(object, type) {
    if (type !== 'click' && !press.includes(type)) return
    const id = ids.get(object) ?? (object === globalThis ? -1 : undefined)
    if (id === undefined) return
    const handlers = targets.get(object)
    const pointer = press.some(name => handlers.has(name))
    listen(id, Number(pointer || handlers.has('click')), Number(pointer))
  }
  class EventTarget {
    addEventListener(type, fn, options) {
      const object = this ?? globalThis
      if (options?.signal?.aborted) return
      if (typeof fn !== 'function' && typeof fn?.handleEvent !== 'function') return
      type = String(type)
      const handlers = listeners(object)
      const list = handlers.get(type) ?? []
      const useCapture = capture(options)
      if (list.some(item => !item.attribute && item.fn === fn && item.capture === useCapture)) return
      list.push({ fn, capture: useCapture, once: !!options?.once, passive: !!options?.passive })
      handlers.set(type, list)
      options?.signal?.addEventListener('abort', () => object.removeEventListener(type, fn, useCapture), { once: true })
      update(object, type)
    }
    removeEventListener(type, fn, options) {
      const object = this ?? globalThis
      const handlers = targets.get(object)
      const list = handlers?.get(String(type))
      if (!list) return
      const index = list.findIndex(item => !item.attribute && item.fn === fn && item.capture === capture(options))
      if (index < 0) return
      list[index].removed = true
      list.splice(index, 1)
      if (!list.length) handlers.delete(String(type))
      update(object, String(type))
    }
    dispatchEvent(event) {
      for (const unused of dispatch(this ?? globalThis, event)) { /* nested script call */ }
      return !event.defaultPrevented
    }
  }
  class Event {
    constructor(type, options = {}) {
      this.type = String(type)
      this.bubbles = !!options.bubbles
      this.cancelable = !!options.cancelable
      this.composed = !!options.composed
      this.timeStamp = globalThis.performance?.now() ?? 0
      this.defaultPrevented = false
      this.target = this.currentTarget = null
      this.eventPhase = 0
      this.isTrusted = false
    }
    initEvent(type, bubbles = false, cancelable = false) {
      if (!active.has(this)) Object.assign(this, { type: String(type), bubbles, cancelable, defaultPrevented: false })
    }
    preventDefault() { if (this.cancelable && !this.passive) this.defaultPrevented = true }
    stopPropagation() { this.cancelBubble = true }
    stopImmediatePropagation() { this.immediate = this.cancelBubble = true }
    composedPath() { return this.path?.slice() ?? [] }
  }
  class CustomEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.detail = options.detail ?? null }
    initCustomEvent(type, bubbles, cancelable, detail) {
      if (active.has(this)) return
      this.initEvent(type, bubbles, cancelable)
      this.detail = detail
    }
  }
  class UIEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.view = options.view ?? null; this.detail = options.detail ?? 0 }
  }
  class MouseEvent extends UIEvent {
    constructor(type, options = {}) {
      super(type, options)
      for (const key of ['button', 'buttons', 'clientX', 'clientY', 'screenX', 'screenY']) this[key] = options[key] ?? 0
      for (const key of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey']) this[key] = !!options[key]
      this.relatedTarget = options.relatedTarget ?? null
      this.x = this.pageX = this.clientX
      this.y = this.clientY
      this.pageY = this.y + (globalThis.scrollY ?? 0)
    }
  }
  class PointerEvent extends MouseEvent {
    constructor(type, options = {}) {
      super(type, options)
      this.pointerId = options.pointerId ?? 0
      this.pointerType = options.pointerType ?? ''
      this.isPrimary = !!options.isPrimary
      this.width = options.width ?? 1
      this.height = options.height ?? 1
      this.pressure = options.pressure ?? (this.buttons ? 0.5 : 0)
    }
  }
  class AnimationEvent extends Event {
    constructor(type, options = {}) {
      super(type, options)
      this.animationName = options.animationName ?? ''
      this.elapsedTime = options.elapsedTime ?? 0
      this.pseudoElement = options.pseudoElement ?? ''
    }
  }
  class WheelEvent extends MouseEvent {
    constructor(type, options = {}) {
      super(type, options)
      for (const key of ['deltaX', 'deltaY', 'deltaZ', 'deltaMode']) this[key] = Number(options[key] ?? 0)
    }
  }
  class PopStateEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.state = options.state ?? null }
  }
  class HashChangeEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.oldURL = options.oldURL ?? ''; this.newURL = options.newURL ?? '' }
  }
  class SubmitEvent extends Event {
    constructor(type, options = {}) { super(type, options); this.submitter = options.submitter ?? null }
  }
  class KeyboardEvent extends UIEvent {
    constructor(type, options = {}) {
      super(type, options)
      this.key = options.key ?? ''
      this.code = options.code ?? ''
      this.keyCode = this.which = options.keyCode ?? 0
      this.isComposing = !!options.isComposing
      for (const key of ['ctrlKey', 'shiftKey', 'altKey', 'metaKey', 'repeat']) this[key] = !!options[key]
    }
  }
  class InputEvent extends UIEvent {
    constructor(type, options = {}) {
      super(type, options)
      this.data = options.data ?? null
      this.inputType = options.inputType ?? ''
      this.isComposing = !!options.isComposing
    }
  }
  class ProgressEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      this.lengthComputable = !!init.lengthComputable
      this.loaded = Number(init.loaded ?? 0)
      this.total = Number(init.total ?? 0)
    }
  }
  class FocusEvent extends UIEvent {
    constructor(type, options = {}) { super(type, options); this.relatedTarget = options.relatedTarget ?? null }
  }
  Object.assign(globalThis, { EventTarget, Event, CustomEvent, UIEvent, MouseEvent, PointerEvent, KeyboardEvent, InputEvent,
    FocusEvent, ProgressEvent, SubmitEvent, AnimationEvent, WheelEvent, PopStateEvent, HashChangeEvent })

  // An on* property occupies a listener slot at its first assignment. Replacing
  // its callback keeps the slot, clearing it and assigning again moves it last.
  function eventProperty(proto, type) {
    Object.defineProperty(proto, 'on' + type, {
      configurable: true, enumerable: true,
      get() { return targets.get(this)?.get(type)?.find(item => item.attribute)?.fn ?? null },
      set(fn) {
        const handlers = listeners(this)
        const list = handlers.get(type) ?? []
        const previous = list.find(item => item.attribute)
        if (typeof fn === 'function') {
          if (previous) previous.fn = fn
          else list.push({ fn, attribute: true, capture: false })
        } else if (previous) {
          previous.removed = true
          list.splice(list.indexOf(previous), 1)
        }
        if (list.length) handlers.set(type, list)
        else handlers.delete(type)
        update(this, type)
      },
    })
  }

  function* dispatch(target, event) {
    if (!(event instanceof Event) || active.has(event)) throw new TypeError('Invalid event')
    const path = [target]
    const adjusted = new Map()
    let current = target, visible = target
    while (current && path.length < 132) {
      adjusted.set(current, visible)
      if (current === document) current = globalThis
      else if (current instanceof ShadowRoot && event.composed) current = visible = current.host
      else current = current.parentNode
      if (current) path.push(current)
    }
    active.add(event)
    event.path = path
    event.target = target
    event.cancelBubble = event.immediate = false
    const type = event.type
    const click = type === 'click' && event instanceof MouseEvent
    const rollback = click && preActivate(target)

    function* invoke(current, capture) {
      event.target = adjusted.get(current)
      event.currentTarget = current
      event.eventPhase = target === current ? 2 : capture ? 1 : 3
      const handlers = targets.get(current)?.get(type)
      if (handlers) for (const entry of handlers.slice()) {
        if (entry.capture !== capture || entry.removed) continue
        if (entry.once) current.removeEventListener(type, entry.fn, capture)
        event.passive = entry.passive
        try {
          if (entry.attribute) { if (entry.fn.call(current, event) === false) event.preventDefault() }
          else if (typeof entry.fn === 'function') entry.fn.call(current, event)
          else entry.fn.handleEvent(event)
        } catch (error) { report(String(error)) }
        yield
        event.passive = false
        if (event.immediate) return
      }
      if (capture || targets.get(current)?.get(type)?.some(item => item.attribute)) return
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
      if (rollback) {
        if (event.defaultPrevented) rollback()
        else if (target.isConnected) {
          yield* dispatch(target, new Event('input', { bubbles: true, composed: true }))
          yield* dispatch(target, new Event('change', { bubbles: true }))
        }
      } else if (click && !event.defaultPrevented && target instanceof Element &&
        !target.closest('a,button,input,textarea,select')) {
        const control = target.closest('label')?.control
        if (control && !control.disabled) { control.focus(); control.click() }
      }
      return event.defaultPrevented
    } finally {
      active.delete(event)
      event.target = visible
      event.path = event.currentTarget = null
      event.eventPhase = 0
    }
  }

  function start(id, type, payload) {
    if (type === 'DOMContentLoaded') document.readyState = 'interactive'
    if (type === 'load' && id === -1) document.readyState = 'complete'
    const keyboard = type === 'keydown' || type === 'keyup'
    const target = id === 0 ? (keyboard ? document.activeElement ?? document : document) : id === -1 ? globalThis : wrap(id)
    const mouse = type === 'click' || press.includes(type)
    const input = type === 'input' || type === 'beforeinput'
    const cancelable = keyboard || type === 'beforeinput' || mouse || type === 'submit'
    const bubbles = cancelable || type === 'input' || type === 'change' || type === 'DOMContentLoaded' || type === 'scroll'
    const EventClass = keyboard ? KeyboardEvent : type === 'submit' ? SubmitEvent
      : type === 'popstate' ? PopStateEvent : type === 'hashchange' ? HashChangeEvent
      : mouse ? type.startsWith('mouse') ? MouseEvent : PointerEvent
      : input ? InputEvent : Event
    const options = payload ? JSON.parse(payload) : {}
    if (type === 'popstate') options.state = history.state
    if (type === 'submit') options.submitter = wrap(options.submitter)
    if (keyboard) {
      const key = options.key
      options.code = /^[a-z]$/i.test(key) ? 'Key' + key.toUpperCase() : /^\d$/.test(key) ? 'Digit' + key : key === ' ' ? 'Space' : key
      const codes = { Backspace: 8, Tab: 9, Enter: 13, Escape: 27, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Delete: 46 }
      options.keyCode = key.length === 1 ? key.toUpperCase().charCodeAt(0) : codes[key] ?? 0
    }
    if (type === 'click' && !options.skipFocus && target instanceof Element) {
      const focus = target.closest('input,textarea,select,button,a')
      if (focus) focus.focus()
      else if (!target.closest('label') && document.activeElement !== document.body) document.activeElement.blur()
    }
    const event = new EventClass(type, { bubbles, cancelable, composed: keyboard || input || mouse, view: globalThis, ...options })
    event.isTrusted = true
    return dispatch(target, event)
  }
  return { start, eventProperty }
})
