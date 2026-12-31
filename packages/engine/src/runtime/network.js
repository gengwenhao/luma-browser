// Promise jobs, callback references and response objects never leave the guest.
(({ request, url, params }, installBody) => {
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
    sort() { this.list.sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0); this.changed?.() }
    *keys() { for (const [key] of this.list) yield key }
    *values() { for (const [, value] of this.list) yield value }
    *entries() { for (const [key, value] of this.list) yield [key, value] }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) { for (const [key, value] of this.list) fn.call(self, value, key, this) }
    toString() { return params(JSON.stringify(this.list), 1) }
  }

  class URL {
    static canParse(input, base) { return URL.parse(input, base) !== null }
    static parse(input, base) { try { return new URL(input, base) } catch { return null } }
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

  class AbortSignal extends EventTarget {
    aborted = false
    static abort(reason) { const controller = new AbortController(); controller.abort(reason); return controller.signal }
    static timeout(ms) {
      const controller = new AbortController()
      setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), ms)
      return controller.signal
    }
    static any(signals) {
      const controller = new AbortController()
      for (const signal of signals) {
        if (signal.aborted) { controller.abort(signal.reason); break }
        signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true })
      }
      return controller.signal
    }
    throwIfAborted() { if (this.aborted) throw this.reason }
  }
  class AbortController {
    constructor() { this.signal = new AbortSignal() }
    abort(reason = Object.assign(new Error('Aborted'), { name: 'AbortError' })) {
      const signal = this.signal
      if (signal.aborted) return
      signal.aborted = true
      signal.reason = reason
      signal.dispatchEvent(new Event('abort'))
    }
  }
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
  const { Body, take, copy, urls } = installBody()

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
    constructor(input, options = {}) {
      const source = input instanceof Request ? input : null
      const body = options.body ?? (source && copy(source))
      super(body, options.headers ?? source?.headers)
      const target = new URL(source?.url ?? input, location.href)
      if (target.username || target.password) throw new TypeError('Invalid URL')
      this.url = target.href
      this.method = String(options.method ?? source?.method ?? 'GET').toUpperCase()
      this.redirect = String(options.redirect === undefined ? source?.redirect ?? 'follow' : options.redirect)
      if (!['follow', 'error', 'manual'].includes(this.redirect)) throw new TypeError('Invalid redirect mode')
      this.signal = options.signal ?? source?.signal ?? new AbortController().signal
      this.credentials = options.credentials ?? source?.credentials ?? 'omit'
      if (!['omit', 'same-origin'].includes(this.credentials) || !['GET', 'HEAD', 'POST'].includes(this.method)) {
        throw new TypeError('Unsupported request')
      }
      if (this.method === 'POST' ? body == null : body != null) throw new TypeError('Invalid request body')
    }
    clone() { return new Request(this) }
  }
  function fetch(input, options = {}) {
    return new Promise((resolve, reject) => {
      const req = new Request(input, options)
      const { url, method, signal, redirect, headers } = req
      signal?.throwIfAborted()
      const body = take(req)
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
      signal?.addEventListener('abort', abort)
      try {
        request(id, url, method, redirect, JSON.stringify([...headers]), ...(body ? [body] : []))
        pending.set(id, { resolve, reject, cleanup: () => signal?.removeEventListener('abort', abort) })
      } catch {
        signal?.removeEventListener('abort', abort)
        reject(new TypeError('Failed to fetch'))
      }
    })
  }
  Object.assign(globalThis, { fetch, Request, Response, AbortController, AbortSignal })
  return (id, payload, bytes) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    entry.cleanup()
    if (!payload) return entry.reject(new TypeError('Failed to fetch'))
    const response = JSON.parse(payload)
    entry.resolve(new Response(bytes ?? response.body, response))
  }
})
