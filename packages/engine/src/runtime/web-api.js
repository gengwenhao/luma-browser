// This file is evaluated inside QuickJS. Node objects never become page globals.
((bridge, createEvents, installNetwork, installGeometry, installDOM, installMutations, createComponents, installBody, installModules, installTraversal, ...extensions) => {
  const { read, timer, history: historyChange, reload: reloadPage, report } = bridge
  const { doc, start, geometry, ids } = installDOM(bridge, createEvents, installGeometry, installMutations, createComponents, installTraversal)
  const settle = installNetwork(bridge, installBody)
  const imported = installModules(bridge)
  const callbacks = new Map()
  let nextTimer = 1

  function navigate(url, replace) {
    const before = read(0, 'href')
    bridge.navigate(url, replace)
    // Fragment navigation updates the active entry immediately. The page queues hashchange.
    if (read(0, 'href') !== before) globalThis.dispatchEvent(new PopStateEvent('popstate', { state: history.state }))
  }
  const location = {
    get href() { return read(0, 'href') },
    set href(value) { navigate(String(value), 0) },
    assign(value) { navigate(String(value), 0) },
    replace(value) { navigate(String(value), 1) },
    reload() { reloadPage() },
    toString() { return this.href },
  }
  for (const name of ['origin', 'host', 'hostname', 'port', 'protocol', 'pathname', 'search', 'hash']) {
    Object.defineProperty(location, name, {
      get: () => read(0, name),
      set: name === 'origin' ? undefined : value => {
        const next = new URL(location.href)
        next[name] = value
        if (name !== 'hash' || next.href !== location.href) location.assign(next.href)
      },
    })
  }
  globalThis.DOMException = class DOMException extends Error {
    constructor(message = '', name = 'Error') { super(message); this.name = name }
  }
  globalThis.window = globalThis
  globalThis.document = doc
  globalThis.console = {}
  const format = value => value !== null && ['object', 'function'].includes(typeof value)
    ? '[' + typeof value + ']' : String(value).slice(0, 1024)
  for (const level of ['debug', 'info', 'log', 'warn', 'error', 'trace']) {
    console[level] = (...args) => bridge.log(level, args.slice(0, 16).map(format).join(' ').slice(0, 1024))
  }
  console.assert = (condition, ...args) => { if (!condition) console.error('Assertion failed', ...args) }
  const timeOrigin = read(0, 'timeOrigin')
  const entries = []
  const timing = {
    navigationStart: Math.floor(timeOrigin), responseStart: Math.floor(read(0, 'responseStart')),
    responseEnd: Math.floor(read(0, 'responseEnd')), domLoading: Date.now(), domInteractive: 0,
    domContentLoadedEventStart: 0, domContentLoadedEventEnd: 0, domComplete: 0, loadEventStart: 0, loadEventEnd: 0,
  }
  function entry(name, entryType, startTime, duration) {
    const item = { name: String(name), entryType, startTime, duration }
    if (entries.length === 256) entries.shift()
    entries.push(item)
    return item
  }
  function markTime(mark, fallback) {
    if (mark == null) return fallback
    if (typeof mark === 'number') return mark
    if (Object.hasOwn(timing, mark) && timing[mark]) return timing[mark] - timing.navigationStart
    const found = entries.findLast(e => e.entryType === 'mark' && e.name === mark)
    if (!found) throw new Error('Unknown performance mark')
    return found.startTime
  }
  function clear(type, name) {
    for (let i = entries.length - 1; i >= 0; i--) {
      const e = entries[i]
      if (e.entryType === type && (name === undefined || e.name === name)) entries.splice(i, 1)
    }
  }
  globalThis.performance = {
    timing,
    navigation: { type: 0, redirectCount: read(0, 'redirectCount') },
    mark(name, options) { return entry(name, 'mark', options?.startTime ?? this.now(), 0) },
    measure(name, start, end) {
      const from = markTime(typeof start === 'object' ? start.start : start, 0)
      return entry(name, 'measure', from, markTime(typeof start === 'object' ? start.end : end, this.now()) - from)
    },
    getEntries() { return entries.slice() },
    getEntriesByName(name, type) { return entries.filter(e => e.name === name && (!type || e.entryType === type)) },
    getEntriesByType(type) { return entries.filter(e => e.entryType === type) },
    clearMarks(name) { clear('mark', name) },
    clearMeasures(name) { clear('measure', name) },
    get timeOrigin() { return timeOrigin },
    now() { return read(0, 'now') },
  }
  const userAgent = read(0, 'userAgent')
  const platform = userAgent.includes('Macintosh') ? 'MacIntel' : userAgent.includes('Windows') ? 'Win32' : 'Linux x86_64'
  const language = read(0, 'language')
  Object.defineProperty(globalThis, 'navigator', { value: {
    get userAgent() { return userAgent }, platform, appName: 'Netscape', appVersion: userAgent.replace(/^Mozilla\//, ''),
    language, languages: [language], vendor: '', maxTouchPoints: 0, onLine: true,
  } })
  for (const name of ['load', 'resize', 'scroll', 'error', 'message', 'popstate', 'hashchange', 'unload']) globalThis['on' + name] = null
  for (const object of [doc, globalThis]) {
    Object.defineProperty(object, 'location', { get: () => location, set: value => location.assign(value) })
  }
  globalThis.self = globalThis.parent = globalThis.top = globalThis
  // Keep structured data, including cycles, in this document's realm.
  const states = [null]
  let state = null
  function changeState(next, url, replace) {
    const clone = structuredClone(next)
    try { historyChange(url == null || url === '' ? location.href : String(url), replace) }
    catch { throw new DOMException('Invalid history URL', 'SecurityError') }
    const key = read(0, 'historyState')
    if (!key) return
    states[key] = clone
    if (!replace) states.length = key + 1
    state = structuredClone(clone)
  }
  globalThis.history = {
    get state() { return read(0, 'historyState') ? state : null },
    get length() { return read(0, 'historyLength') },
    scrollRestoration: 'auto',
    back() { bridge.go(-1) },
    forward() { bridge.go(1) },
    go(delta = 0) { delta |= 0; if (delta) bridge.go(delta); else location.reload() },
    pushState(next, _title, url) { changeState(next, url, 0) },
    replaceState(next, _title, url) { changeState(next, url, 1) },
  }
  function schedule(repeat, fn, delay = 0, ...args) {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    const id = nextTimer++
    const ms = Math.max(0, Number(delay) || 0)
    if (timer(id, ms)) callbacks.set(id, () => {
      if (!repeat || !timer(id, ms)) callbacks.delete(id)
      fn.apply(globalThis, args)
    })
    return id
  }
  globalThis.setTimeout = schedule.bind(null, false)
  globalThis.setInterval = schedule.bind(null, true)
  globalThis.clearInterval = globalThis.clearTimeout = id => {
    callbacks.delete(Number(id))
    timer(Number(id), -1)
  }

  globalThis.requestIdleCallback = (fn, options = {}) => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    const timeout = performance.now() + (options.timeout ?? Infinity)
    return setTimeout(() => {
      const start = performance.now()
      fn({ didTimeout: start >= timeout, timeRemaining: () => Math.max(0, 12 - (performance.now() - start)) })
    }, Math.min(16, options.timeout ?? 16))
  }
  globalThis.cancelIdleCallback = clearTimeout

  // Polyfills may wrap Promise.prototype.then using queueMicrotask itself.
  const enqueue = Promise.prototype.then.bind(Promise.resolve())
  globalThis.queueMicrotask = fn => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    enqueue(() => { try { fn() } catch (error) { report(String(error)) } })
  }

  for (const install of extensions) install(bridge, ids)

  // next() is called from Node. Only external event dispatch yields between listeners.
  function* task(id, type, payload, bytes) {
    if (type === 'timer') {
      callbacks.get(id)?.()
    } else if (type === 'fetch') settle(id, payload, bytes)
    else if (type === 'module') imported(id, payload)
    else if (type === 'animation') yield* geometry.frame(payload)
    else if (type === 'observers') yield* geometry.notify()
    else {
      if (type === 'resize') geometry.mediaChanged()
      if (type === 'popstate') state = structuredClone(states[read(0, 'historyState')])
      if (type === 'DOMContentLoaded') timing.domInteractive = timing.domContentLoadedEventStart = Date.now()
      if (type === 'load' && id === -1) timing.domComplete = timing.loadEventStart = Date.now()
      const canceled = yield* start(id, type, payload)
      if (type === 'DOMContentLoaded') timing.domContentLoadedEventEnd = Date.now()
      if (type === 'load' && id === -1) timing.loadEventEnd = Date.now()
      return canceled
    }
  }

  return (id, type, payload, bytes) => {
    const work = task(id, type, payload, bytes)
    return () => {
      const step = work.next()
      return step.done ? Number(!!step.value) : -1
    }
  }
})
