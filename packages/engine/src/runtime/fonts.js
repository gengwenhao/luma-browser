// Only font descriptors and numeric handles cross the VM boundary. Network
// policy, font data and Skia registrations stay in the page's renderer.
(({ measure, createFont, attachFont, loadFont }) => {
  const sets = new WeakMap(), handles = new WeakMap(), faces = new Map(), connected = new WeakSet()
  const cssRule = Symbol(), synchronize = Symbol()
  class FontFaceSetLoadEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      const faces = Array.from(init.fontfaces ?? [])
      if (faces.some(face => !(face instanceof FontFace))) throw new TypeError('Expected FontFace')
      Object.defineProperty(this, 'fontfaces', { value: Object.freeze(faces) })
    }
  }
  class FontFace {
    #status = 'unloaded'
    #resolve
    #reject
    constructor(family, source, descriptors = {}) {
      if (arguments.length < 2) throw new TypeError('Expected a font family and source')
      const weight = String(descriptors.weight ?? 'normal'), style = String(descriptors.style ?? 'normal')
      const unicodeRange = String(descriptors.unicodeRange ?? 'U+0-10FFFF')
      if (source !== cssRule && typeof source !== 'string') throw new TypeError('Expected a CSS font source')
      const id = source === cssRule ? descriptors.id : createFont(String(family), source, weight, style, unicodeRange)
      this.loaded = new Promise((resolve, reject) => { this.#resolve = resolve; this.#reject = reject })
      this.loaded.catch(() => {})
      Object.assign(this, { family: String(family), weight, style, unicodeRange })
      if (!id) {
        this.#status = 'error'
        this.#reject(new DOMException('Invalid font descriptor', 'SyntaxError'))
        return
      }
      if (source === cssRule) connected.add(this)
      handles.set(this, id)
      faces.set(id, this)
    }
    get status() { return this.#status }
    [synchronize](status) {
      if (this.#status === status || this.#status === 'loaded' || this.#status === 'error') return
      this.#status = status
      if (status === 'loaded') this.#resolve(this)
      if (status === 'error') this.#reject(new DOMException('Font not available', 'NetworkError'))
    }
    load() {
      if (this.#status === 'unloaded') {
        this.#status = 'loading'
        loadFont(handles.get(this))
        sets.get(document)?.[synchronize]()
      }
      return this.loaded
    }
  }

  class FontFaceSet extends EventTarget {
    #linked
    #members = new Set()
    #loading = new Set()
    #loaded = []
    #failed = []
    #ready = Promise.resolve(this)
    #done
    constructor(list = []) {
      super()
      this.#linked = list === cssRule
      if (!this.#linked) for (const face of list) this.add(face)
    }
    [synchronize]() {
      if (!this.#linked) return this.#members
      const members = new Set()
      for (const entry of JSON.parse(measure(0, 'fonts'))) {
        const face = faces.get(entry.id) ?? new FontFace(entry.family, cssRule, entry)
        face[synchronize](entry.status)
        if (face.status === 'loading') this.#track(face)
        members.add(face)
      }
      return members
    }
    get status() { this[synchronize](); return this.#loading.size ? 'loading' : 'loaded' }
    get ready() { this[synchronize](); return this.#ready }
    get size() { return this[synchronize]().size }
    has(face) { return this[synchronize]().has(face) }
    add(face) {
      if (!(face instanceof FontFace)) throw new TypeError('Expected FontFace')
      if (this.has(face)) return this
      if (connected.has(face)) throw new DOMException('CSS-connected font', 'InvalidModificationError')
      this.#members.add(face)
      if (this.#linked && handles.has(face)) attachFont(handles.get(face), 1)
      if (face.status === 'loading') this.#track(face)
      return this
    }
    delete(face) {
      if (!this.#members.delete(face)) return false
      if (this.#linked && handles.has(face)) attachFont(handles.get(face), 0)
      return true
    }
    clear() { for (const face of this.#members) this.delete(face) }
    values() { return this[synchronize]().values() }
    keys() { return this.values() }
    *entries() { for (const face of this) yield [face, face] }
    [Symbol.iterator]() { return this.values() }
    forEach(fn, receiver) { for (const face of this) fn.call(receiver, face, face, this) }
    #match(font, text) {
      const members = this[synchronize]()
      const match = JSON.parse(measure(0, 'fonts:' + JSON.stringify([String(font), String(text)])))
      if (!match) throw new DOMException('Invalid CSS font', 'SyntaxError')
      return match.map(entry => faces.get(entry.id)).filter(face => members.has(face))
    }
    check(font, text = ' ') { return this.#match(font, text).every(face => face.status === 'loaded') }
    async load(font, text = ' ') { return Promise.all(this.#match(font, text).map(face => face.load())) }
    #track(face) {
      if (this.#loading.has(face)) return
      if (!this.#loading.size) {
        this.#ready = new Promise(resolve => { this.#done = resolve })
        queueMicrotask(() => this.dispatchEvent(new FontFaceSetLoadEvent('loading')))
      }
      this.#loading.add(face)
      const settle = () => {
        this.#loading.delete(face)
        if (face.status === 'error') this.#failed.push(face)
        else this.#loaded.push(face)
        if (!this.#loading.size) {
          const loaded = this.#loaded.splice(0), failed = this.#failed.splice(0)
          this.#done(this)
          this.dispatchEvent(new FontFaceSetLoadEvent('loadingdone', { fontfaces: loaded }))
          if (failed.length) this.dispatchEvent(new FontFaceSetLoadEvent('loadingerror', { fontfaces: failed }))
        }
      }
      face.loaded.then(settle, settle)
    }
  }
  Object.defineProperty(Document.prototype, 'fonts', { get() {
    if (!sets.has(this)) sets.set(this, new FontFaceSet(this === document ? cssRule : []))
    return sets.get(this)
  } })
  Object.assign(globalThis, { FontFace, FontFaceSet, FontFaceSetLoadEvent })
  return (id, payload) => faces.get(id)?.[synchronize](payload === '1' ? 'loaded' : 'error')
})
