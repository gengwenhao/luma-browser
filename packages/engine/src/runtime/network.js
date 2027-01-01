// Promise jobs, callback references and response objects never leave the guest.
(({ request, url, params }, installBody, privateSlot, clock, abortStep) => {
  const pending = new Map()
  let nextId = 1

  const queries = privateSlot()
  const usv = value => (`${value}`).toWellFormed()
  function argument(count, required = 1) {
    if (count < required) throw new TypeError('Missing required argument')
  }

  class URLSearchParams {
    constructor(input = '') {
      let list
      if (input === null || input === '') list = []
      else if (typeof input !== 'object' && typeof input !== 'function') list = JSON.parse(params(JSON.stringify(usv(input)), 0))
      else if (input[Symbol.iterator] == null) {
        const record = new Map()
        for (const key of Object.keys(input)) record.set(usv(key), usv(input[key]))
        list = [...record]
      } else {
        list = []
        for (const pair of input) {
          if (!pair || typeof pair !== 'object' || !pair[Symbol.iterator]) throw new TypeError('Expected a pair')
          const values = [...pair]
          if (values.length !== 2) throw new TypeError('Expected a key and a value')
          list.push(values.map(usv))
        }
      }
      queries.set(this, { list })
    }
    get size() { return queries.get(this).list.length }
    get(name) {
      argument(arguments.length)
      const key = usv(name)
      return queries.get(this).list.find(([k]) => k === key)?.[1] ?? null
    }
    getAll(name) {
      argument(arguments.length)
      const key = usv(name)
      return queries.get(this).list.filter(([k]) => k === key).map(([, value]) => value)
    }
    has(name, value = undefined) {
      argument(arguments.length)
      const key = usv(name), match = value === undefined ? undefined : usv(value)
      return queries.get(this).list.some(([k, v]) => k === key && (match === undefined || v === match))
    }
    set(name, value) {
      argument(arguments.length, 2)
      const key = usv(name), text = usv(value), query = queries.get(this)
      const index = query.list.findIndex(([k]) => k === key)
      query.list = query.list.filter(([k]) => k !== key)
      query.list.splice(index < 0 ? query.list.length : index, 0, [key, text])
      query.changed?.()
    }
    append(key, value) {
      argument(arguments.length, 2)
      const query = queries.get(this)
      query.list.push([usv(key), usv(value)])
      query.changed?.()
    }
    delete(name, value = undefined) {
      argument(arguments.length)
      const key = usv(name), match = value === undefined ? undefined : usv(value), query = queries.get(this)
      query.list = query.list.filter(([k, v]) => k !== key || match !== undefined && v !== match)
      query.changed?.()
    }
    sort() {
      const query = queries.get(this)
      query.list.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)
      query.changed?.()
    }
    // Web IDL iterators follow the current list, including changes to the owning URL.
    *entries() {
      const query = queries.get(this)
      for (let i = 0; i < query.list.length; i++) yield [...query.list[i]]
    }
    *keys() { for (const [key] of this.entries()) yield key }
    *values() { for (const [, value] of this.entries()) yield value }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) {
      if (typeof fn !== 'function') throw new TypeError('Expected a callback')
      for (const [key, value] of this.entries()) fn.call(self, value, key, this)
    }
    toString() { return params(JSON.stringify(queries.get(this).list), 1) }
  }

  const urlStates = privateSlot()
  class URL {
    static canParse(input, base = undefined) { return URL.parse(...arguments) !== null }
    static parse(input, base = undefined) {
      argument(arguments.length)
      const text = usv(input), parent = base === undefined ? undefined : usv(base)
      try { return new URL(text, parent) } catch { return null }
    }
    constructor(input, base = undefined) {
      argument(arguments.length)
      const text = usv(input), parent = base === undefined ? undefined : usv(base)
      let fields
      try { fields = JSON.parse(url(JSON.stringify([text, parent]))) }
      catch { throw new TypeError('Invalid URL') }
      urlStates.set(this, { fields })
    }
    // Most URL reads only need href or origin. Materialize the live query
    // list once, on first access, with the current URL rather than the original.
    get searchParams() {
      const state = urlStates.get(this)
      if (state.query) return state.query
      const query = state.query = new URLSearchParams(state.fields.search)
      queries.get(query).changed = () => {
        state.fields = JSON.parse(url(JSON.stringify([state.fields.href, null, 'search', query.toString()])))
      }
      return query
    }
    toString() { return this.href }
    toJSON() { return this.href }
  }
  for (const key of ['href', 'origin', 'host', 'hostname', 'protocol', 'port', 'pathname', 'search', 'hash', 'username', 'password']) {
    Object.defineProperty(URL.prototype, key, {
      configurable: true, enumerable: true,
      get() { return urlStates.get(this).fields[key] },
      set: key === 'origin' ? undefined : function(value) {
        const state = urlStates.get(this), { href } = state.fields
        const text = usv(value)
        try { state.fields = JSON.parse(url(JSON.stringify([href, null, key, text]))) }
        catch { throw new TypeError('Invalid URL') }
        if (state.query && (key === 'search' || key === 'href')) queries.get(state.query).list = JSON.parse(params(JSON.stringify(state.fields.search), 0))
      },
    })
  }
  for (const type of [URL, URLSearchParams]) Object.defineProperty(type.prototype, Symbol.toStringTag, { value: type.name, configurable: true })

  class Headers {
    constructor(entries = []) {
      this.valuesByName = new Map()
      for (const [key, value] of entries[Symbol.iterator] ? entries : Object.entries(entries)) this.append(key, value)
    }
    set(key, value) {
      key = String(key).toLowerCase()
      value = String(value).trim()
      if (!/^[\w!#$%&'*+.^|~\x60-]+$/.test(key) || /[\0\r\n]/.test(value)) throw new TypeError('Invalid header')
      this.valuesByName.set(key, value)
    }
    append(key, value) { this.set(key, this.has(key) ? this.get(key) + ', ' + value : value) }
    delete(key) { this.valuesByName.delete(String(key).toLowerCase()) }
    keys() { return this.valuesByName.keys() }
    values() { return this.valuesByName.values() }
    get(key) { return this.valuesByName.get(String(key).toLowerCase()) ?? null }
    has(key) { return this.get(key) !== null }
    entries() { return this.valuesByName.entries() }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) { this.valuesByName.forEach((value, key) => fn.call(self, value, key, this)) }
  }
  Object.assign(globalThis, { Headers, URL, URLSearchParams })
  const { Body, take, copy, urls, bytes } = installBody()

  class Response extends Body {
    constructor(body = null, init = {}) {
      super(body, init.headers)
      this.url = init.url ?? ''
      this.status = init.status ?? 200
      this.statusText = init.statusText ?? ''
      this.ok = this.status >= 200 && this.status < 300
      this.redirected = init.redirected ?? false
      this.type = init.type ?? 'default'
      if (this.type === 'default' && (this.status < 200 || this.status > 599)) throw new RangeError('Invalid status')
      if (body != null && [204, 205, 304].includes(this.status)) throw new TypeError('Unexpected response body')
    }
    static json(data, init = {}) {
      const text = JSON.stringify(data)
      if (text === undefined) throw new TypeError('Invalid JSON')
      const headers = new Headers(init.headers)
      if (!headers.has('content-type')) headers.set('content-type', 'application/json')
      return new Response(text, { ...init, headers })
    }
    static error() { return new Response(null, { status: 0, type: 'error' }) }
    static redirect(url, status = 302) {
      if (![301, 302, 303, 307, 308].includes(status)) throw new RangeError('Invalid status')
      return new Response(null, { status, headers: { location: new URL(url, location.href).href } })
    }
    clone() { return new Response(copy(this), this) }
  }
  class Request extends Body {
    #signal
    get signal() { return this.#signal }
    constructor(input, options = {}) {
      const source = input instanceof Request ? input : null
      const body = options.body ?? (source && copy(source))
      super(body, options.headers ?? source?.headers)
      const target = new URL(source?.url ?? input, location.href)
      if (target.username || target.password) throw new TypeError('Invalid URL')
      this.url = target.href
      this.mode = options.mode ?? source?.mode ?? 'cors'
      if (!['cors', 'same-origin', 'no-cors'].includes(this.mode)) throw new TypeError('Unsupported mode')
      const method = String(options.method ?? source?.method ?? 'GET')
      if (!/^[!#$%&'*+.^_\x60|~\w-]+$/.test(method) || /^(CONNECT|TRACE|TRACK)$/i.test(method)) {
        throw new TypeError('Invalid HTTP method')
      }
      this.method = /^(DELETE|GET|HEAD|OPTIONS|POST|PUT)$/i.test(method) ? method.toUpperCase() : method
      this.redirect = String(options.redirect === undefined ? source?.redirect ?? 'follow' : options.redirect)
      if (!['follow', 'error', 'manual'].includes(this.redirect)) throw new TypeError('Invalid redirect mode')
      const signal = options.signal === undefined ? source?.signal : options.signal
      this.#signal = AbortSignal.any(signal == null ? [] : [signal])
      this.credentials = options.credentials ?? source?.credentials ?? 'omit'
      if (!['omit', 'same-origin', 'include'].includes(this.credentials)) throw new TypeError('Unsupported credentials')
      if (this.mode === 'no-cors' && !['GET', 'HEAD', 'POST'].includes(this.method)) throw new TypeError('Unsupported method')
      if (body != null && ['GET', 'HEAD'].includes(this.method)) throw new TypeError('Invalid request body')
    }
    clone() { return new Request(this) }
  }
  function load(input, options = {}, initiator = 'fetch') {
    const start = clock.now()
    return new Promise((resolve, reject) => {
      const req = new Request(input, options)
      const { url, method, signal, redirect, headers } = req
      // Constructing a Request does not authorize network I/O.
      if (!['GET', 'HEAD', 'POST'].includes(method)) throw new TypeError('Unsupported request')
      if (req.mode !== 'cors' && new URL(url).origin !== location.origin) throw new TypeError('Unsupported cross-origin mode')
      signal.throwIfAborted()
      const body = take(req)
      if (method === 'POST' && !body) throw new TypeError('Unsupported request')
      if (body && input instanceof Request && options.body == null) take(input)
      if (url.startsWith('blob:')) {
        const blob = urls.get(url.split('#')[0])
        if (!blob || method !== 'GET') throw new TypeError('Invalid object URL')
        return resolve(new Response(blob, { url, type: 'basic', headers: { 'content-length': blob.size } }))
      }
      const id = nextId++
      function abort() {
        if (!pending.delete(id)) return
        request(id, '', 'abort', redirect)
        reject(signal.reason)
      }
      const cleanup = abortStep(signal, abort)
      try {
        request(id, url, method, redirect, JSON.stringify([...headers]), Number(req.credentials === 'include'), ...(body ? [body] : []))
        pending.set(id, { resolve, reject, url, start, initiator, cleanup })
      } catch {
        cleanup()
        reject(new TypeError('Failed to fetch'))
      }
    })
  }
  function fetch(input, options) { return load(input, options) }
  Object.assign(globalThis, { fetch, Request, Response })
  function settle(id, payload, bytes) {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    entry.cleanup()
    clock.resource(entry.url, entry.initiator, entry.start)
    if (!payload) return entry.reject(new TypeError('Failed to fetch'))
    const response = JSON.parse(payload)
    entry.resolve(new Response(bytes ?? response.body, response))
  }
  return { settle, bytes, xhr: (input, options) => load(input, options, 'xmlhttprequest') }
})
