// Performance entries use the document's monotonic clock. A notification
// consumes the observer queue, independently of the public timeline buffer.
(({ read }, privateSlot) => {
  const origin = read(0, 'timeOrigin')
  const stamp = n => Math.max(0, Math.floor(n * 10) / 10)
  const now = () => stamp(read(0, 'now'))
  const supported = Object.freeze(['mark', 'measure', 'navigation', 'paint', 'resource'])
  const data = privateSlot()
  const entries = [], observers = new Set(), dropped = new Map()
  let capacity = 250, resources = 0, scheduled = false
  const timing = {
    navigationStart: Math.floor(origin), unloadEventStart: 0, unloadEventEnd: 0, redirectStart: 0, redirectEnd: 0,
    fetchStart: Math.floor(origin), domainLookupStart: 0, domainLookupEnd: 0,
    connectStart: 0, connectEnd: 0, secureConnectionStart: 0, requestStart: 0,
    responseStart: Math.floor(read(0, 'responseStart')), responseEnd: Math.floor(read(0, 'responseEnd')),
    domLoading: Date.now(), domInteractive: 0, domContentLoadedEventStart: 0, domContentLoadedEventEnd: 0,
    domComplete: 0, loadEventStart: 0, loadEventEnd: 0,
  }
  function copy(value) { return value === undefined ? null : structuredClone(value) }
  function time(value) {
    const n = +value
    if (!Number.isFinite(n) || n < 0) throw new TypeError('Invalid performance timestamp')
    return n
  }
  function markTime(mark) {
    if (typeof mark === 'number') return time(mark)
    const name = String(mark)
    if (Object.hasOwn(timing, name)) {
      if (!timing[name]) throw new DOMException('Timing is unavailable', 'InvalidAccessError')
      return timing[name] - timing.navigationStart
    }
    const found = entries.findLast(e => e.entryType === 'mark' && e.name === name)
    if (!found) throw new DOMException('Unknown performance mark', 'SyntaxError')
    return found.startTime
  }
  function select(list, type, name) {
    return list.filter(e => (type === undefined || e.entryType === type) && (name === undefined || e.name === name))
      .sort((a, b) => a.startTime - b.startTime)
  }
  function clear(type, name) {
    if (name !== undefined) name = String(name)
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]
      if (e.entryType === type && (name === undefined || e.name === name)) entries.splice(i, 1)
    }
  }
  class PerformanceEntry {
    constructor() { throw new TypeError('Illegal constructor') }
    get name() { return data.get(this).name }
    get entryType() { return data.get(this).entryType }
    get startTime() { return data.get(this).startTime }
    get duration() { return data.get(this).duration }
    toJSON() { return { ...data.get(this) } }
  }
  function create(Type, fields) {
    const object = Object.create(Type.prototype)
    data.set(object, fields)
    return object
  }
  class PerformanceMark extends PerformanceEntry {
    constructor(name, options) {
      if (!arguments.length || options != null && typeof options !== 'object') throw new TypeError('Invalid mark')
      name = String(name)
      if (Object.hasOwn(timing, name)) throw new DOMException('Reserved performance mark', 'SyntaxError')
      const startTime = options?.startTime === undefined ? now() : time(options.startTime)
      return create(PerformanceMark, { name, entryType: 'mark', startTime, duration: 0, detail: copy(options?.detail) })
    }
    get detail() { return data.get(this).detail }
  }
  class PerformanceMeasure extends PerformanceEntry {
    get detail() { return data.get(this).detail }
  }
  class PerformanceResourceTiming extends PerformanceEntry {
    get initiatorType() { return data.get(this).initiatorType }
    get fetchStart() { return this.startTime }
    get responseEnd() { return data.get(this).responseEnd }
  }
  class PerformanceNavigationTiming extends PerformanceResourceTiming {}
  class PerformancePaintTiming extends PerformanceEntry {}
  const documentTiming = create(PerformanceNavigationTiming, {
    name: read(0, 'href'), entryType: 'navigation', startTime: 0, duration: 0, initiatorType: 'navigation',
    type: 'navigate', redirectCount: read(0, 'redirectCount'),
  })
  const fields = data.get(documentTiming)
  for (const name of [...Object.keys(timing), 'type', 'redirectCount']) {
    if (name === 'navigationStart' || name === 'domLoading') continue
    Object.defineProperty(PerformanceNavigationTiming.prototype, name, {
      enumerable: true, configurable: true, get() { return data.get(this)[name] },
    })
    if (!(name in fields)) Object.defineProperty(fields, name, {
      enumerable: true, get() { return timing[name] ? timing[name] - timing.navigationStart : 0 },
    })
  }
  entries.push(documentTiming)
  function schedule() {
    if (scheduled) return
    scheduled = true
    setTimeout(() => {
      scheduled = false
      for (const observer of [...observers]) {
        const state = data.get(observer)
        if (!state.queue.length) continue
        const list = create(PerformanceObserverEntryList, state.queue.splice(0))
        const options = {}
        if (state.report) {
          state.report = false
          options.droppedEntriesCount = [...state.types].reduce((n, type) => n + (dropped.get(type) ?? 0), 0)
        }
        try { state.callback.call(observer, list, observer, options) }
        catch (error) { reportError(error) }
      }
    })
  }
  function publish(item) {
    const type = item.entryType
    if (type !== 'navigation') {
      if (type === 'resource' && resources >= capacity) dropped.set(type, (dropped.get(type) ?? 0) + 1)
      else {
        if (type === 'resource') resources++
        else if ((type === 'mark' || type === 'measure') && entries.length - resources > 1026) {
          entries.splice(entries.findIndex(e => e.entryType === 'mark' || e.entryType === 'measure'), 1)
        }
        entries.push(item)
      }
    }
    for (const observer of observers) {
      const { types, queue } = data.get(observer)
      if (!types.has(type)) continue
      if (queue.length < 2048) queue.push(item)
      schedule()
    }
    return item
  }
  class PerformanceObserverEntryList {
    constructor() { throw new TypeError('Illegal constructor') }
    getEntries() { return select(data.get(this)) }
    getEntriesByType(type) { return select(data.get(this), String(type)) }
    getEntriesByName(name, type) { return select(data.get(this), type, String(name)) }
  }
  class PerformanceObserver {
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      data.set(this, { callback, types: new Set(), queue: [] })
    }
    static get supportedEntryTypes() { return supported }
    observe({ type, entryTypes, buffered } = {}) {
      const state = data.get(this)
      const multi = entryTypes !== undefined
      if (multi === (type !== undefined) || multi && (buffered !== undefined || typeof entryTypes !== 'object' ||
        !entryTypes?.[Symbol.iterator])) throw new TypeError('Expected either type or entryTypes')
      if (state.multi !== undefined && state.multi !== multi) throw new DOMException('Cannot mix observer modes', 'InvalidModificationError')
      state.multi = multi
      const types = (multi ? Array.from(entryTypes, String) : [String(type)]).filter(t => supported.includes(t))
      if (!types.length) return
      if (multi) state.types.clear()
      for (const name of types) state.types.add(name)
      observers.add(this)
      state.report = true
      if (buffered) {
        for (const entry of entries) {
          if (entry.entryType === types[0] && state.queue.length < 2048) state.queue.push(entry)
        }
        if (state.queue.length) schedule()
      }
    }
    takeRecords() { return data.get(this).queue.splice(0) }
    disconnect() {
      observers.delete(this)
      data.get(this).types.clear()
      data.get(this).queue.length = 0
    }
  }
  class Performance extends EventTarget {
    get timing() { return timing }
    get navigation() { return navigation }
    get timeOrigin() { return origin }
    now() { return now() }
    toJSON() { return { timeOrigin: origin } }
    mark(name, options) {
      if (!arguments.length) throw new TypeError('Missing mark name')
      return publish(new PerformanceMark(name, options))
    }
    measure(name, start, end) {
      if (!arguments.length) throw new TypeError('Missing measure name')
      const dict = start != null && typeof start === 'object'
      const { start: from, end: to, detail, duration } = dict ? start : {}
      const supplied = dict && [from, to, detail, duration].some(v => v !== undefined)
      if (supplied && (end !== undefined || from === undefined && to === undefined ||
        from !== undefined && to !== undefined && duration !== undefined)) throw new TypeError('Invalid measure options')
      const length = duration === undefined ? undefined : time(duration)
      const finish = end !== undefined ? markTime(String(end)) : to !== undefined ? markTime(to)
        : length !== undefined ? markTime(from) + length : now()
      const begin = from !== undefined ? markTime(from) : !dict && start != null ? markTime(String(start))
        : length !== undefined ? finish - length : 0
      return publish(create(PerformanceMeasure, {
        name: String(name), entryType: 'measure', startTime: begin, duration: finish - begin, detail: copy(detail),
      }))
    }
    getEntries() { return select(entries) }
    getEntriesByName(name, type) { return select(entries, type, String(name)) }
    getEntriesByType(type) { return select(entries, String(type)) }
    clearMarks(name) { clear('mark', name) }
    clearMeasures(name) { clear('measure', name) }
    clearResourceTimings() { clear('resource'); resources = 0 }
    setResourceTimingBufferSize(size) { capacity = Math.min(1024, size >>> 0) }
  }
  const navigation = { type: 0, redirectCount: fields.redirectCount }
  const performance = new Performance()
  const types = { Performance, PerformanceEntry, PerformanceMark, PerformanceMeasure, PerformanceResourceTiming,
    PerformanceNavigationTiming, PerformancePaintTiming, PerformanceObserver, PerformanceObserverEntryList }
  for (const [name, Type] of Object.entries(types)) Object.defineProperty(Type.prototype, Symbol.toStringTag, { value: name, configurable: true })
  Object.assign(globalThis, { ...types, performance })
  return {
    timing, now,
    paint(content) {
      const startTime = now()
      if (!entries.some(e => e.entryType === 'paint')) {
        publish(create(PerformancePaintTiming, { name: 'first-paint', entryType: 'paint', startTime, duration: 0 }))
      }
      if (content) publish(create(PerformancePaintTiming, { name: 'first-contentful-paint', entryType: 'paint', startTime, duration: 0 }))
    },
    collect() {
      for (const record of JSON.parse(read(0, 'resources'))) this.resource(...record)
    },
    loaded() {
      timing.loadEventEnd = Date.now()
      fields.duration = fields.loadEventEnd
      publish(documentTiming)
    },
    resource(name, initiatorType, startTime, responseEnd = now()) {
      startTime = stamp(startTime)
      responseEnd = stamp(responseEnd)
      publish(create(PerformanceResourceTiming, {
        name, entryType: 'resource', initiatorType, startTime, responseEnd, duration: responseEnd - startTime,
      }))
    },
  }
})
