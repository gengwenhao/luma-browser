// CSS Typed OM unit values. Relative lengths need layout context and
// cannot be converted to absolute lengths by CSSNumericValue.to().
(() => {
  const units = new Map()
  function register(dimension, factors) {
    for (const [unit, factor] of Object.entries(factors)) units.set(unit, { dimension, factor })
  }
  register('number', { number: 1 })
  register('percent', { percent: 1 })
  register('time', { ms: 1, s: 1000 })
  register('angle', { deg: 1, grad: .9, rad: 180 / Math.PI, turn: 360 })
  register('frequency', { Hz: 1, kHz: 1000 })
  register('resolution', { dppx: 1, dpi: 1 / 96, dpcm: 2.54 / 96 })
  register('flex', { fr: 1 })
  register('length', { px: 1, cm: 96 / 2.54, mm: 96 / 25.4, Q: 96 / 101.6, in: 96, pt: 96 / 72, pc: 16 })
  for (const unit of 'em rem ex rex ch rch ic ric cap rcap lh rlh vw vh vi vb vmin vmax'.split(' ')) {
    units.set(unit, { dimension: 'length' })
  }
  const names = new Map([...units.keys()].map(unit => [unit.toLowerCase(), unit]))
  function unitName(value) {
    const unit = names.get(String(value).toLowerCase())
    if (!unit) throw new TypeError('Unknown CSS unit')
    return unit
  }
  class CSSStyleValue {}
  class CSSNumericValue extends CSSStyleValue {
    static parse(text) {
      const m = /^([+-]?(?:\d+|\d*\.\d+)(?:e[+-]?\d+)?)(%|[a-z]+)?$/i.exec(String(text).trim())
      if (!m || m[2] && m[2] !== '%' && (!names.has(m[2].toLowerCase()) || /^(number|percent)$/i.test(m[2]))) {
        throw new DOMException('Invalid numeric CSS value', 'SyntaxError')
      }
      return new CSSUnitValue(+m[1], m[2] === '%' ? 'percent' : m[2] ?? 'number')
    }
    type() {
      const { dimension } = units.get(this.unit)
      return dimension === 'number' ? {} : { [dimension]: 1 }
    }
    to(unit) {
      const target = unitName(unit)
      if (target === this.unit) return new CSSUnitValue(this.value, this.unit)
      const a = units.get(this.unit), b = units.get(target)
      if (a.dimension !== b.dimension || !a.factor || !b.factor) throw new TypeError('Incompatible CSS units')
      return new CSSUnitValue(this.value * a.factor / b.factor, target)
    }
  }
  class CSSUnitValue extends CSSNumericValue {
    #unit
    #value
    constructor(value, unit) {
      super()
      this.value = value
      this.#unit = unitName(unit)
    }
    get unit() { return this.#unit }
    get value() { return this.#value }
    set value(input) {
      const n = +input
      if (!Number.isFinite(n)) throw new TypeError('Expected a finite number')
      this.#value = n
    }
    toString() {
      return this.value + (this.unit === 'number' ? '' : this.unit === 'percent' ? '%' : this.unit)
    }
  }
  for (const unit of units.keys()) CSS[unit] = value => new CSSUnitValue(value, unit)
  Object.assign(globalThis, { CSSStyleValue, CSSNumericValue, CSSUnitValue })
})
