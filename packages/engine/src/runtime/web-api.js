// This file is evaluated inside QuickJS. Node objects never become page globals.
((bridge, createEvents, installNetwork, installGeometry) => {
  const { find, read, write, mutate, encode, timer, history: historyChange, navigate, reload: reloadPage, report } = bridge
  const ids = new WeakMap()
  const nodes = (selector, root) => JSON.parse(find(String(selector), 2, root)).map(wrap)
  const content = value => ids.get(value) ?? String(value)
  const dataKey = key => 'data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const wrappers = new Map()
  const { attach: events, start } = createEvents(wrap, bridge)
  const geometry = installGeometry(ids, bridge)
  const settle = installNetwork(bridge)
  const callbacks = new Map()
  let nextTimer = 1

  function wrap(id) {
    if (!id) return null
    if (wrappers.has(id)) return wrappers.get(id)
    const get = name => read(id, name)
    const set = (name, value) => write(id, name, String(value ?? ''))
    const classes = () => new Set(get('class').split(/\s+/).filter(Boolean))
    function changeClass(name, present) {
      const list = classes()
      if (present) list.add(name)
      else list.delete(name)
      set('class', [...list].join(' '))
      return present
    }
    const property = key => 'style.' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
    const node = events({
      get parentElement() { return wrap(get('parent')) },
      get parentNode() { return this.parentElement ?? (this === doc.documentElement ? doc : null) },
      get tagName() { return get('tagName') },
      get id() { return get('id') },
      set id(value) { set('id', value) },
      get textContent() { return get('textContent') },
      set textContent(value) { set('textContent', value) },
      get innerText() { return get('textContent') },
      set innerText(value) { set('textContent', value) },
      get name() { return get('name') },
      set name(value) { set('name', value) },
      get value() { return get('value') },
      set value(value) { set('value', value) },
      get hidden() { return !!get('hidden') },
      set hidden(value) { set('hidden', value ? 'hidden' : '') },
      get className() { return get('class') },
      set className(value) { set('class', value) },
      classList: {
        contains: name => classes().has(name),
        add(...names) { for (const name of names) changeClass(name, true) },
        remove(...names) { for (const name of names) changeClass(name, false) },
        toggle(name, force) { return changeClass(name, force === undefined ? !classes().has(name) : !!force) },
      },
      style: new Proxy({}, {
        get: (_, key) => get(property(key)),
        set: (_, key, value) => { set(property(key), value); return true },
      }),
      querySelector: name => wrap(find(String(name), 0, id)),
      querySelectorAll: name => nodes(name, id),
      cloneNode: deep => wrap(mutate('clone', id, Number(!!deep))),
      append(...items) { for (const item of items) mutate('append', id, content(item)) },
      appendChild(item) { this.append(item); return item },
      before(...items) { for (const item of items) mutate('before', id, content(item)) },
      dataset: new Proxy({}, {
        get: (_, key) => read(id, 'attr.' + dataKey(key)) ?? undefined,
        set: (_, key, value) => { set(dataKey(key), value); return true },
        deleteProperty: (_, key) => { set('remove.' + dataKey(key), ''); return true },
      }),
      get src() { return get('src') },
      set src(value) { set('src', value) },
      get alt() { return get('alt') },
      set alt(value) { set('alt', value) },
      get type() { return get('type') },
      set type(value) { set('type', value) },
      getAttribute: name => read(id, 'attr.' + String(name)),
      hasAttribute: name => read(id, 'attr.' + String(name)) !== null,
      removeAttribute: name => set('remove.' + String(name), ''),
      setAttribute: (name, value) => set(String(name), value),
    }, id)
    if (node.tagName === 'VIDEO' || node.tagName === 'AUDIO') {
      node.paused = true
      node.pause = () => { node.paused = true }
      node.play = () => Promise.reject(new Error('Media playback is not supported'))
    }
    geometry.attach(node, id)
    ids.set(node, id)
    wrappers.set(id, node)
    return node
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
    Object.defineProperty(location, name, { get: () => read(0, name) })
  }
  const query = name => wrap(find(String(name), 0))
  const doc = events({
    getElementById: name => wrap(find(String(name), 1)),
    querySelector: query,
    querySelectorAll: name => nodes(name, 0),
    createElement: tag => wrap(mutate('create', 0, String(tag))),
    createTextNode: value => ({ textContent: String(value), toString() { return this.textContent } }),
    body: query('body'),
    documentElement: query('html'),
    get title() { return read(0, 'title') },
    set title(value) { write(0, 'title', String(value)) },
    readyState: 'loading',
  }, 0)

  globalThis.TextEncoder = class TextEncoder {
    get encoding() { return 'utf-8' }
    encode(value = '') { return new Uint8Array(encode(String(value))) }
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
  globalThis.performance = {
    get timeOrigin() { return timeOrigin },
    now() { return read(0, 'now') },
  }
  const userAgent = read(0, 'userAgent')
  Object.defineProperty(globalThis, 'navigator', { value: { get userAgent() { return userAgent } } })
  for (const object of [doc, globalThis]) {
    Object.defineProperty(object, 'location', { get: () => location, set: value => location.assign(value) })
  }
  events(globalThis, -1)
  globalThis.history = {
    pushState(_state, _title, url) { if (url != null) historyChange(String(url), 0) },
    replaceState(_state, _title, url) { if (url != null) historyChange(String(url), 1) },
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

  const resolved = Promise.resolve()
  globalThis.queueMicrotask = fn => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    resolved.then(() => { try { fn() } catch (error) { report(String(error)) } })
  }

  // next() is called from Node. Only external event dispatch yields between listeners.
  function* task(id, type, payload) {
    if (type === 'timer') {
      callbacks.get(id)?.()
    } else if (type === 'fetch') settle(id, payload)
    else if (type === 'animation') yield* geometry.frame(payload)
    else if (type === 'observers') yield* geometry.notify()
    else return yield* start(id, type)
  }

  return (id, type, payload) => {
    const work = task(id, type, payload)
    return () => {
      const step = work.next()
      return step.done ? Number(!!step.value) : -1
    }
  }
})
