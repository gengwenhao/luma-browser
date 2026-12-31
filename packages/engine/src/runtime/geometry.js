// All coordinates come from the current layout. No CSS or text measurement runs in the VM.
((ids, { measure, animation, observe, scroll, report }) => {
  const read = (id, kind) => JSON.parse(measure(id, kind))
  const viewport = () => read(0, 'viewport')
  for (const [key, name] of Object.entries({ innerWidth: 'width', innerHeight: 'height', scrollY: 'scrollY' })) {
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
  const queries = new Set()
  class MediaQueryList extends EventTarget {
    constructor(media) {
      super()
      this.media = media
      this.last = this.matches
    }
    get matches() { return read(0, 'media:' + this.media) }
    addListener(fn) { this.addEventListener('change', fn) }
    removeListener(fn) { this.removeEventListener('change', fn) }
  }
  globalThis.matchMedia = query => {
    const list = new MediaQueryList(String(query).trim() || 'all')
    queries.add(list)
    return list
  }
  function mediaChanged() {
    for (const list of [...queries]) {
      const matches = list.matches
      if (matches === list.last) continue
      list.last = matches
      list.dispatchEvent(Object.assign(new Event('change'), { matches, media: list.media }))
    }
  }
  function scrollWindow(relative, x, y) {
    const top = typeof x === 'object' && x ? x.top : y
    if (top != null && Number.isFinite(Number(top))) scroll(Number(top) + (relative ? scrollY : 0))
  }
  globalThis.scroll = globalThis.scrollTo = scrollWindow.bind(null, false)
  globalThis.scrollBy = scrollWindow.bind(null, true)
  globalThis.scrollX = globalThis.pageXOffset = 0
  Object.defineProperty(globalThis, 'pageYOffset', { get: () => scrollY })
  globalThis.screen = {
    get width() { return innerWidth }, get height() { return innerHeight },
    get availWidth() { return innerWidth }, get availHeight() { return innerHeight },
    colorDepth: 24, pixelDepth: 24,
  }
  globalThis.devicePixelRatio = 1
  globalThis.getComputedStyle = node => {
    const id = ids.get(node)
    if (!id) throw new TypeError('Expected an element')
    const get = key => read(id, 'style:' + key)
    return new Proxy({ getPropertyValue: get }, {
      get(target, key) {
        if (typeof key !== 'string' || key in target) return target[key]
        return get(key.replace(/[A-Z]/g, c => '-' + c.toLowerCase()))
      },
    })
  }

  class DOMRectReadOnly {
    constructor(x = 0, y = 0, width = 0, height = 0) { Object.assign(this, { x, y, width, height }) }
    static fromRect(rect = {}) { return new this(rect.x, rect.y, rect.width, rect.height) }
    get top() { return Math.min(this.y, this.y + this.height) }
    get left() { return Math.min(this.x, this.x + this.width) }
    get right() { return Math.max(this.x, this.x + this.width) }
    get bottom() { return Math.max(this.y, this.y + this.height) }
    toJSON() {
      const { x, y, top, left, right, bottom, width, height } = this
      return { x, y, top, left, right, bottom, width, height }
    }
  }
  class DOMRect extends DOMRectReadOnly {}
  Object.assign(globalThis, { DOMRectReadOnly, DOMRect })

  function install(proto) {
    function rectOf(node) { return read(ids.get(node), 'rect') }
    function offset(node, key) {
      const parent = node.offsetParent
      return Math.round(rectOf(node)[key] - (parent && parent !== document.body ? rectOf(parent)[key] : key === 'y' ? -scrollY : 0))
    }
    Object.defineProperties(proto, {
      offsetParent: { get() {
        if (this === document.body || this === document.documentElement || !rectOf(this).box || getComputedStyle(this).position === 'fixed') return null
        for (let node = this.parentElement; node; node = node.parentElement) {
          if (node === document.body || getComputedStyle(node).position !== 'static') return node
        }
        return null
      } },
      offsetTop: { get() { return offset(this, 'y') } },
      offsetLeft: { get() { return offset(this, 'x') } },
      scrollTop: { get() { return this === document.scrollingElement ? scrollY : 0 },
        set(value) { if (this === document.scrollingElement) scrollTo(0, value) } },
      scrollLeft: { get() { return 0 }, set(value) {} },
    })
    proto.getBoundingClientRect = function () {
      const { x, y, width, height } = rectOf(this)
      return new DOMRect(x, y, width, height)
    }
    proto.getClientRects = function () {
      const rect = this.getBoundingClientRect()
      return rect.width || rect.height ? [rect] : []
    }
    proto.scrollIntoView = function (options) {
      const rect = this.getBoundingClientRect()
      const bottom = options === false || options?.block === 'end'
      if (options?.block === 'nearest' && rect.top >= 0 && rect.bottom <= innerHeight) return
      scrollBy(0, bottom ? rect.bottom - innerHeight : options?.block === 'center' ? rect.top + (rect.height - innerHeight) / 2 : rect.top)
    }
    for (const prefix of ['offset', 'client', 'scroll']) for (const axis of ['Width', 'Height']) {
      const key = prefix + axis
      Object.defineProperty(proto, key, { get() {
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
  class BoxObserver {
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      this.callback = callback
      this.targets = new Map()
    }
    observe(node) {
      if (!ids.has(node) || !(node instanceof Element)) throw new TypeError('Expected an element')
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
  class ResizeObserver extends BoxObserver {}
  class IntersectionObserverEntry {
    constructor(target, rootBounds, bounds, intersection, isIntersecting) {
      this.time = performance.now()
      this.target = target
      this.rootBounds = rootBounds
      this.boundingClientRect = bounds
      this.intersectionRect = intersection
      this.#visible = isIntersecting
    }
    #visible
    get isIntersecting() { return this.#visible }
    get intersectionRatio() {
      const area = this.boundingClientRect.width * this.boundingClientRect.height
      return area ? this.intersectionRect.width * this.intersectionRect.height / area : Number(this.isIntersecting)
    }
  }
  class IntersectionObserver extends BoxObserver {
    #records = []
    #pending = false
    constructor(callback, options = {}) {
      super(callback)
      this.root = options.root ?? null
      const margins = String(options.rootMargin ?? '0px').trim().split(/\s+/)
      if (margins.length > 4 || margins.some(v => !/^-?(?:\d*\.)?\d+(px|%)$/.test(v))) {
        throw new DOMException('Invalid rootMargin', 'SyntaxError')
      }
      const [t, r = t, b = t, l = r] = margins
      this.rootMargin = [t, r, b, l].join(' ')
      this.thresholds = [].concat(options.threshold ?? 0).map(Number).sort((a, b) => a - b)
      if (!this.thresholds.length) this.thresholds.push(0)
      if (this.thresholds.some(t => !(t >= 0 && t <= 1))) throw new RangeError('Invalid threshold')
    }
    takeRecords() { return this.#records.splice(0) }
    disconnect() { super.disconnect(); this.#records.length = 0 }
    check() {
      const box = this.root && this.root !== document ? this.root.getBoundingClientRect() : new DOMRect(0, 0, innerWidth, innerHeight)
      const [t, r, b, l] = this.rootMargin.split(' ').map(v => parseFloat(v) * (v.endsWith('%') ? box.width / 100 : 1))
      const root = new DOMRect(box.x - l, box.y - t, box.width + l + r, box.height + t + b)
      for (const [target, previous] of this.targets) {
        const bounds = target.getBoundingClientRect()
        const x = Math.max(bounds.left, root.left), y = Math.max(bounds.top, root.top)
        const w = Math.min(bounds.right, root.right) - x, h = Math.min(bounds.bottom, root.bottom) - y
        const visible = w >= 0 && h >= 0 && !!(bounds.width || bounds.height) && (!this.root || this.root.contains(target))
        const entry = new IntersectionObserverEntry(target, root, bounds, visible ? new DOMRect(x, y, w, h) : new DOMRect(), visible)
        const index = this.thresholds.findIndex(value => value > entry.intersectionRatio)
        if (previous?.visible === visible && previous.index === index) continue
        this.targets.set(target, { visible, index })
        this.#records.push(entry)
      }
      if (!this.#pending && this.#records.length) {
        this.#pending = true
        setTimeout(() => {
          this.#pending = false
          const entries = this.takeRecords()
          if (entries.length) this.callback(entries, this)
        })
      }
    }
  }
  Object.assign(globalThis, { ResizeObserver, IntersectionObserver, IntersectionObserverEntry })

  function* notify() {
    for (let pass = 0; pass < 8; pass++) {
      let changed = false
      for (const observer of [...observers]) {
        if (observer instanceof IntersectionObserver) continue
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
      if (!changed) {
        for (const observer of observers) if (observer instanceof IntersectionObserver) observer.check()
        return
      }
    }
    report('ResizeObserver loop limit exceeded')
  }
  function range(node, from, to) {
    return read(ids.get(node), 'range:' + from + ':' + to).map(rect => DOMRect.fromRect(rect))
  }
  return { install, frame, notify, mediaChanged, range }
})
