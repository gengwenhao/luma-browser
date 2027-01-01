// Runs in QuickJS. A host event yields after each listener. Script dispatch stays on the caller's stack.
((wrap, { listen, report }, preActivate, ids, assignedSlots, privateSlot, loading) => {
  const targets = privateSlot()
  const watchChange = privateSlot()
  const eventParent = privateSlot()
  const active = new WeakSet()
  function listeners(object) {
    if (!targets.has(object)) targets.set(object, new Map())
    return targets.get(object)
  }

  const capture = opts => typeof opts === 'boolean' ? opts : !!opts?.capture
  const press = ['pointerdown', 'pointerup', 'mousedown', 'mouseup']
  function update(object, type) {
    if (type === 'abort' && signals.has(object)) retainSignal(object, status(object))
    if (type === 'change') watchChange.get(object)?.(targets.get(object).has(type))
    if (type !== 'click' && type !== 'wheel' && !press.includes(type)) return
    const id = ids.get(object) ?? (object === globalThis ? -1 : undefined)
    if (id === undefined) return
    const handlers = targets.get(object)
    const pointer = press.some(name => handlers.has(name))
    listen(id, Number(pointer || handlers.has('click')), Number(pointer), Number(handlers.has('wheel')))
  }
  function remove(object, type, entry) {
    const handlers = targets.get(object)
    const list = handlers.get(type)
    entry.removed = true
    entry.unlink?.()
    list.splice(list.indexOf(entry), 1)
    if (!list.length) handlers.delete(type)
    update(object, type)
  }
  class EventTarget {
    addEventListener(type, fn, options) {
      const object = this ?? globalThis
      const signal = options?.signal
      if (signal !== undefined && status(signal).reason !== undefined) return
      if (fn === null || fn === undefined) return
      if (typeof fn !== 'object' && typeof fn !== 'function') throw new TypeError('Invalid event listener')
      type = String(type)
      const handlers = listeners(object)
      const list = handlers.get(type) ?? []
      const useCapture = capture(options)
      if (list.some(item => !item.attribute && item.fn === fn && item.capture === useCapture)) return
      const entry = { fn, capture: useCapture, once: !!options?.once, passive: !!options?.passive }
      list.push(entry)
      handlers.set(type, list)
      if (signal) entry.unlink = abortStep(signal, () => remove(object, type, entry))
      update(object, type)
    }
    removeEventListener(type, fn, options) {
      const object = this ?? globalThis
      const handlers = targets.get(object)
      const list = handlers?.get(String(type))
      if (!list) return
      const index = list.findIndex(item => !item.attribute && item.fn === fn && item.capture === capture(options))
      if (index < 0) return
      remove(object, String(type), list[index])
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
  for (const target of [WheelEvent, WheelEvent.prototype]) {
    Object.assign(target, { DOM_DELTA_PIXEL: 0, DOM_DELTA_LINE: 1, DOM_DELTA_PAGE: 2 })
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
  class ErrorEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      this.message = String(init.message ?? '')
      this.filename = String(init.filename ?? '')
      this.lineno = init.lineno >>> 0
      this.colno = init.colno >>> 0
      this.error = init.error ?? null
    }
  }
  class PromiseRejectionEvent extends Event {
    #promise
    #reason
    constructor(type, init) {
      super(type, init ?? {})
      const promise = init?.promise
      if (promise == null || Object(promise) !== promise) throw new TypeError('Expected a promise object')
      this.#promise = promise
      this.#reason = init.reason
    }
    get promise() { return this.#promise }
    get reason() { return this.#reason }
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
  // Abort algorithms are internal. Dispatching an event called "abort"
  // cannot run them, and stopImmediatePropagation cannot prevent them.
  const signals = privateSlot()
  function status(signal) {
    if (!signal || !signals.has(signal)) throw new TypeError('Expected an AbortSignal')
    return signals.get(signal)
  }
  // DOM §3.2.1. A dependent signal with live abort work must survive
  // until the source aborts, even if the page drops its own reference.
  function retainSignal(signal, state) {
    if (state.ref) state.ref.active = state.steps.size || targets.get(signal)?.has('abort') ? signal : null
  }
  function abortStep(signal, callback) {
    const state = status(signal)
    if (state.reason !== undefined) return
    state.steps.add(callback)
    retainSignal(signal, state)
    return () => {
      state.steps.delete(callback)
      retainSignal(signal, state)
    }
  }
  function abort(signal, reason = new DOMException('The operation was aborted', 'AbortError')) {
    const source = status(signal)
    if (source.reason !== undefined) return
    const pending = [signal]
    for (const ref of source.followers) {
      const follower = ref.deref()
      if (follower && status(follower).reason === undefined) pending.push(follower)
    }
    // Mark every dependent first. A listener may abort another source or
    // compose a new signal before the remaining events have fired.
    for (const item of pending) status(item).reason = reason
    for (const item of pending) {
      const state = status(item)
      for (const parent of state.sources) parent.followers.delete(state.ref)
      state.sources.clear()
      state.followers.clear()
      for (const step of state.steps) step()
      state.steps.clear()
      const event = new Event('abort')
      event.isTrusted = true
      EventTarget.prototype.dispatchEvent.call(item, event)
    }
  }
  class AbortSignal extends EventTarget {
    constructor(key) {
      super()
      if (key !== signals) throw new TypeError('Illegal constructor')
      signals.set(this, { steps: new Set(), sources: new Set(), followers: new Set() })
    }
    get aborted() { return status(this).reason !== undefined }
    get reason() { return status(this).reason }
    throwIfAborted() { if (status(this).reason !== undefined) throw status(this).reason }
    static abort(reason) {
      const signal = new AbortSignal(signals)
      status(signal).reason = reason === undefined ? new DOMException('The operation was aborted', 'AbortError') : reason
      return signal
    }
    static timeout(ms) {
      const delay = Math.trunc(+ms)
      if (!Number.isFinite(delay) || delay < 0 || delay >= 2 ** 64) throw new TypeError('Invalid timeout')
      const signal = new AbortSignal(signals)
      setTimeout(() => abort(signal, new DOMException('Timed out', 'TimeoutError')), delay)
      return signal
    }
    static any(input) {
      const items = [...input].map(status)
      const signal = new AbortSignal(signals)
      const state = status(signal)
      for (const item of items) {
        if (item.reason !== undefined) return AbortSignal.abort(item.reason)
        if (item.ref) for (const parent of item.sources) state.sources.add(parent)
        else state.sources.add(item)
      }
      state.ref = new WeakRef(signal)
      for (const parent of state.sources) {
        const refs = parent.followers
        if (refs.size && refs.size % 64 === 0) for (const ref of refs) if (!ref.deref()) refs.delete(ref)
        refs.add(state.ref)
      }
      return signal
    }
  }
  class AbortController {
    #signal = new AbortSignal(signals)
    get signal() { return this.#signal }
    abort(reason) { abort(this.#signal, reason) }
  }
  eventProperty(AbortSignal.prototype, 'abort')

  Object.assign(globalThis, { EventTarget, AbortSignal, AbortController, Event, CustomEvent, UIEvent, MouseEvent, PointerEvent, KeyboardEvent, InputEvent,
    FocusEvent, ProgressEvent, ErrorEvent, PromiseRejectionEvent, SubmitEvent, AnimationEvent, WheelEvent, PopStateEvent, HashChangeEvent })

  // An on* property occupies a listener slot at its first assignment. Replacing
  // its callback keeps the slot, clearing it and assigning again moves it last.
  // HTML §8.1.8. The attribute and IDL property share one listener slot.
  // Keep its insertion order even when the handler is replaced.
  const compile = Function
  let reporting = false
  function reportError(error) {
    if (!arguments.length) throw new TypeError('Missing error')
    let message
    try { message = String(error) } catch { message = 'Uncaught exception' }
    if (reporting) return report(message)
    reporting = true
    try {
      const event = new ErrorEvent('error', { error, message, cancelable: true, filename: globalThis.location?.href })
      event.isTrusted = true
      if (EventTarget.prototype.dispatchEvent.call(globalThis, event)) report(message)
    } finally { reporting = false }
  }
  globalThis.reportError = reportError
  function eventHandler(entry, target, type) {
    if (!entry || entry.source == null) return entry?.fn ?? null
    if (target !== globalThis && !target.ownerDocument?.defaultView) return null
    const source = entry.source
    entry.source = null
    const args = target === globalThis && type === 'error' ? 'event, source, lineno, colno, error' : 'event'
    try {
      // Validate the function body on its own before adding HTML's scope
      // chain. These functions are created and invoked inside QuickJS only.
      compile(args, source)
      const body = 'return function on' + type.toLowerCase() + '(' + args + ') {\n' + source + '\n}'
      if (target === globalThis) return entry.fn = compile(body)()
      const form = target instanceof HTMLImageElement || target.localName.includes('-') && target.constructor?.formAssociated
        ? target.closest('form') : target.form
      const scope = 'with(this[0]) ' + (form ? 'with(this[1]) ' : '') + 'with(this[2]) '
      return entry.fn = compile(scope + body).call([target.ownerDocument, form, target])
    } catch (error) {
      reportError(error)
      return null
    }
  }
  function setHandler(object, type, fn, source) {
    const handlers = listeners(object)
    const list = handlers.get(type) ?? []
    const previous = list.find(item => item.attribute)
    if (typeof fn === 'function' || source != null) {
      if (previous) Object.assign(previous, { fn, source })
      else list.push({ fn, source, attribute: true, capture: false })
    } else if (previous) {
      previous.removed = true
      list.splice(list.indexOf(previous), 1)
    }
    if (list.length) handlers.set(type, list)
    else handlers.delete(type)
    update(object, type)
  }
  function eventProperty(proto, type, reflect = false) {
    Object.defineProperty(proto, 'on' + type.toLowerCase(), {
      configurable: true, enumerable: true,
      get() {
        const target = reflect ? this.ownerDocument.defaultView : this
        return eventHandler(targets.get(target)?.get(type)?.find(item => item.attribute), target, type)
      },
      set(fn) {
        const target = reflect ? this.ownerDocument.defaultView : this
        if (target) setHandler(target, type, fn)
      },
    })
  }

  function* dispatch(target, event, legacyLoad = false, onError) {
    if (!(event instanceof Event) || active.has(event)) throw new TypeError('Invalid event')
    const path = [target]
    const adjusted = new Map()
    const throughSlots = new Set()
    let current = target, visible = target
    while (current && path.length < 132) {
      adjusted.set(current, visible)
      if (current === document) current = globalThis
      else if (assignedSlots.has(current)) {
        current = assignedSlots.get(current)
        throughSlots.add(current.getRootNode())
      } else if (throughSlots.has(current)) current = current.host
      else if (current instanceof ShadowRoot && event.composed) current = visible = current.host
      else current = eventParent.get(current)?.() ?? current.parentNode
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
      event.target = legacyLoad ? document : adjusted.get(current)
      event.currentTarget = current
      event.eventPhase = target === current ? 2 : capture ? 1 : 3
      const handlers = targets.get(current)?.get(type)
      if (handlers) for (const entry of handlers.slice()) {
        if (entry.capture !== capture || entry.removed) continue
        const fn = entry.attribute ? eventHandler(entry, current, type) : entry.fn
        if (!fn) continue
        if (entry.once) remove(current, type, entry)
        event.passive = entry.passive
        try {
          if (entry.attribute && type === 'error' && current === globalThis && event instanceof ErrorEvent) {
            if (fn.call(current, event.message, event.filename, event.lineno, event.colno, event.error) === true) event.preventDefault()
          } else if (entry.attribute) { if (fn.call(current, event) === false) event.preventDefault() }
          else if (typeof fn === 'function') fn.call(current, event)
          else fn.handleEvent(event)
        } catch (error) { onError?.(); reportError(error) }
        yield
        event.passive = false
        if (event.immediate) return
      }
      if (capture || targets.get(current)?.get(type)?.some(item => item.attribute)) return
      // Reflected body handlers are invoked at Window, never a second time at body.
      if (current instanceof HTMLBodyElement || current instanceof HTMLFrameSetElement) return
      const handler = current['on' + type]
      if (typeof handler === 'function') {
        try { if (handler.call(current, event) === false) event.preventDefault() }
        catch (error) { reportError(error) }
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
      event.target = legacyLoad ? document : visible
      event.path = event.currentTarget = null
      event.eventPhase = 0
    }
  }

  function start(id, type, payload) {
    if (type === 'readystatechange') document.readyState = document.readyState === 'loading' ? 'interactive' : 'complete'
    if (type === 'DOMContentLoaded') document.readyState = 'interactive'
    if (type === 'load' && id === -1) document.readyState = 'complete'
    const keyboard = type === 'keydown' || type === 'keyup'
    const target = id === 0 ? (keyboard ? document.activeElement ?? document : document) : id === -1 ? globalThis : wrap(id)
    if (type === 'load' || type === 'error') loading.delete(id)
    const mouse = type === 'click' || type === 'wheel' || press.includes(type)
    const input = type === 'input' || type === 'beforeinput'
    const cancelable = keyboard || type === 'beforeinput' || mouse || type === 'submit'
    const bubbles = cancelable || type === 'input' || type === 'change' || type === 'DOMContentLoaded' ||
      id === 0 && (type === 'scroll' || type === 'scrollend')
    const EventClass = keyboard ? KeyboardEvent : type === 'submit' ? SubmitEvent
      : type === 'popstate' ? PopStateEvent : type === 'hashchange' ? HashChangeEvent
      : type === 'wheel' ? WheelEvent : mouse ? type.startsWith('mouse') ? MouseEvent : PointerEvent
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
    return dispatch(target, event, type === 'load' && id === -1)
  }
  return { start, dispatch, abortStep, eventProperty, eventParent, watchChange, setHandler, reportError }
})
