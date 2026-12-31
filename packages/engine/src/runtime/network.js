// Promise jobs, callback references and response objects never leave the guest.
(({ request, url, params }) => {
  const pending = new Map()
  let nextId = 1

  class URLSearchParams {
    constructor(input = '') {
      if (typeof input === 'string') this.list = JSON.parse(params(input, 0))
      else {
        const entries = input[Symbol.iterator] ? [...input] : Object.entries(input)
        this.list = entries.map(pair => {
          if (pair.length !== 2) throw new TypeError('Expected a key and a value')
          return [String(pair[0]), String(pair[1])]
        })
      }
    }
    get size() { return this.list.length }
    get(key) { return this.getAll(key)[0] ?? null }
    getAll(key) { return this.list.filter(([k]) => k === String(key)).map(([, value]) => value) }
    has(key) { return this.get(key) !== null }
    set(key, value) {
      const index = this.list.findIndex(([k]) => k === String(key))
      this.list = this.list.filter(([k]) => k !== String(key))
      this.list.splice(index < 0 ? this.list.length : index, 0, [String(key), String(value)])
      this.changed?.()
    }
    append(key, value) { this.list.push([String(key), String(value)]); this.changed?.() }
    delete(key) { this.list = this.list.filter(([k]) => k !== String(key)); this.changed?.() }
    *entries() { for (const [key, value] of this.list) yield [key, value] }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) { for (const [key, value] of this.list) fn.call(self, value, key, this) }
    toString() { return params(JSON.stringify(this.list), 1) }
  }

  class URL {
    constructor(input, base) {
      let fields
      try { fields = JSON.parse(base === undefined ? url(String(input)) : url(String(input), String(base))) }
      catch { throw new TypeError('Invalid URL') }
      const query = new URLSearchParams(fields.search)
      Object.defineProperty(this, 'searchParams', { value: query })
      for (const key of Object.keys(fields)) {
        Object.defineProperty(this, key, {
          get() { return fields[key] },
          set: key === 'origin' ? undefined : value => {
            fields = JSON.parse(url(fields.href, fields.href, key, String(value)))
            if (key === 'search' || key === 'href') query.list = JSON.parse(params(fields.search, 0))
          },
        })
      }
      query.changed = () => { this.search = query.toString() }
    }
    toString() { return this.href }
    toJSON() { return this.href }
  }

  class AbortSignal {
    constructor() { this.aborted = false; this.listeners = new Set() }
    addEventListener(type, listener) { if (type === 'abort') this.listeners.add(listener) }
    removeEventListener(type, listener) { if (type === 'abort') this.listeners.delete(listener) }
    throwIfAborted() { if (this.aborted) throw this.reason }
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal() }
    abort(reason = Object.assign(new Error('Aborted'), { name: 'AbortError' })) {
      const signal = this.signal
      if (signal.aborted) return
      signal.aborted = true
      signal.reason = reason
      for (const fn of signal.listeners) fn.call(signal, new Event('abort'))
      signal.listeners.clear()
    }
  }
  class Headers {
    constructor(entries = []) {
      this.valuesByName = new Map()
      for (const [key, value] of Array.isArray(entries) ? entries : Object.entries(entries)) {
        this.valuesByName.set(String(key).toLowerCase(), String(value))
      }
    }
    get(key) { return this.valuesByName.get(String(key).toLowerCase()) ?? null }
    has(key) { return this.get(key) !== null }
    entries() { return this.valuesByName.entries() }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) { this.valuesByName.forEach((value, key) => fn.call(self, value, key, this)) }
  }
  class Response {
    #text
    constructor(body, init = {}) {
      this.#text = body == null ? '' : String(body)
      this.url = init.url ?? ''
      this.status = init.status ?? 200
      this.statusText = init.statusText ?? ''
      this.ok = this.status >= 200 && this.status < 300
      this.headers = new Headers(init.headers)
      this.bodyUsed = false
      this.redirected = false
      this.type = 'basic'
    }
    async text() {
      if (this.bodyUsed) throw new TypeError('Body already read')
      this.bodyUsed = true
      return this.#text
    }
    async json() { return JSON.parse(await this.text()) }
    clone() {
      if (this.bodyUsed) throw new TypeError('Body already read')
      return new Response(this.#text, { ...this, headers: [...this.headers] })
    }
  }
  class Request {
    constructor(input, options = {}) {
      const source = input instanceof Request ? input : null
      this.url = new URL(source?.url ?? input, location.href).href
      this.method = String(options.method ?? source?.method ?? 'GET').toUpperCase()
      this.signal = options.signal ?? source?.signal ?? new AbortController().signal
      if (options.body != null || options.headers || options.credentials === 'include' || !['GET', 'HEAD'].includes(this.method)) {
        throw new TypeError('Only anonymous GET and HEAD requests are supported')
      }
    }
    clone() { return new Request(this) }
  }
  function fetch(input, options = {}) {
    return new Promise((resolve, reject) => {
      const { url, method, signal } = new Request(input, options)
      signal?.throwIfAborted()
      const id = nextId++
      function abort() {
        if (!pending.delete(id)) return
        request(id, '', 'abort')
        reject(signal.reason)
      }
      signal?.addEventListener('abort', abort)
      try {
        request(id, url, method)
        pending.set(id, { resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) })
      } catch {
        signal?.removeEventListener('abort', abort)
        reject(new TypeError('Failed to fetch'))
      }
    })
  }
  Object.assign(globalThis, { fetch, Request, Headers, Response, AbortController, AbortSignal, URL, URLSearchParams })
  return (id, payload) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    entry.cleanup()
    if (!payload) return entry.reject(new TypeError('Failed to fetch'))
    const response = JSON.parse(payload)
    entry.resolve(new Response(response.body, response))
  }
})
