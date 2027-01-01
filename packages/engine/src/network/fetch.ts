import { isIP } from 'node:net'
import { imageSize } from 'image-size'
import { userAgents } from './identity.ts'
import { requestQueue } from './queue.ts'
import { redirectURL, webURL } from './url.ts'
import type { LoadDocument, NavigationOptions, PageMethod, Transport } from './index.ts'

// The OpenType directory must fit in this one response. Never hand a
// collection, an overlapping table or a partial font to the native decoder.
function decodedFontSize(bytes: Buffer, type: string) {
  if (bytes.length < 12) return 0
  const signature = bytes.readUInt32BE(0)
  if (signature === 0x774f4632) { // wOF2
    if (type === 'font/ttf' || type === 'font/otf' || bytes.length < 48 ||
        bytes.readUInt32BE(8) !== bytes.length || bytes.readUInt16BE(12) > 128) return 0
    return bytes.readUInt32BE(16)
  }
  if (type.includes('woff2') || signature !== 0x00010000 && signature !== 0x4f54544f) return 0
  const count = bytes.readUInt16BE(4), directory = 12 + count * 16
  if (!count || count > 128 || directory > bytes.length) return 0
  const tags = new Set<string>()
  const tables: { start: number; end: number }[] = []
  for (let i = 12; i < directory; i += 16) {
    const tag = bytes.toString('latin1', i, i + 4)
    const start = bytes.readUInt32BE(i + 8), size = bytes.readUInt32BE(i + 12)
    if (tags.has(tag) || start % 4 || start < directory || start + size > bytes.length) return 0
    if (tag === 'head' && (size < 54 || bytes.readUInt32BE(start + 12) !== 0x5f0f3cf5)) return 0
    tags.add(tag)
    tables.push({ start, end: start + size })
  }
  tables.sort((a, b) => a.start - b.start)
  if (tables.some((table, i) => i && table.start < tables[i - 1]!.end)) return 0
  return ['head', 'cmap', 'maxp', 'name', 'hhea', 'hmtx'].every(tag => tags.has(tag)) ? bytes.length : 0
}

export class FileResponse extends Error {
  readonly url: URL
  readonly response: Response

  constructor(url: URL, response: Response) {
    super('File download')
    this.url = url
    this.response = response
  }
}

function request(send: Transport, userAgent: string, url: URL, signal: AbortSignal, accept: string) {
  return send(url, { signal, redirect: 'error', headers: { Accept: accept, 'User-Agent': userAgent } })
}

// CDN resources require anonymous HTTPS and explicit CORS permission.
// Never send a page's credentials or follow redirects on this path.
export function publicAsset(url: URL, base: URL) {
  const host = url.hostname.replace(/\.$/, '')
  return base.protocol === 'https:' && url.protocol === 'https:' && !url.port &&
    host.includes('.') && !isIP(host) && !host.includes(':') &&
    !/\.(localhost|local|internal|lan|home|invalid|test|onion|arpa)$/.test(host)
}

async function resource(send: Transport, url: URL, base: URL, agent: string, signal: AbortSignal, accept: string) {
  if (url.origin === base.origin) return request(send, agent, url, signal, accept)
  return corsRead(url, base, agent, signal, 'GET', new Headers({ Accept: accept }))
}

