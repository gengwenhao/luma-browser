// Keep ICU objects in the host. Only serialized options, arguments and results cross the bridge.
const types = {
  Collator: Intl.Collator, DateTimeFormat: Intl.DateTimeFormat, ListFormat: Intl.ListFormat,
  NumberFormat: Intl.NumberFormat, PluralRules: Intl.PluralRules, RelativeTimeFormat: Intl.RelativeTimeFormat,
  DisplayNames: Intl.DisplayNames, Segmenter: Intl.Segmenter,
}
type Formatter = InstanceType<(typeof types)[keyof typeof types]>

export function createIntl() {
  const cache = new Map<string, Formatter>()
  return (config: string, operation: string, data: string) => {
    if (config.length > 8192 || data.length > 32768) throw new RangeError('Intl input too large')
    const { name, locales, options } = JSON.parse(config)
    const args = JSON.parse(data)
    if (name === 'Locale') {
      const locale = new Intl.Locale(locales, options)
      const { baseName, language, region, script, calendar, collation, hourCycle, caseFirst, numeric, numberingSystem } = locale
      return { baseName, language, region, script, calendar, collation, hourCycle, caseFirst, numeric, numberingSystem,
        tag: locale.toString(), maximized: locale.maximize().toString(), minimized: locale.minimize().toString() }
    }
    if (name === 'canonical') return Intl.getCanonicalLocales(locales)
    if (typeof name !== 'string' || !Object.hasOwn(types, name)) throw new TypeError('Unsupported formatter')
    const Type = types[name as keyof typeof types]
    if (operation === 'supportedLocalesOf') return Reflect.apply(Type.supportedLocalesOf, Type, [locales, options])
    let formatter = cache.get(config)
    if (!formatter) {
      formatter = Reflect.construct(Type, [locales, options]) as Formatter
      if (cache.size >= 32) cache.delete(cache.keys().next().value!)
      cache.set(config, formatter)
    }
    if (operation === 'resolvedOptions') return formatter.resolvedOptions()
    if (formatter instanceof Intl.Segmenter) {
      const text = String(args[0])
      if (text.length > 8192) throw new RangeError('Too much text to segment')
      // Do not copy the entire input into every segment on the wire.
      return Array.from(formatter.segment(text), ({ segment, index, isWordLike }) => ({ segment, index, isWordLike }))
    }
    if (formatter instanceof Intl.NumberFormat || formatter instanceof Intl.DateTimeFormat ||
        formatter instanceof Intl.PluralRules || formatter instanceof Intl.RelativeTimeFormat) {
      args[0] = Number(args[0])
      if (operation.includes('Range')) args[1] = Number(args[1])
    }
    switch (operation) {
      case 'format': case 'formatToParts': case 'formatRange': case 'formatRangeToParts':
      case 'compare': case 'select': case 'selectRange': case 'of':
        return Reflect.apply(Reflect.get(formatter, operation), formatter, args)
      default: throw new TypeError('Unsupported formatter operation')
    }
  }
}
