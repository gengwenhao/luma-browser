// Normalize both keyframe formats once. Sampling a frame does not parse CSS
// or mutate the element's style declaration.
((bridge, ids, owners, refresh) => {
  const defaults = { delay: 0, endDelay: 0, fill: 'auto', iterationStart: 0, iterations: 1, duration: 'auto',
    direction: 'normal', easing: 'linear' }
  const named = { ease: [.25, .1, .25, 1], 'ease-in': [.42, 0, 1, 1], 'ease-out': [0, 0, .58, 1], 'ease-in-out': [.42, 0, .58, 1] }
  function check(value, options) {
    if (!options.includes(value)) throw new TypeError('Invalid animation option')
    return value
  }
  function easing(input) {
    const s = String(input).replace(/\/\*[^]*?\*\//g, '').replace(/\\([0-9a-f]{1,6})\s?/gi,
      (_, hex) => String.fromCodePoint(Math.min(0x10ffff, parseInt(hex, 16)))).trim().toLowerCase()
    if (s === 'linear' || Object.hasOwn(named, s)) return s
    if (s === 'step-start') return 'steps(1, start)'
    if (s === 'step-end') return 'steps(1)'
    const steps = /^steps\(\s*(\d+)\s*(?:,\s*(start|end|jump-(?:none|both|start|end))\s*)?\)$/.exec(s)
    if (steps && +steps[1] > (steps[2] === 'jump-none' ? 1 : 0)) {
      return 'steps(' + +steps[1] + (!steps[2] || steps[2] === 'end' ? '' : ', ' + steps[2]) + ')'
    }
    const bezier = /^cubic-bezier\(\s*([, .\d+-]+)\)$/.exec(s)
    if (bezier) {
      const p = bezier[1].split(',').map(x => x.trim() ? +x : NaN)
      if (p.length === 4 && p.every(Number.isFinite) && p[0] >= 0 && p[0] <= 1 && p[2] >= 0 && p[2] <= 1) {
        return 'cubic-bezier(' + p.join(', ') + ')'
      }
    }
    throw new TypeError('Invalid easing')
  }
  function ease(name, t) {
    if (name === 'linear' || t === 1) return t
    if (name.startsWith('steps(')) {
      const n = parseInt(name.slice(6), 10)
      const start = name.includes('start') || name.includes('both')
      const total = n + (name.includes('both') ? 1 : name.includes('none') ? -1 : 0)
      return Math.min(1, (Math.floor(t * n) + Number(start)) / total)
    }
    const [x1, y1, x2, y2] = named[name] ?? name.slice(13, -1).split(',').map(Number)
    const cubic = (s, a, b) => 3 * (1 - s) * s * ((1 - s) * a + s * b) + s ** 3
    let low = 0, high = 1
    for (let i = 0; i < 16; i++) {
      const mid = (low + high) / 2
      if (cubic(mid, x1, x2) < t) low = mid
      else high = mid
    }
    return t === 0 ? 0 : cubic((low + high) / 2, y1, y2)
  }
  function timing(options, base = defaults) {
    const result = { ...base }
    if (options != null && typeof options !== 'object') options = { duration: Number(options) }
    for (const name of Object.keys(defaults)) {
      const value = options?.[name]
      if (value === undefined) continue
      if (name === 'easing') result[name] = easing(value)
      else if (name === 'fill') result[name] = check(value, ['none', 'auto', 'both', 'backwards', 'forwards'])
      else if (name === 'direction') result[name] = check(value, ['normal', 'reverse', 'alternate', 'alternate-reverse'])
      else if (name === 'duration' && value === 'auto') result.duration = value
      else {
        if (name === 'duration' && typeof value === 'string' ||
            !Number.isFinite(+value) && !(+value === Infinity && (name === 'iterations' || name === 'duration')) ||
            +value < 0 && !name.toLowerCase().endsWith('delay')) throw new TypeError('Invalid animation timing')
        result[name] = +value
      }
    }
    return result
  }

  const cssName = key => key === 'cssOffset' ? 'offset' : key === 'cssFloat' ? 'float'
    : key.startsWith('--') ? key : key.replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const asList = value => value === undefined ? [] : Array.isArray(value) ? value : [value]
  const composites = ['replace', 'add', 'accumulate']
  const composite = v => check(v, [...composites, 'auto'])
  function frames(input) {
    if (input == null) return []
    if (typeof input !== 'object') throw new TypeError('Invalid keyframes')
    const list = [], indexed = new Map()
    const sequence = !!input[Symbol.iterator]
    for (const item of sequence ? input : [input]) {
      const frame = {}
      for (const key of Object.keys(item ?? {}).sort()) {
        if (['offset', 'easing', 'composite'].includes(key) || !key.startsWith('--') &&
            (!/^[a-z]\w*$/.test(key) || /^(?:animation|transition|float|cssText)/.test(key))) continue
        const values = sequence ? [item[key]] : asList(item[key])
        values.forEach((value, i) => {
          const at = values.length === 1 ? 1 : i / (values.length - 1)
          if (!sequence && !indexed.has(at)) indexed.set(at, {})
          const target = sequence ? frame : indexed.get(at)
          const text = bridge.declaration(ids.get(document.documentElement), 'keyframe', cssName(key), JSON.stringify(String(value)))
          if (text) target[key] = text
        })
      }
      if (sequence) list.push({ ...frame, offset: item?.offset ?? null, easing: easing(item?.easing === undefined ? 'linear' : item.easing),
        composite: item?.composite === undefined ? 'auto' : composite(item.composite) })
    }
    if (!sequence) {
      const offsets = asList(input.offset), easings = asList(input.easing).map(easing), modes = asList(input.composite).map(composite)
      for (const [, frame] of [...indexed].sort(([a], [b]) => a - b)) {
        const i = list.length
        list.push({ ...frame, offset: offsets[i] ?? null, easing: easings[i % easings.length] ?? 'linear',
          composite: modes[i % modes.length] ?? 'auto' })
      }
    }
    let last = 0
    for (let i = 0; i < list.length; i++) {
      const frame = list[i]
      if (frame.offset != null) frame.offset = Number(String(frame.offset).replace(/^calc\(\s*([+.\d-]+)\s*\)$/, '$1'))
      const at = frame.offset ?? (i === list.length - 1 ? 1 : i === 0 ? 0 : null)
      if (at == null) continue
      if (!(at >= 0 && at <= 1 && (!i || at >= list[last].computedOffset))) throw new TypeError('Invalid keyframe offset')
      frame.computedOffset = at
      const start = list[last].computedOffset
      for (let j = last + 1; j < i; j++) list[j].computedOffset = start + (at - start) * (j - last) / (i - last)
      last = i
    }
    return list
  }

  const number = /[-+]?(?:\d*\.)?\d+(?:e[-+]?\d+)?/gi
  function interpolate(from, to, progress, repeat = 0) {
    if (!repeat && (progress === 0 || from === to)) return from
    if (!repeat && progress === 1) return to
    // Match like units and function lists. Unrelated values change discretely.
    if (from.replace(number, '#') !== to.replace(number, '#')) return progress < .5 ? from : to
    const values = to.match(number)
    let index = 0
    return from.replace(number, v => {
      const end = +values[index++]
      return String(Math.round((+v + (end - +v) * progress + repeat * end) * 1e6) / 1e6)
    })
  }
  class AnimationEffect {
    _timing = { ...defaults }
    getTiming() { return { ...this._timing } }
    updateTiming(options) {
      this._timing = timing(options, this._timing)
      refresh(owners.get(this))
    }
    getComputedTiming() {
      const animation = owners.get(this)
      const localTime = animation?.currentTime ?? null
      const t = this._timing, duration = t.duration === 'auto' ? 0 : t.duration
      const activeDuration = duration && t.iterations ? duration * t.iterations : 0
      const endTime = Math.max(0, t.delay + activeDuration + t.endDelay)
      const fill = t.fill === 'auto' ? 'none' : t.fill
      const result = { ...t, duration, fill, activeDuration, endTime, localTime, progress: null, currentIteration: null }
      if (localTime === null) return result
      const backwards = animation.playbackRate < 0
      const before = e => localTime < e || backwards && localTime === e
      const start = Math.max(Math.min(t.delay, endTime), 0)
      const end = Math.max(Math.min(t.delay + activeDuration, endTime), 0)
      if (before(start) && fill !== 'both' && fill !== 'backwards' ||
          !before(end) && fill !== 'both' && fill !== 'forwards') return result
      const elapsed = Math.min(activeDuration, Math.max(0, localTime - t.delay))
      const count = t.iterationStart + (duration ? elapsed / duration : before(start) ? 0 : t.iterations)
      const atEnd = !before(start) && elapsed === activeDuration && count % 1 === 0 && t.iterations > 0
      const iteration = Math.floor(count) - Number(atEnd)
      const reverse = t.direction === 'reverse' || t.direction.startsWith('alternate') &&
        (iteration % 2 === 1) !== (t.direction === 'alternate-reverse')
      const step = atEnd ? 1 : count % 1
      result.progress = ease(t.easing, reverse ? 1 - step : step)
      result.currentIteration = iteration
      return result
    }
  }

  class KeyframeEffect extends AnimationEffect {
    #target = null
    #pseudo = null
    #frames = []
    #properties = new Map()
    #base = new Map()
    #composite = 'replace'
    #iteration = 'replace'
    constructor(target, input, options = {}) {
      super()
      if (target instanceof KeyframeEffect) {
        options = { ...target.getTiming(), composite: target.composite, iterationComposite: target.iterationComposite,
          pseudoElement: target.pseudoElement }
        input = target.getKeyframes()
        target = target.target
      } else if (arguments.length < 2) throw new TypeError('Expected a target and keyframes')
      this.target = target
      this.pseudoElement = options?.pseudoElement
      this._timing = timing(options)
      if (options?.composite !== undefined) this.composite = options.composite
      if (options?.iterationComposite !== undefined) this.iterationComposite = options.iterationComposite
      this.setKeyframes(input)
    }
    get target() { return this.#target }
    get pseudoElement() { return this.#pseudo }
    set pseudoElement(value) {
      this.#pseudo = pseudo(value)
      this.#base.clear()
      refresh(owners.get(this))
    }
    set target(value) {
      if (value != null && !(value instanceof Element)) throw new TypeError('Expected an element')
      const old = this.#target
      this.#target = value ?? null
      this.#base.clear()
      refresh(owners.get(this), old)
    }
    get composite() { return this.#composite }
    set composite(value) {
      this.#composite = check(value, composites)
      refresh(owners.get(this))
    }
    get iterationComposite() { return this.#iteration }
    set iterationComposite(value) {
      this.#iteration = check(value, ['replace', 'accumulate'])
      refresh(owners.get(this))
    }
    getKeyframes() { return this.#frames.map(f => ({ ...f })) }
    setKeyframes(input) {
      const list = frames(input)
      this.#frames = list
      this.#properties.clear()
      for (const frame of list) for (const key in frame) {
        if (['offset', 'computedOffset', 'easing', 'composite'].includes(key)) continue
        if (!this.#properties.has(key)) this.#properties.set(key, [])
        this.#properties.get(key).push(frame)
      }
      refresh(owners.get(this))
    }
    *properties() { for (const key of this.#properties.keys()) yield cssName(key) }
    sample({ progress, currentIteration }, style) {
      for (const [key, list] of this.#properties) {
        const name = cssName(key)
        let index = 0
        while (index < list.length && list[index].computedOffset <= progress) index++
        // A cubic Bézier easing may overshoot either endpoint.
        if (!index && !list[0].computedOffset) index = 1
        if (index === list.length && progress > 1 && list.at(-1).computedOffset === 1) index--
        const a = list[index - 1], b = list[index]
        const add = this.#composite !== 'replace'
        if ((add || list[0].computedOffset || list.at(-1).computedOffset < 1) && !this.#base.has(key)) {
          this.#base.set(key, getComputedStyle(this.target, this.#pseudo).getPropertyValue(name))
        }
        const start = a?.computedOffset ?? 0, end = b?.computedOffset ?? 1
        const base = style[name] ?? this.#base.get(key)
        const value = start === end ? a[key] : interpolate(a?.[key] ?? base, b?.[key] ?? base,
          ease(a?.easing ?? 'linear', (progress - start) / (end - start)), this.#iteration === 'accumulate' ? currentIteration : 0)
        style[name] = add && base ? interpolate(base, value, 0, 1) : value
      }
    }
  }
  function pseudo(value) {
    if (value == null) return null
    const match = /^::?(before|after|first-letter|first-line)$|^::(marker|placeholder|backdrop|selection|file-selector-button|view-transition)$|^::(highlight|part|view-transition-(?:new|old|group|image-pair))(\([\w*-]+\))$/i.exec(value)
    if (!match) throw new DOMException('Invalid pseudo-element', 'SyntaxError')
    return '::' + (match[1] ?? match[2] ?? match[3]).toLowerCase() + (match[4] ?? '')
  }
  Object.assign(globalThis, { AnimationEffect, KeyframeEffect })
  return pseudo
})
