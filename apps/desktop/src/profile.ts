import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { defaultModules, type LoadDocument } from '@luma/engine'
import { Cookie, CookieJar } from 'tough-cookie'
import type { TabState } from './browser.ts'

export function profileDirectory() {
  const base = process.platform === 'darwin' ? join(homedir(), 'Library', 'Application Support')
    : process.env.LOCALAPPDATA || process.env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return process.env.LUMA_PROFILE_DIR || join(base, 'Luma')
}

function write(path: string, data: string | Buffer) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 })
  const temp = path + '.' + randomBytes(8).toString('hex')
  try {
    writeFileSync(temp, data, { flag: 'wx', mode: 0o600 })
    renameSync(temp, path)
  } finally { rmSync(temp, { force: true }) }
}

function systemKey(create: boolean) {
  const { Entry } = createRequire(import.meta.url)('@napi-rs/keyring') as typeof import('@napi-rs/keyring')
  const entry = new Entry('io.github.gengwenhao.luma-browser', 'cookies')
  const secret = entry.getSecret()
  if (secret) return Buffer.from(secret)
  if (!create) throw Error('Missing cookie key')
  const key = randomBytes(32)
  entry.setSecret(key)
  return key
}

type Site = { url: string; title: string; time: number }
type Library = { bookmarks: Site[]; history: Site[]; downloads: Site[] }
export type Collection = keyof Library

// All tabs in a profile share one jar. A private profile never receives a directory.
export class Profile {
  readonly private: boolean
  readonly closed: TabState[] = []
  readonly library: Library = { bookmarks: [], history: [], downloads: [] }
  warning = ''
  #file?: string
  #cookies?: string
  #jar = new CookieJar()
  #key?: Buffer
  #getKey: typeof systemKey

  constructor(directory?: string, getKey = systemKey) {
    this.private = !directory
    this.#getKey = getKey
    if (!directory) return
    this.#file = join(directory, 'library.json')
    this.#cookies = join(directory, 'cookies.bin')
    try {
      if (existsSync(this.#file)) {
        const saved = JSON.parse(readFileSync(this.#file, 'utf8'))
        for (const name of ['bookmarks', 'history', 'downloads'] as const) {
          this.library[name] = saved[name].filter((item: Site) =>
            typeof item?.url === 'string' && typeof item.title === 'string' && Number.isFinite(item.time))
        }
      }
    } catch {
      this.#file = undefined
      this.warning = '本地记录读取失败，本次更改仅保留在内存中'
    }
    try {
      if (existsSync(this.#cookies)) {
        const data = readFileSync(this.#cookies)
        this.#key = getKey(false)
        const decipher = createDecipheriv('aes-256-gcm', this.#key, data.subarray(0, 12))
        decipher.setAuthTag(data.subarray(12, 28))
        this.#jar = CookieJar.deserializeSync(Buffer.concat([decipher.update(data.subarray(28)), decipher.final()]).toString())
      }
    } catch {
      this.#cookies = undefined
      this.warning = '无法解锁本地 Cookie，本次登录仅在当前会话有效'
    }
  }

  #save() {
    if (!this.#file) return
    try { write(this.#file, JSON.stringify(this.library)) }
    catch { this.warning = '无法保存浏览记录和书签' }
  }

  add(name: Collection, url: string, title: string) {
    if (this.private && name === 'history') return
    const list = this.library[name].filter(item => item.url !== url)
    list.unshift({ url, title: (title || url).slice(0, 512), time: Date.now() })
    this.library[name] = name === 'bookmarks' ? list : list.slice(0, 500)
    this.#save()
  }

  remove(name: Collection, url?: string) {
    this.library[name] = url ? this.library[name].filter(item => item.url !== url) : []
    if (!url && name === 'history') this.closed.length = 0
    this.#save()
  }

  clearCookies() {
    this.#jar.removeAllCookiesSync()
    this.#saveCookies()
  }

  #saveCookies() {
    if (!this.#cookies) return
    try {
      const jar = this.#jar.serializeSync()
      jar.cookies = jar.cookies.filter(item => {
        const cookie = Cookie.fromJSON(item)
        return cookie?.isPersistent() && (cookie.expiryTime() ?? 0) > Date.now()
      })
      if (!jar.cookies.length) return rmSync(this.#cookies, { force: true })
      this.#key ??= this.#getKey(true)
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', this.#key, iv)
      const encrypted = Buffer.concat([cipher.update(JSON.stringify(jar)), cipher.final()])
      write(this.#cookies, Buffer.concat([iv, cipher.getAuthTag(), encrypted]))
    } catch {
      this.#cookies = undefined
      this.warning = '无法安全保存 Cookie，本次登录仅在当前会话有效'
    }
  }

  #acceptCookie(line: string, href: string, http: boolean) {
    const cookie = Cookie.parse(line)
    if (!cookie || cookie.sameSite === 'none' && !cookie.secure) return
    if (!http && (cookie.httpOnly || cookie.secure && !href.startsWith('https:'))) return
    // Convert Max-Age once. Reading the cookie must not renew its lifetime.
    if (typeof cookie.maxAge === 'number') {
      cookie.expires = cookie.expiryDate(new Date()) ?? new Date(0)
      cookie.maxAge = null
    }
    return this.#jar.setCookieSync(cookie, href, { http, ignoreError: true })
  }

  loadDocument: LoadDocument = async (address, cancel, mode, options) => {
    const source = options?.source && new URL(options.source)
    const page = await defaultModules.loadDocument(address, cancel, mode, {
      ...options,
      send: async (url, init) => {
        const headers = new Headers(init.headers)
        const crossSite = init.redirect === 'manual' && source && source.origin !== url.origin
        const value = this.#jar.getCookieStringSync(url.href, { sameSiteContext: crossSite ? 'lax' : 'strict' })
        if (value) headers.set('Cookie', value)
        const response = await fetch(url, { ...init, headers })
        const cookies = response.headers.getSetCookie()
        for (const line of cookies) this.#acceptCookie(line, url.href, true)
        if (cookies.length) this.#saveCookies()
        return response
      },
    })
    const origin = new URL(page.address).origin
    page.cookie = (href, line) => {
      if (new URL(href).origin !== origin) return ''
      if (line === undefined) return this.#jar.getCookieStringSync(href, { http: false })
      if (line.length <= 4096 && this.#acceptCookie(line, href, false)) this.#saveCookies()
      return ''
    }
    page.cookies = href => {
      if (new URL(href).origin !== origin) return []
      return this.#jar.getCookiesSync(href, { http: false }).map(c => ({
        name: c.key, value: c.value, domain: c.hostOnly ? null : c.domain, path: c.path,
        expires: c.expires instanceof Date ? c.expires.getTime() : null, secure: c.secure,
        sameSite: c.sameSite ?? 'lax', partitioned: false,
      }))
    }
    // Public CDN scripts use the engine's anonymous CORS transport, never the profile jar.
    return { ...page, allowAnonymousScripts: true }
  }
}