// Restrict cross-origin reads to requests that do not require a preflight.
// The profile cookie jar stays out of this transport even when a page opts
// into the stricter credentialed CORS check.
function simpleHeader(name: string, value: string) {
  if (value.length > 128) return false
  if (name === 'accept-language' || name === 'content-language') return /^[a-z\d *,.;=\-]*$/i.test(value)
  if (name === 'range') return /^bytes=\d+-\d*$/.test(value)
  if (/[\x00-\x08\x0a-\x1f\x7f"():<>?@\[\\\]{}]/.test(value)) return false
  if (name === 'accept') return true
  return name === 'content-type' && /^(text\/plain|application\/x-www-form-urlencoded|multipart\/form-data)(?:\s*;|$)/i.test(value)
}

async function corsRead(url: URL, base: URL, agent: string, signal: AbortSignal, method: PageMethod,
  headers = new Headers(), include = false) {
  if (!publicAsset(url, base) || method === 'POST' || [...headers].some(([key, value]) => !simpleHeader(key, value))) return
  const outgoing = new Headers(headers)
  outgoing.set('Origin', base.origin)
  outgoing.set('User-Agent', agent)
  const response = await fetch(url, { method, signal, redirect: 'error', credentials: 'omit', headers: outgoing })
  const allow = response.headers.get('access-control-allow-origin')
  if (include ? allow === base.origin && response.headers.get('access-control-allow-credentials') === 'true'
    : allow === '*' || allow === base.origin) return response
  await response.body?.cancel()
}

function responseHeaders(response: Response, cross: boolean, include: boolean) {
  const exposed = new Set(['cache-control', 'content-language', 'content-length', 'content-type',
    'expires', 'last-modified', 'pragma'])
  if (cross) for (const name of response.headers.get('access-control-expose-headers')?.split(',') ?? []) {
    exposed.add(name.trim().toLowerCase())
  }
  return [...response.headers].filter(([key]) => key !== 'set-cookie' && key !== 'set-cookie2' &&
    (!cross || exposed.has(key) || !include && exposed.has('*')))
}

// WHATWG MIME Sniffing §4.6. The script type attribute must match the
// essence, while a Content-Type header may also carry parameters.
export function javaScriptType(value: string) {
  return /^(?:(?:text|application)\/(?:x-)?(?:java|ecma)script|text\/(?:javascript1\.[0-5]|jscript|livescript))$/i.test(value)
}
function mediaType(response: Response) {
  return response.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() ?? ''
}

// Bound decompressed bytes even when the server omits Content-Length.
async function read(response: Response, limit: number, budget?: { remaining: number }) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing response body')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.length
      if (budget) budget.remaining -= value.length
      if (total > limit || budget && budget.remaining < 0) throw new Error('Response too large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

const bitmapTypes = new Map([['image/png', 'png'], ['image/webp', 'webp'], ['image/jpeg', 'jpg'], ['image/gif', 'gif']])
const acceptBitmap = [...bitmapTypes.keys()].join(',')

// A zero-sized SVG is a valid image without a bitmap. Neither the size
// library nor the raster decoder can represent an empty viewport.
function emptyVector(bytes: Buffer) {
  if (bytes.length > 64 * 1024 || !/^\s*<svg\b/.test(bytes.toString('utf8', 0, 128))) return
  const tag = bytes.toString('utf8').split('>', 1)[0]!
  const width = Number(/\swidth\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(tag)?.[1])
  const height = Number(/\sheight\s*=\s*["']\s*(\d+(?:\.\d+)?)(?:px)?\s*["']/i.exec(tag)?.[1])
  if ((width === 0 || height === 0) && width <= 2048 && height <= 2048) return { width, height }
}

type ImageBudget = { remaining: number; pixels: number; empty: Map<string, { width: number; height: number }> }

// Only accept self-contained vector shapes. Never hand arbitrary SVG documents to the decoder.
function picture(data: Buffer, mime: string, budget: ImageBudget, src: string) {
  const kind = mime === 'image/svg+xml' ? 'svg' : bitmapTypes.get(mime)
  if (!kind) return
  if (kind === 'svg') {
    if (data.length > 64 * 1024) return
    const svg = data.toString('utf8').replace(/<!--[\s\S]*?-->/g, '')
    if (!/^\s*<svg\b/.test(svg) || /<(?!\/?(?:svg|g|path|rect|circle|ellipse|line|polyline|polygon)\b)|[&\\]|\b(?:href|style|on\w+)\s*=|url\s*\(/i.test(svg)) return
    data = Buffer.from(svg)
    const empty = emptyVector(data)
    if (empty) { budget.empty.set(src, empty); return }
  }
  const { type, width, height } = imageSize(data)
  // Allow wide banners without increasing the decoded pixel budget. Keep
  // vector documents and animated formats under the original edge limit.
  const maxEdge = kind === 'svg' || kind === 'gif' ? 2048 : 4096
  if (kind !== type || !width || !height || width > maxEdge || height > maxEdge) return
  if (width * height > Math.min(2048 * 2048, budget.pixels)) return
  budget.pixels -= width * height
  return data
}

async function loadPictures(send: Transport, sources: string[], base: URL, signal: AbortSignal, userAgent: string,
  budget: ImageBudget, timings: [string, string, number, number][], deferred: Set<string>) {
  const images = new Map<string, Buffer>()
  const eligible = new Map<string, URL>()
  for (const src of sources) {
    let url: URL
    try { url = webURL(src, base.href) } catch { continue }
    if (url.origin === base.origin && eligible.size < 8) eligible.set(src, url)
    else if (url.origin === base.origin || publicAsset(url, base)) deferred.add(src)
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  await Promise.all([...eligible].map(async ([src, url]) => {
    const start = performance.now()
    try {
      const response = await request(send, userAgent, url, deadline, acceptBitmap + ',image/svg+xml')
      const mime = mediaType(response)
      if (!response.ok || !mime.startsWith('image/')) {
        await response.body?.cancel()
        return
      }
      const data = picture(await read(response, 1024 * 1024, budget), mime, budget, src)
      if (data) images.set(src, data)
    } catch {
      // A missing or unreadable picture does not prevent reading the document.
    } finally {
      timings.push([url.href, 'img', start, performance.now()])
    }
  }))
  return images
}

// Fetch §4.5. Keep navigation cookies separate from anonymous page requests.
// Check the destination before *each* request, even when a trusted URL redirects.
async function follow(url: URL, signal: AbortSignal, userAgent: string, options: NavigationOptions,
  script?: { method: PageMethod; origin: string; redirect: RequestRedirect; headers?: Headers; body?: Uint8Array<ArrayBuffer> }) {
  const { send = fetch, source, download } = options
  let body = script?.body ?? options.body
  let method = script?.method ?? (body ? 'POST' : 'GET')
  const headers = new Headers(script?.headers)
  headers.set('User-Agent', userAgent)
  if (!script) headers.set('Accept', download === 'save' ? '*/*' : 'text/html')
  for (let count = 0; ; count++) {
    if (script && url.origin !== script.origin) throw new TypeError('Cross-origin request')
    if (body) {
      if (!script && (!source || new URL(source).origin !== url.origin)) throw new Error('Cross-origin form')
      headers.set('Origin', url.origin)
    }
    const response = await send(url, {
      signal, headers: new Headers(headers), redirect: 'manual', method, body,
      credentials: script ? 'omit' : 'same-origin',
    })
    const redirected = count > 0
    const location = response.headers.get('location')
    if (![301, 302, 303, 307, 308].includes(response.status)) return { response, url, redirected, count }
    if (script?.redirect === 'manual') {
      await response.body?.cancel()
      return { response, url, redirected, count, opaque: true }
    }
    if (script?.redirect === 'error') {
      await response.body?.cancel()
      throw new TypeError('Redirect disallowed')
    }
    if (location === null) return { response, url, redirected, count }
    await response.body?.cancel()
    if (count === 20) throw new TypeError('Too many redirects')
    if (method === 'POST' && response.status !== 307 && response.status !== 308) {
      method = 'GET'
      body = undefined
      for (const key of ['Content-Type', 'Content-Encoding', 'Content-Language', 'Content-Location', 'Origin']) headers.delete(key)
    }
    const next = redirectURL(location, url.href)
    if (!location.includes('#')) next.hash = url.hash
    url = next
  }
}

export const loadDocument: LoadDocument = async (address, cancel, mode = 'desktop', options = {}) => {
  const send = options.send ?? fetch
  const userAgent = userAgents[mode]
  // The HTML timeout covers redirects, the response body and initial page resources.
  // Transfer ownership of a download stream to the desktop before opening a save dialog.
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(new DOMException('Timed out', 'TimeoutError')), 15000).unref()
  const signal = AbortSignal.any([cancel, timeout.signal])
  const { response, url, count } = await follow(webURL(address), signal, userAgent, options)
  const responseStart = performance.now()
  const type = response.headers.get('content-type') ?? ''
  const htmlResponse = /^text\/html(?:;|$)/i.test(type)
  const attachment = /^attachment\b/i.test(response.headers.get('content-disposition') ?? '')
  if (options.download && response.ok && (options.download === 'save' || !htmlResponse || attachment)) {
    clearTimeout(timer)
    throw new FileResponse(url, response)
  }
  if (!response.ok || !htmlResponse || attachment) {
    await response.body?.cancel()
    throw new Error(response.ok ? 'Unsupported content' : 'HTTP ' + response.status)
  }
  const data = await read(response, 6 * 1024 * 1024)
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(data.toString('latin1', 0, 1024))?.[1]
  const html = new TextDecoder(charset ?? 'utf-8').decode(data)
  const responseEnd = performance.now()
  const resources = new Map<string, Promise<string>>()
  // Charge streamed bytes across concurrent loads. A single large application must not
  // multiply the per-script cap by its number of chunks.
  const scripts = { remaining: 16 * 1024 * 1024 }
  const jsonLimit = 4 * 1024 * 1024
  const responses = { remaining: 2 * jsonLimit }
  const foreignResponses = { remaining: 4 * 1024 * 1024 }
  const styles = { remaining: 6 * 1024 * 1024 }
  const images: ImageBudget = { remaining: 12 * 1024 * 1024, pixels: 24 * 1024 * 1024, empty: new Map() }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  let extraImages = 4
  const fonts = { preload: 3, requests: 16, remaining: 2 * 1024 * 1024, decoded: 8 * 1024 * 1024 }
  const acquireFont = requestQueue(3)
  async function fontFile(target: URL, signal: AbortSignal) {
    if (fonts.remaining <= 0 || !fonts.decoded) return
    const response = await resource(send, target, url, userAgent, signal, 'font/woff2,font/ttf,font/otf')
    if (!response) return
    const type = mediaType(response) ?? ''
    if (!response.ok || !['font/woff2', 'application/font-woff2', 'font/ttf', 'font/otf', 'application/octet-stream'].includes(type)) {
      await response.body?.cancel()
      return
    }
    const bytes = await read(response, 1024 * 1024, fonts)
    const decoded = decodedFontSize(bytes, type)
    if (decoded < 12 || decoded > Math.min(fonts.decoded, 4 * 1024 * 1024)) return
    fonts.decoded -= decoded
    return bytes
  }
  const deferredImages = new Set<string>()
  const timings: [string, string, number, number][] = []
  const acquireText = requestQueue(12)
  async function artwork(src: string, kind: 'image' | 'css-image' | 'font', stop?: AbortSignal) {
    try {
      const signal = stop ? AbortSignal.any([cancel, stop, AbortSignal.timeout(9000)]) : deadline
      signal.throwIfAborted()
      if (kind !== 'font' && (images.remaining <= 0 || !images.pixels)) return
      if (stop && kind !== 'font' && src.startsWith('data:') && src.length <= 1400000) {
        const match = /^data:(image\/[a-z+]+)(?:;charset=utf-8)?(;base64)?,([^#]*)/i.exec(src)
        const type = match?.[1]?.toLowerCase()
        if (match && type && (type === 'image/svg+xml' || match[2] && bitmapTypes.has(type))) {
          const bytes = Buffer.from(decodeURIComponent(match[3]!), match[2] ? 'base64' : 'utf8')
          if (bytes.length > images.remaining) return
          images.remaining -= bytes.length
          return picture(bytes, type, images, src)
        }
      }
      const target = webURL(src, url.href)
      if (target.origin !== url.origin && !publicAsset(target, url)) return
      if (kind === 'font') {
        // Only the first three font files can block the initial layout.
        if (!fonts.requests || !stop && !fonts.preload) return
        if (!stop) fonts.preload--
        fonts.requests--
        return await acquireFont(signal, () => fontFile(target, signal))
      }
      if (!stop) {
        if (kind === 'css-image' || target.origin === url.origin && kind === 'image') return
        if (!extraImages) return
        extraImages--
        deferredImages.delete(src)
      }
      const response = await resource(send, target, url, userAgent, signal, acceptBitmap + ',image/svg+xml')
      if (!response) return
      const type = mediaType(response)
      if (!response.ok || !type || !(bitmapTypes.has(type) || type === 'image/svg+xml')) {
        await response.body?.cancel()
        return
      }
      return picture(await read(response, 1024 * 1024, images), type, images, src)
    } catch { return }
  }
  async function text(src: string, kind: 'style' | 'script' | 'cors-script' | 'opensearch', stop?: AbortSignal) {
    let target: URL
    try { target = webURL(src, url.href) } catch { return '' }
    if (target.origin !== url.origin && (!(kind === 'style' || kind === 'cors-script') || !publicAsset(target, url))) return ''
    const key = kind + ' ' + target.href
    const pending = resources.get(key)
    if (pending) return pending
    const script = kind === 'script' || kind === 'cors-script'
    const budget = script ? scripts : styles
    if (resources.size >= 192 || budget.remaining <= 0) return ''
    const signal = stop ? AbortSignal.any([cancel, stop, AbortSignal.timeout(9000)]) : deadline
    const start = performance.now()
    const loading = acquireText(signal, async () => {
      const accept = kind === 'style' ? 'text/css,*/*;q=0.1' : '*/*'
      const response = await resource(send, target, url, userAgent, signal, accept)
      if (!response) return ''
      const type = mediaType(response)
      const supported = kind === 'style' ? type === 'text/css'
        : kind === 'opensearch' ? ['application/opensearchdescription+xml', 'application/xml', 'text/xml'].includes(type)
        : javaScriptType(type)
      if (!response.ok || !supported) {
        await response.body?.cancel()
        return ''
      }
      const limit = kind === 'opensearch' ? 16384 : script ? 10 * 1024 * 1024 : 4 * 1024 * 1024
      return (await read(response, limit, budget)).toString('utf8')
    }).catch(() => '').finally(() => {
      if (kind !== 'opensearch') timings.push([target.href, script ? 'script' : 'link', start, performance.now()])
    })
    resources.set(key, loading)
    return loading
  }
  return {
    html, address: url.href, userAgent, signal, text, artwork, timings, deferredImages, emptyImages: images.empty,
    responseStart, responseEnd, redirectCount: count,
    // An interactive document can load many result sets without navigating.
    // A host activation earns one JSON response, never extra cross-origin data.
    activate() {
      responses.remaining = Math.min(2 * jsonLimit, Math.max(0, responses.remaining) + jsonLimit)
    },
    // A document can outlive the initial navigation timeout. Each request has its own deadline.
    async request(target, method, stop, redirect = 'follow', requestHeaders, data, include = false) {
      if (method === 'POST') {
        const secure = target.protocol === 'https:' || ['localhost', '127.0.0.1', '[::1]'].includes(target.hostname)
        if (!secure || !data || data.length > 256 * 1024) throw new TypeError('Request denied')
      } else if (data || method !== 'GET' && method !== 'HEAD') throw new TypeError('Request denied')
      const signal = AbortSignal.any([cancel, stop, AbortSignal.timeout(9000)])
      const cross = target.origin !== url.origin
      const budget = cross ? foreignResponses : responses
      if (budget.remaining <= 0) throw new TypeError('Response budget exhausted')
      const result = cross
        ? { url: target, response: await corsRead(target, url, userAgent, signal, method, requestHeaders, include), redirected: false, opaque: false }
        : await follow(target, signal, userAgent, {}, { method, origin: url.origin, redirect, headers: requestHeaders, body: data })
      const { response, redirected } = result
      if (!response) throw new TypeError('Cross-origin request denied')
      const href = result.url.href.split('#')[0]!
      if (result.opaque) {
        return { url: href, status: 0, statusText: '', headers: [], body: null, type: 'opaqueredirect', redirected: false }
      }
      const headers = responseHeaders(response, cross, include)
      const type = mediaType(response)
      // Structured responses can include an entire page of results. Charge decompressed bytes to the page budget.
      const json = /^application\/(?:[\w.-]+\+)?json$/.test(type)
      const limit = json ? jsonLimit : (javaScriptType(type) ? 2048 : 512) * 1024
      const body = response.body ? await read(response, limit, budget) : null
      return { url: href, type: cross ? 'cors' : 'basic', status: response.status, statusText: response.statusText, headers, body, redirected }
    },
    pictures: (sources: string[]) => loadPictures(send, sources, url, signal, userAgent, images, timings, deferredImages),
  }
}
