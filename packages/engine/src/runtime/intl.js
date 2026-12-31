// Formatter instances and bound methods belong to the document, not to Node.
(({ intl }) => {
  const configs = new WeakMap()
  const invoke = (config, op, args = []) => {
    try {
      const result = intl(config, op, JSON.stringify(args))
      return result === undefined ? undefined : JSON.parse(result)
    } catch (error) {
      if (error.name === 'RangeError') throw new RangeError(error.message)
      throw new TypeError(error.message)
    }
  }
  const config = (name, locales, options) => JSON.stringify({ name, locales, options })

  class Locale {
    #data
    constructor(tag, options) {
      const data = this.#data = invoke(config('Locale', String(tag), options), 'locale')
      const { tag: value, maximized, minimized, ...fields } = data
      Object.assign(this, fields)
    }
    toString() { return this.#data.tag }
    maximize() { return new Locale(this.#data.maximized) }
    minimize() { return new Locale(this.#data.minimized) }
    toJSON() { return this.toString() }
  }
  class Segments {
    constructor(input, parts) { this.input = input; this.parts = parts }
    containing(index = 0) {
      index = Math.trunc(index)
      if (index < 0 || index >= this.input.length) return
      const part = this.parts.findLast(p => p.index <= index)
      return part && { ...part, input: this.input }
    }
    *[Symbol.iterator]() { for (const part of this.parts) yield { ...part, input: this.input } }
  }

  const Intl = { Locale, getCanonicalLocales: locales => invoke(config('canonical', locales), 'canonical') }
  const range = ['format', 'formatToParts', 'formatRange', 'formatRangeToParts']
  const methods = {
    NumberFormat: range, DateTimeFormat: range, Collator: ['compare'], PluralRules: ['select', 'selectRange'],
    RelativeTimeFormat: ['format', 'formatToParts'], ListFormat: ['format', 'formatToParts'],
    DisplayNames: ['of'], Segmenter: ['segment'],
  }
  for (const [name, operations] of Object.entries(methods)) {
    const bound = name === 'Collator' ? 'compare' : operations === range ? 'format' : null
    function Formatter(locales, options) {
      if (!new.target) {
        if (!bound) throw new TypeError('Expected new Intl.' + name)
        return new Formatter(locales, options)
      }
      const key = config(name, locales, options)
      invoke(key, 'resolvedOptions')
      configs.set(this, key)
      if (bound) Object.defineProperty(this, bound, { value: this[bound].bind(this) })
    }
    Object.defineProperty(Formatter, 'name', { value: name })
    Object.defineProperty(Formatter.prototype, Symbol.toStringTag, { value: 'Intl.' + name })
    Formatter.supportedLocalesOf = (locales, options) => invoke(config(name, locales, options), 'supportedLocalesOf')
    for (const method of [...operations, 'resolvedOptions']) {
      Formatter.prototype[method] = function (...args) {
        const key = configs.get(this)
        if (!key) throw new TypeError('Invalid receiver')
        if (method === 'resolvedOptions') return invoke(key, method)
        if (method === 'segment') {
          const input = String(args[0])
          return new Segments(input, invoke(key, method, [input]))
        }
        if (name === 'DateTimeFormat' && args[0] === undefined && !method.includes('Range')) args[0] = Date.now()
        if (name === 'ListFormat') args[0] = Array.from(args[0] ?? [])
        else if (name === 'Collator') args = [String(args[0]), String(args[1])]
        else if (name === 'DisplayNames') args = [String(args[0])]
        else {
          const count = method.includes('Range') ? 2 : 1
          for (let i = 0; i < count; i++) args[i] = Object.is(args[i], -0) ? '-0' : String(Number(args[i]))
        }
        return invoke(key, method, args)
      }
    }
    Intl[name] = Formatter
  }
  globalThis.Intl = Intl
})
