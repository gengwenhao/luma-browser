(({ storage, read }) => {
  const areas = new WeakMap()
  const keys = self => JSON.parse(storage(areas.get(self), 'keys'))
  class Storage {
    get length() { return keys(this).length }
    key(index) { return keys(this)[Number(index) >>> 0] ?? null }
    getItem(key) { return storage(areas.get(this), 'get', String(key)) }
    setItem(key, value) {
      const name = String(key), text = String(value)
      try { storage(areas.get(this), 'set', name, text) }
      catch { throw new DOMException('Storage quota exceeded', 'QuotaExceededError') }
    }
    removeItem(key) { storage(areas.get(this), 'remove', String(key)) }
    clear() { storage(areas.get(this), 'clear') }
  }
  function create(area) {
    const target = new Storage()
    const proxy = new Proxy(target, {
      get(t, key) {
        if (typeof key !== 'string' || key in t) return t[key]
        return t.getItem(key) ?? undefined
      },
      set(t, key, value) { t.setItem(key, value); return true },
      has(t, key) { return key in t || t.getItem(key) !== null },
      deleteProperty(t, key) { t.removeItem(key); return true },
      ownKeys: keys,
      getOwnPropertyDescriptor(t, key) {
        const value = t.getItem(key)
        if (value !== null) return { value, enumerable: true, configurable: true, writable: true }
      },
    })
    areas.set(target, area)
    areas.set(proxy, area)
    return proxy
  }
  Object.assign(globalThis, { Storage, localStorage: create(1), sessionStorage: create(0) })

  if (!isSecureContext) return
  const visible = () => JSON.parse(read(0, 'cookies'))
  class CookieChangeEvent extends Event {
    constructor(type, options = {}) {
      super(type, options)
      this.changed = options.changed ?? []
      this.deleted = options.deleted ?? []
    }
  }
  class CookieStore extends EventTarget {
    async getAll(options = {}) {
      const { name, url } = typeof options === 'string' ? { name: options } : options
      if (url !== undefined && new URL(url, location.href).href !== location.href) throw new TypeError('Invalid cookie URL')
      return visible().filter(cookie => name === undefined || cookie.name === String(name))
    }
    async get(options) { return (await this.getAll(options))[0] ?? null }
    async set(input, data) {
      const options = typeof input === 'string' ? { name: input, value: data } : input
      const { name, value, path = '/', domain, expires, sameSite = 'strict', partitioned } = options
      if (name == null || value == null || /[;=\0\r\n]/.test(name) || /[;\0\r\n]/.test(value) ||
        !/^\/[^;\0\r\n]*$/.test(path) || domain && !/^[\w.-]+$/.test(domain) ||
        !['lax', 'strict', 'none'].includes(sameSite) || partitioned) throw new TypeError('Invalid cookie')
      let line = name + '=' + value + '; Secure; Path=' + path + '; SameSite=' + sameSite
      if (domain) line += '; Domain=' + domain
      if (expires != null) line += '; Expires=' + new Date(expires).toUTCString()
      document.cookie = line
    }
    async delete(options) {
      const target = typeof options === 'string' ? { name: options } : options
      return this.set({ ...target, value: '', expires: 0 })
    }
  }
  // Only cookies visible to this document can appear in change records.
  const store = new CookieStore()
  const cookie = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie')
  Object.defineProperty(document, 'cookie', {
    ...cookie,
    set(value) {
      const before = visible()
      cookie.set.call(this, value)
      const after = visible()
      const same = (a, b) => a.name === b.name && a.path === b.path && a.domain === b.domain
      const changed = after.filter(a => !before.some(b => same(a, b) && a.value === b.value))
      const deleted = before.filter(a => !after.some(b => same(a, b))).map(a => ({ ...a, value: undefined }))
      if (changed.length || deleted.length) setTimeout(() => store.dispatchEvent(new CookieChangeEvent('change', { changed, deleted })))
    },
  })
  Object.assign(globalThis, { CookieStore, CookieChangeEvent, cookieStore: store })
})
