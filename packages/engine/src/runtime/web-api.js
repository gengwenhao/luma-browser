// This file is evaluated inside QuickJS. Node objects never become page globals.
((bridge, createEvents, installNetwork, installGeometry, installDOM, installMutations, createComponents, installBody, installModules, installTraversal, installAttributes, htmlElements, installFiles, installTiming, installFonts, installAnimations, keyframes, installDatabase, recordCodec, installMatrix, ...extensions) => {
  const { read, timer, history: historyChange, reload: reloadPage, report } = bridge
  // QuickJS can retain a WeakMap entry when its value refers back to the key
  // (for example element -> classList -> element). Keep such state on its
  // owner. Returning the owner from the base constructor also works for proxies.
  class Owner { constructor(object) { return object } }
  function privateSlot() {
    return class extends Owner {
      #value
      static get(key) { return key !== null && key !== undefined && #value in key ? key.#value : undefined }
      static has(key) { return this.get(key) !== undefined }
      static set(key, value) {
        if (!(#value in key)) new this(key)
        key.#value = value
      }
      static delete(key) { if (#value in key) key.#value = undefined }
    }
  }
  const shapes = installMatrix(bridge, privateSlot)
  const { doc, start, geometry, ids, parsed, retained, events, fileList } = installDOM(bridge, createEvents, installGeometry, installMutations, createComponents, installTraversal, installAttributes, htmlElements, installFiles, privateSlot)
  const clock = installTiming(bridge, privateSlot)
  const { timing } = clock
  clock.collect()
  const { settle, bytes, xhr } = installNetwork(bridge, installBody, privateSlot, clock, events.abortStep)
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
  const exceptionNames = ['', 'IndexSizeError', 'DOMStringSizeError', 'HierarchyRequestError', 'WrongDocumentError',
    'InvalidCharacterError', 'NoDataAllowedError', 'NoModificationAllowedError', 'NotFoundError', 'NotSupportedError',
    'InUseAttributeError', 'InvalidStateError', 'SyntaxError', 'InvalidModificationError', 'NamespaceError',
    'InvalidAccessError', 'ValidationError', 'TypeMismatchError', 'SecurityError', 'NetworkError', 'AbortError',
    'URLMismatchError', 'QuotaExceededError', 'TimeoutError', 'InvalidNodeTypeError', 'DataCloneError']
  globalThis.DOMException = class DOMException extends Error {
    #name
    constructor(message = '', name = 'Error') { super(message); this.#name = String(name) }
    get name() { return this.#name }
    get code() { return Math.max(0, exceptionNames.indexOf(this.#name)) }
  }
  for (const prop of ['name', 'code']) Object.defineProperty(DOMException.prototype, prop, { enumerable: true })
  const exceptionConstants = ['', 'INDEX_SIZE', 'DOMSTRING_SIZE', 'HIERARCHY_REQUEST', 'WRONG_DOCUMENT', 'INVALID_CHARACTER',
    'NO_DATA_ALLOWED', 'NO_MODIFICATION_ALLOWED', 'NOT_FOUND', 'NOT_SUPPORTED', 'INUSE_ATTRIBUTE', 'INVALID_STATE',
    'SYNTAX', 'INVALID_MODIFICATION', 'NAMESPACE', 'INVALID_ACCESS', 'VALIDATION', 'TYPE_MISMATCH', 'SECURITY', 'NETWORK',
    'ABORT', 'URL_MISMATCH', 'QUOTA_EXCEEDED', 'TIMEOUT', 'INVALID_NODE_TYPE', 'DATA_CLONE']
  for (const [code, name] of exceptionConstants.entries()) {
    if (!code) continue
    const key = name + '_ERR'
    const descriptor = { value: code, enumerable: true }
    Object.defineProperty(DOMException, key, descriptor)
    Object.defineProperty(DOMException.prototype, key, descriptor)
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
    if (arguments.length < 2) throw new TypeError('Missing timer handler')
    // Coerce at registration. String handlers run later as classic scripts
    // in this page's QuickJS realm, with no access to the caller's locals.
    const source = typeof fn === 'function' ? null : JSON.stringify(`${fn}`)
    const id = nextTimer++
    const ms = Math.max(0, Number(delay) | 0)
    if (timer(id, ms)) callbacks.set(id, () => {
      if (!repeat || !timer(id, ms)) callbacks.delete(id)
      if (source === null) Reflect.apply(fn, globalThis, args)
      else bridge.timerScript(source)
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

  // A polyfill can wrap then or replace Promise.prototype.constructor.
  // Keep this private job source on the intrinsic species so producing the
  // throwaway result of then() cannot schedule another polyfill microtask.
  const jobs = Promise.resolve()
  Object.defineProperty(jobs, 'constructor', { value: undefined })
  const enqueue = Promise.prototype.then.bind(jobs)
  globalThis.queueMicrotask = fn => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    enqueue(() => { try { fn() } catch (error) { report(String(error)) } })
  }

  const font = installFonts(bridge)
  for (const install of extensions) install(bridge, ids, privateSlot, shapes, fileList, xhr)
  const database = installDatabase(bridge, events, privateSlot, recordCodec, bytes, shapes, fileList)
  const animate = installAnimations(bridge, ids, keyframes, privateSlot)

  // next() is called from Node. Only external event dispatch yields between listeners.
  function* task(id, type, payload, bytes) {
    if (type === 'timer') {
      callbacks.get(id)?.()
    } else if (type === 'parsed') parsed(payload)
    else if (type === 'database') return yield* database(id, JSON.parse(payload))
    else if (type === 'font') font(id, payload)
    else if (type === 'fetch') settle(id, payload, bytes)
    else if (type === 'module') { clock.collect(); imported(id, payload) }
    else if (type === 'paint') clock.paint(!!id)
    else if (type === 'animation') yield* geometry.frame(payload, animate)
    else if (type === 'observers') yield* geometry.notify()
    else if (type === 'intersections') yield* geometry.intersections()
    else {
      if (type === 'resize') geometry.mediaChanged()
      if (type === 'popstate') state = structuredClone(states[read(0, 'historyState')])
      if (type === 'DOMContentLoaded') timing.domInteractive = timing.domContentLoadedEventStart = Date.now()
      if (type === 'load' && id === -1) timing.domComplete = timing.loadEventStart = Date.now()
      if (type === 'load' || type === 'error') {
        if (!payload) clock.collect()
        const { resource } = payload ? JSON.parse(payload) : {}
        if (resource) { clock.resource(...resource); payload = undefined }
      }
      const canceled = yield* start(id, type, payload)
      if (type === 'resize' && id === -1) visualViewport.dispatchEvent(new Event('resize'))
      if (type === 'DOMContentLoaded') timing.domContentLoadedEventEnd = Date.now()
      if (type === 'load' && id === -1) clock.loaded()
      return canceled
    }
  }

  function dispatch(id, type, payload, bytes) {
    const work = task(id, type, payload, bytes)
    return () => {
      const step = work.next()
      return step.done ? Number(!!step.value) : -1
    }
  }
  return Object.assign(dispatch, { retained })
})
