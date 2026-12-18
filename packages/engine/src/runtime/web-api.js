// This file is evaluated inside QuickJS. Node objects never become page globals.
((find, read, write, mutate, encode, timer, historyChange, navigate, reloadPage) => {
  const ids = new WeakMap()
  const nodes = (selector, root) => JSON.parse(find(String(selector), 2, root)).map(wrap)
  const content = value => ids.get(value) ?? String(value)
  const dataKey = key => 'data-' + String(key).replace(/[A-Z]/g, c => '-' + c.toLowerCase())
  const wrappers = new Map()
  const listeners = new Map()
  const callbacks = new Map()
  let nextTimer = 1

  function events(object, id) {
    const types = new Map()
    listeners.set(id, types)
    object.addEventListener = function (type, fn) {
      if (typeof fn !== 'function') return
      if (!types.has(type)) types.set(type, new Set())
      types.get(type).add(fn)
    }
    object.removeEventListener = (type, fn) => types.get(type)?.delete(fn)
    return object
  }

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
  globalThis.setTimeout = (fn, delay = 0, ...args) => {
    if (typeof fn !== 'function') throw new TypeError('Expected a callback')
    const id = nextTimer++
    if (timer(id, Math.max(0, Number(delay) || 0))) callbacks.set(id, () => fn(...args))
    return id
  }
  globalThis.clearTimeout = id => {
    callbacks.delete(Number(id))
    timer(Number(id), -1)
  }

  return function dispatch(id, type) {
    if (type === 'timer') {
      const fn = callbacks.get(id)
      callbacks.delete(id)
      fn?.()
      return 0
    }
    if (type === 'DOMContentLoaded') doc.readyState = 'interactive'
    if (type === 'load') doc.readyState = 'complete'
    const target = id === 0 ? doc : id === -1 ? globalThis : wrap(id)
    const event = { type, target, currentTarget: target, defaultPrevented: false,
      preventDefault() { this.defaultPrevented = true } }
    const handlers = listeners.get(id)?.get(type)
    if (handlers) for (const fn of [...handlers]) fn.call(target, event)
    if (typeof target['on' + type] === 'function') target['on' + type](event)
    return Number(event.defaultPrevented)
  }
})
