// All coordinates come from the current layout. No CSS or text measurement runs in the VM.
((ids, { measure, animation, observe, queueIntersections, scroll, scrollElement, report }, wrap, { eventProperty, watchChange, privateSlot }) => {
  const read = (id, kind) => JSON.parse(measure(id, kind))
  const viewport = () => read(0, 'viewport')
  for (const [key, name] of Object.entries({ innerWidth: 'width', innerHeight: 'height', scrollX: 'scrollX', scrollY: 'scrollY' })) {
    Object.defineProperty(globalThis, key, { get: () => viewport()[name] })
  }
  globalThis.CSS = {
    supports(property, value) { return read(0, 'supports:' + (value === undefined ? property : property + ':' + value)) },
    escape(value) {
      const text = String(value)
      return text.replace(/./gs, (c, i) => {
        const code = c.charCodeAt(0)
        if (code === 0) return '\ufffd'
        if (code < 32 || code === 127 || (/\d/.test(c) && (i === 0 || (i === 1 && text[0] === '-')))) {
          return '\\' + code.toString(16) + ' '
        }
        return code >= 128 || (/[\w-]/.test(c) && text !== '-') ? c : '\\' + c
      })
    },
  }
  // A one-off matchMedia(...).matches read does not subscribe the document.
  const queries = new Map()
  class MediaQueryList extends EventTarget {
    constructor(media) {
      super()
      this.media = media
      watchChange.set(this, listening => {
        if (!listening) queries.delete(this)
        else if (!queries.has(this)) queries.set(this, this.matches)
      })
    }
    get matches() { return read(0, 'media:' + this.media) }
    addListener(fn) { this.addEventListener('change', fn) }
    removeListener(fn) { this.removeEventListener('change', fn) }
  }
  class MediaQueryListEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      this.media = String(init.media ?? '')
      this.matches = !!init.matches
    }
  }
  eventProperty(MediaQueryList.prototype, 'change')
  Object.assign(globalThis, { MediaQueryList, MediaQueryListEvent })
  globalThis.matchMedia = query => new MediaQueryList(String(query).trim() || 'all')
  function mediaChanged() {
    for (const list of [...queries.keys()]) {
      if (!queries.has(list)) continue
      const matches = list.matches
      if (matches === queries.get(list)) continue
      queries.set(list, matches)
      list.dispatchEvent(new MediaQueryListEvent('change', { matches, media: list.media }))
    }
  }
  function coordinate(value) {
    const n = Number(value)
    return Number.isFinite(n) ? n : 0
  }
  function scrollBehavior(options) {
    const { behavior = 'auto' } = options
    const value = String(behavior)
    if (!['auto', 'instant', 'smooth'].includes(value)) throw new TypeError('Invalid scroll behavior')
    return value
  }
  function scrollWindow(relative, x, y) {
    const options = x && typeof x === 'object' ? x : { left: x, top: y }
    const behavior = scrollBehavior(options)
    const { left, top } = options
    const view = viewport()
    const dest = (value, start) => value === undefined ? start : coordinate(value) + (relative ? start : 0)
    scroll(dest(top, view.scrollY), dest(left, view.scrollX), Number(relative), behavior)
  }
  globalThis.scroll = globalThis.scrollTo = scrollWindow.bind(null, false)
  globalThis.scrollBy = scrollWindow.bind(null, true)
  Object.defineProperty(globalThis, 'pageXOffset', { get: () => scrollX })
  Object.defineProperty(globalThis, 'pageYOffset', { get: () => scrollY })
  // Desktop zoom already changes the layout viewport, with no extra pinch offset.
  class VisualViewport extends EventTarget {
    get width() { return innerWidth }
    get height() { return innerHeight }
    get scale() { return 1 }
    get offsetLeft() { return 0 }
    get offsetTop() { return 0 }
    get pageLeft() { return scrollX }
    get pageTop() { return scrollY }
  }
  globalThis.VisualViewport = VisualViewport
  Object.defineProperty(globalThis, 'visualViewport', { value: new VisualViewport() })
  globalThis.screen = {
    get width() { return innerWidth }, get height() { return innerHeight },
    get availWidth() { return innerWidth }, get availHeight() { return innerHeight },
    colorDepth: 24, pixelDepth: 24,
  }
  globalThis.devicePixelRatio = 1

  class DOMRectList {
    constructor() { throw new TypeError('Illegal constructor') }
    item(index) {
      if (!arguments.length) throw new TypeError('Missing index')
      return this[index >>> 0] ?? null
    }
    [Symbol.iterator]() { return Array.prototype.values.call(this) }
  }
  function rectangles(entries) {
    const list = Object.create(DOMRectList.prototype)
    Object.defineProperty(list, 'length', { value: entries.length })
    entries.forEach((entry, i) => Object.defineProperty(list, i, { value: DOMRect.fromRect(entry), enumerable: true }))
    return list
  }
  globalThis.DOMRectList = DOMRectList

  function install(proto) {
    function rectOf(node) { return read(ids.get(node), 'rect') }
    function offset(node) { return read(ids.get(node), 'offset') }
    function move(node, x, y, relative) {
      if (node === document.scrollingElement) return scrollWindow(relative, x, y)
      const options = x && typeof x === 'object' ? x : { left: x, top: y }
      const behavior = scrollBehavior(options)
      const { left, top } = options
      scrollElement(ids.get(node), left === undefined ? NaN : coordinate(left),
        top === undefined ? NaN : coordinate(top), Number(relative), behavior)
    }
    Object.defineProperties(HTMLElement.prototype, {
      offsetParent: { get() { return wrap(offset(this)[0]) } },
      offsetTop: { get() { return offset(this)[2] } },
      offsetLeft: { get() { return offset(this)[1] } },
    })
    Object.defineProperties(proto, {
      clientLeft: { get() { return Math.round(rectOf(this).clientLeft) } },
      clientTop: { get() { return Math.round(rectOf(this).clientTop) } },
      scrollTop: { get() { return this === document.scrollingElement ? scrollY : rectOf(this).scrollTop },
        set(value) { move(this, undefined, coordinate(value), false) } },
      scrollLeft: { get() { return rectOf(this).scrollLeft }, set(value) { move(this, coordinate(value), undefined, false) } },
    })
    proto.scroll = proto.scrollTo = function (x, y) { move(this, x, y, false) }
    proto.scrollBy = function (x, y) { move(this, x, y, true) }
    proto.getBoundingClientRect = function () {
      const { x, y, width, height } = rectOf(this)
      return new DOMRect(x, y, width, height)
    }
    proto.getClientRects = function () {
      return rectangles(read(ids.get(this), 'rects'))
    }
    proto.scrollIntoView = function (options) {
      const behavior = scrollBehavior(options ?? {})
      const block = options === false ? 'end' : options?.block ?? 'start'
      const inline = options?.inline ?? 'nearest'
      const id = ids.get(this)
      const [mt, mr, mb, ml] = read(id, 'scroll-margin')
      const delta = (mode, start, end) => {
        if (mode === 'center') return (start + end) / 2
        if (mode === 'end') return end
        if (mode !== 'nearest') return start
        if (start * end <= 0) return 0
        return Math.abs(start) < Math.abs(end) ? start : end
      }
      for (let node = this.parentElement; node; node = node.parentElement) {
        const root = node === document.scrollingElement
        const port = root ? viewport() : rectOf(node)
        if (!root && !port.rangeX && !port.rangeY) continue
        const rect = read(id, 'into:' + (root ? 0 : ids.get(node)))
        if (!rect.box) continue
        if (root && rect.fixed) return
        const [pt, pr, pb, pl] = read(ids.get(node), 'scroll-padding')
        const x = root ? 0 : port.x + port.clientLeft
        const y = root ? 0 : port.y + port.clientTop
        const left = (root ? port.scrollX : port.scrollLeft) +
          delta(inline, rect.left - ml - x - pl, rect.right + mr - x - (root ? port.width : port.clientWidth) + pr)
        const top = (root ? port.scrollY : port.scrollTop) +
          delta(block, rect.top - mt - y - pt, rect.bottom + mb - y - (root ? port.height : port.clientHeight) + pb)
        move(node, { left, top, behavior }, undefined, false)
        if (options?.container === 'nearest' || root) break
      }
    }
    for (const prefix of ['offset', 'client', 'scroll']) for (const axis of ['Width', 'Height']) {
      const key = prefix + axis
      Object.defineProperty(prefix === 'offset' ? HTMLElement.prototype : proto, key, { get() {
        const rect = this === document.documentElement && prefix === 'client' ? viewport() : rectOf(this)
        return Math.round(rect[key] ?? rect[axis.toLowerCase()])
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
    const handle = Number(id) >>> 0
    if (callbacks.delete(handle)) animation(handle, 1)
  }
  function* frame(payload, animate) {
    if (deferredResize) {
      deferredResize = false
      observe(Number(observers.size > 0))
    }
    const time = performance.now()
    yield* animate(time)
    for (const id of JSON.parse(payload)) {
      const fn = callbacks.get(id)
      if (!fn) continue
      callbacks.delete(id)
      try { fn.call(globalThis, time) } catch (error) { report(String(error)) }
      yield
    }
  }
  const observers = new Set()
  let deferredResize = false
  const pendingIntersections = new Set()
  // Live elements keep their observers alive. Neither the observer's list nor
  // the per-document delivery queue should pin discarded element subtrees.
  const subscriptions = privateSlot()
  function* liveObservers() {
    for (const ref of [...observers]) {
      const observer = ref.deref()
      if (observer) yield observer
      else observers.delete(ref)
    }
    if (!observers.size) observe(0)
  }
  class BoxObserver {
    #handle = new WeakRef(this)
    #nodes = new Map()
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      this.callback = callback
    }
    observe(node, initial = {}) {
      if (!ids.has(node) || !(node instanceof Element)) throw new TypeError('Expected an element')
      if (!subscriptions.has(node)) subscriptions.set(node, new Map())
      const entries = subscriptions.get(node)
      if (entries.has(this) && entries.get(this).box === initial.box) return
      entries.set(this, initial)
      this.#nodes.set(ids.get(node), new WeakRef(node))
      observers.add(this.#handle)
      observe(1)
    }
    *observations() {
      for (const [id, ref] of this.#nodes) {
        const target = ref.deref()
        if (target) yield [target, subscriptions.get(target).get(this)]
        else this.#nodes.delete(id)
      }
      if (!this.#nodes.size) this.disconnect()
    }
    unobserve(node) {
      subscriptions.get(node)?.delete(this)
      this.#nodes.delete(ids.get(node))
      if (!this.#nodes.size) this.disconnect()
    }
    disconnect() {
      for (const ref of this.#nodes.values()) subscriptions.get(ref.deref())?.delete(this)
      this.#nodes.clear()
      observers.delete(this.#handle)
      observe(Number(observers.size > 0))
    }
  }
  class ResizeObserver extends BoxObserver {
    observe(target, options = {}) {
      const box = options?.box ?? 'content-box'
      if (!['content-box', 'border-box', 'device-pixel-content-box'].includes(box)) throw new TypeError('Invalid box')
      super.observe(target, { box })
    }
  }
  class ResizeObserverSize {
    constructor(inlineSize, blockSize) { Object.assign(this, { inlineSize, blockSize }); Object.freeze(this) }
  }
  class ResizeObserverEntry {
    constructor(target, rect) {
      const w = rect.contentWidth ?? rect.width, h = rect.contentHeight ?? rect.height
      this.target = target
      this.contentRect = new DOMRectReadOnly(rect.paddingLeft, rect.paddingTop, w, h)
      const sizes = (w, h) => Object.freeze([rect.vertical ? new ResizeObserverSize(h, w) : new ResizeObserverSize(w, h)])
      this.contentBoxSize = sizes(w, h)
      this.borderBoxSize = sizes(rect.width, rect.height)
      this.devicePixelContentBoxSize = sizes(Math.round(w), Math.round(h))
    }
  }
  class IntersectionObserverEntry {
    constructor(target, rootBounds, bounds, intersection, intersects, threshold) {
      this.time = performance.now()
      this.target = target
      this.rootBounds = rootBounds
      this.boundingClientRect = bounds
      this.intersectionRect = intersection
      const area = bounds.width * bounds.height
      this.#ratio = area ? intersection.width * intersection.height / area : Number(intersects)
      // Match interoperable threshold behavior (W3C IntersectionObserver #432).
      this.#visible = intersects && this.#ratio >= threshold
    }
    #visible
    #ratio
    get isIntersecting() { return this.#visible }
    get intersectionRatio() { return this.#ratio }
  }
  function observerMargin(input = '0px') {
    const values = (String(input).trim() || '0px').split(/\s+/)
    try {
      if (values.length > 4) throw new RangeError()
      const [t, r = t, b = t, l = r] = values.map(value => {
        const unit = CSSNumericValue.parse(value)
        return unit.unit === 'percent' ? unit.value + '%' : Math.floor(unit.to('px').value) + 'px'
      })
      return [t, r, b, l].join(' ')
    } catch { throw new DOMException('Expected absolute lengths or percentages', 'SyntaxError') }
  }
  function expand(box, margins) {
    const [t, r, b, l] = margins.split(' ').map((value, index) =>
      value.endsWith('%') ? Math.trunc((index % 2 ? box.width : box.height) * parseFloat(value) / 100) : parseFloat(value))
    return new DOMRect(box.x - l, box.y - t, box.width + l + r, box.height + t + b)
  }
  class IntersectionObserver extends BoxObserver {
    #records = []
    #root
    #rootMargin
    #scrollMargin
    #thresholds
    constructor(callback, options = {}) {
      super(callback)
      this.#root = options?.root ?? null
      if (this.root != null && !(this.root instanceof Element || this.root instanceof Document)) throw new TypeError('Invalid root')
      this.#rootMargin = observerMargin(options?.rootMargin)
      this.#scrollMargin = observerMargin(options?.scrollMargin)
      const threshold = options?.threshold ?? 0
      const list = typeof threshold === 'object' ? [...threshold] : [threshold]
      if (!list.length) list.push(0)
      const thresholds = list.map(Number).sort((a, b) => a - b)
      if (thresholds.some(t => !Number.isFinite(t))) throw new TypeError('Invalid threshold')
      if (thresholds.some(t => t < 0 || t > 1)) throw new RangeError('Invalid threshold')
      this.#thresholds = Object.freeze(thresholds)
    }
    get root() { return this.#root }
    get rootMargin() { return this.#rootMargin }
    get scrollMargin() { return this.#scrollMargin }
    get thresholds() { return this.#thresholds }
    observe(target) { super.observe(target) }
    takeRecords() { pendingIntersections.delete(this); return this.#records.splice(0) }
    check(view, boundsOf) {
      const rootId = ids.get(this.root) ?? 0
      const box = rootId ? read(rootId, 'rect') : view
      if (box.clips) {
        box.x += box.clientLeft
        box.y += box.clientTop
        box.width = box.clientWidth
        box.height = box.clientHeight
      }
      const margin = this.scrollMargin === '0px 0px 0px 0px' ? '' : this.scrollMargin
      const root = expand(margin && (!rootId || box.clips) ? expand(box, margin) : box, this.rootMargin)
      for (const [target, previous] of this.observations()) {
        const clipped = boundsOf(target, rootId, margin)
        const bounds = DOMRect.fromRect(clipped)
        const x = Math.max(clipped.left, root.left), y = Math.max(clipped.top, root.top)
        const w = Math.min(clipped.right, root.right) - x, h = Math.min(clipped.bottom, root.bottom) - y
        const connected = clipped.box && (!this.root || this.root !== target && this.root.contains(target))
        const visible = !!connected && w >= 0 && h >= 0
        const entry = new IntersectionObserverEntry(target, connected ? root : new DOMRect(), bounds,
          visible ? new DOMRect(x, y, w, h) : new DOMRect(), visible, this.thresholds[0])
        const index = this.thresholds.findIndex(value => value > entry.intersectionRatio)
        if (previous.visible === entry.isIntersecting && previous.index === index) continue
        Object.assign(previous, { visible: entry.isIntersecting, index })
        this.#records.push(entry)
      }
      if (this.#records.length) {
        pendingIntersections.add(this)
        queueIntersections()
      }
    }
  }
  Object.assign(globalThis, { ResizeObserver, ResizeObserverEntry, ResizeObserverSize, IntersectionObserver, IntersectionObserverEntry })

  function* intersections() {
    for (const observer of [...pendingIntersections]) {
      const entries = observer.takeRecords()
      if (!entries.length) continue
      try { observer.callback(entries, observer) } catch (error) { report(String(error)) }
      yield
    }
  }

  function* notify() {
    // Gather an entire round before callbacks can mutate the next observer's
    // measurements. Further rounds only deliver targets at a greater depth.
    let depth = 0
    for (;;) {
      const active = []
      let shallowest = Infinity, skipped = false
      for (const observer of liveObservers()) {
        if (deferredResize || observer instanceof IntersectionObserver) continue
        const entries = []
        for (const [target, previous] of observer.observations()) {
          const rect = read(ids.get(target), 'resize')
          const border = previous.box === 'border-box'
          let width = border ? rect.width : rect.contentWidth ?? rect.width
          let height = border ? rect.height : rect.contentHeight ?? rect.height
          if (previous.box === 'device-pixel-content-box') { width = Math.round(width); height = Math.round(height) }
          if (rect.vertical) [width, height] = [height, width]
          if (width === previous.width && height === previous.height) continue
          if (rect.depth <= depth) { skipped = true; continue }
          shallowest = Math.min(shallowest, rect.depth)
          Object.assign(previous, { width, height })
          entries.push(new ResizeObserverEntry(target, rect))
        }
        if (entries.length) active.push({ observer, entries })
      }
      if (!active.length) {
        if (skipped) {
          // Intervening timers and network tasks can commit a frame but
          // must not restart a depth-limited loop before the next rAF.
          deferredResize = true
          animation(0, 0)
          const message = 'ResizeObserver loop completed with undelivered notifications.'
          if (globalThis.dispatchEvent(new ErrorEvent('error', { message, cancelable: true }))) report(message, 1)
        }
        const { width, height } = viewport(), view = new DOMRect(0, 0, width, height)
        const rects = new Map()
        const boundsOf = (target, rootId, margin) => {
          const id = ids.get(target), space = rootId + ':' + margin, key = id + ':' + space
          if (!rects.has(key)) rects.set(key, read(id, 'intersection:' + space))
          return rects.get(key)
        }
        for (const observer of liveObservers()) if (observer instanceof IntersectionObserver) observer.check(view, boundsOf)
        return
      }
      depth = shallowest
      for (const { observer, entries } of active) {
        try { observer.callback(entries, observer) } catch (error) { report(String(error)) }
        yield
      }
    }
  }
  function range(node, from, to) {
    return rectangles(node ? read(ids.get(node), 'range:' + from + ':' + to) : [])
  }
  return { install, frame, notify, intersections, mediaChanged, range }
})
