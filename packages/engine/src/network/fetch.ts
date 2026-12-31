import { isIP } from 'node:net'
import { imageSize } from 'image-size'
import { userAgents } from './identity.ts'
import { redirectURL, webURL } from './url.ts'
import type { LoadDocument, NavigationOptions, Transport } from './index.ts'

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

// Passive CDN resources require anonymous HTTPS and explicit CORS permission.
// Never send a page's credentials, follow redirects or use this path for scripts.
function publicAsset(url: URL, base: URL) {
  const host = url.hostname.replace(/\.$/, '')
  return base.protocol === 'https:' && url.protocol === 'https:' && !url.port &&
    host.includes('.') && !isIP(host) && !host.includes(':') &&
    !/\.(localhost|local|internal|lan|home|invalid|test|onion|arpa)$/.test(host)
}

async function resource(send: Transport, url: URL, base: URL, agent: string, signal: AbortSignal, accept: string) {
  if (url.origin === base.origin) return request(send, agent, url, signal, accept)
  if (!publicAsset(url, base)) return
  const response = await fetch(url, {
    signal, redirect: 'error', credentials: 'omit',
    headers: { Accept: accept, 'User-Agent': agent, Origin: base.origin },
  })
  const allow = response.headers.get('access-control-allow-origin')
  if (allow === '*' || allow === base.origin) return response
  await response.body?.cancel()
}

// Bound decompressed bytes even when the server omits Content-Length.
async function read(response: Response, limit: number) {
  const reader = response.body?.getReader()
  if (!reader) throw new Error('Missing response body')
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return Buffer.concat(chunks, total)
      total += value.length
      if (total > limit) throw new Error('Response too large')
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

// Only accept self-contained vector shapes. Never hand arbitrary SVG documents to the decoder.
function picture(data: Buffer, mime: string) {
  const kind = ({ 'image/png': 'png', 'image/webp': 'webp', 'image/jpeg': 'jpg', 'image/svg+xml': 'svg' } as Record<string, string>)[mime]
  if (!kind) return
  if (kind === 'svg') {
    if (data.length > 64 * 1024) return
    const svg = data.toString('utf8')
    if (!/^\s*<svg\b/.test(svg) || /<(?!\/?(?:svg|g|path|rect|circle|ellipse|line|polyline|polygon)\b)|[&\\]|\b(?:href|style|on\w+)\s*=|url\s*\(/i.test(svg)) return
  }
  const { type, width, height } = imageSize(data)
  if (kind !== type || !width || !height || width > 2048 || height > 2048) return
  return data
}

async function loadPictures(send: Transport, sources: string[], base: URL, signal: AbortSignal, userAgent: string) {
  const images = new Map<string, Buffer>()
  const eligible = new Map<string, URL>()
  for (const src of sources) {
    let url: URL
    try { url = webURL(src, base.href) } catch { continue }
    if (url.origin !== base.origin) continue
    eligible.set(src, url)
    if (eligible.size === 8) break
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  await Promise.all([...eligible].map(async ([src, url]) => {
    try {
      const response = await request(send, userAgent, url, deadline, 'image/png,image/webp,image/jpeg,image/svg+xml')
      const mime = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (!response.ok || !mime?.startsWith('image/')) {
        await response.body?.cancel()
        return
      }
      const data = picture(await read(response, 1024 * 1024), mime)
      if (data) images.set(src, data)
    } catch {
      // A missing or unreadable picture does not prevent reading the document.
    }
  }))
  return images
}

async function requestDocument(url: URL, signal: AbortSignal, userAgent: string,
  { send = fetch, body, source, download }: NavigationOptions) {
  for (let hops = 0; hops <= 5; hops++) {
    const headers = new Headers({ Accept: download === 'save' ? '*/*' : 'text/html', 'User-Agent': userAgent })
    if (body) {
      if (!source || new URL(source).origin !== url.origin) throw new Error('Cross-origin form')
      headers.set('Origin', url.origin)
    }
    const response = await send(url, { signal, redirect: 'manual', headers, method: body ? 'POST' : 'GET', body })
    const location = response.headers.get('location')
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return { response, url }
    await response.body?.cancel()
    if (response.status !== 307 && response.status !== 308) body = undefined
    const next = redirectURL(location, url.href)
    if (!location.includes('#')) next.hash = url.hash
    url = next
  }
  throw new Error('Too many redirects')
}

export const loadDocument: LoadDocument = async (address, cancel, mode = 'desktop', options = {}) => {
  const send = options.send ?? fetch
  const userAgent = userAgents[mode]
  // The HTML timeout covers redirects, the response body and initial page resources.
  // Transfer ownership of a download stream to the desktop before opening a save dialog.
  const timeout = new AbortController()
  const timer = setTimeout(() => timeout.abort(new DOMException('Timed out', 'TimeoutError')), 15000).unref()
  const signal = AbortSignal.any([cancel, timeout.signal])
  const { response, url } = await requestDocument(webURL(address), signal, userAgent, options)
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
  const data = await read(response, 2 * 1024 * 1024)
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(data.toString('latin1', 0, 1024))?.[1]
  const html = new TextDecoder(charset ?? 'utf-8').decode(data)
  const resources = new Map<string, Promise<string>>()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  const remaining = { image: 4, font: 3 }
  async function artwork(src: string, kind: 'image' | 'font') {
    try {
      const target = webURL(src, url.href)
      if (target.origin === url.origin ? kind === 'image' : !publicAsset(target, url)) return
      if (remaining[kind] <= 0) return
      remaining[kind]--
      const accept = kind === 'font' ? 'font/woff2' : 'image/png,image/webp,image/jpeg'
      const response = await resource(send, target, url, userAgent, deadline, accept)
      if (!response) return
      const type = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase()
      if (!response.ok || !type || !(kind === 'font'
        ? ['font/woff2', 'application/font-woff2', 'application/octet-stream'].includes(type)
        : ['image/png', 'image/jpeg', 'image/webp'].includes(type))) {
        await response.body?.cancel()
        return
      }
      if (kind === 'image') return picture(await read(response, 1024 * 1024), type)
      const font = await read(response, 256 * 1024)
      if (font.length < 48 || font.toString('ascii', 0, 4) !== 'wOF2' || font.readUInt32BE(8) !== font.length ||
        font.readUInt32BE(16) > 1024 * 1024 || font.readUInt16BE(12) > 128) return
      return font
    } catch { return }
  }
  async function text(src: string, kind: 'style' | 'script' | 'opensearch') {
    let target: URL
    try { target = webURL(src, url.href) } catch { return '' }
    if (target.origin !== url.origin && (kind !== 'style' || !publicAsset(target, url))) return ''
    const key = kind + ' ' + target.href
    const pending = resources.get(key)
    if (pending) return pending
    if (resources.size >= 12) return ''
    const loading = resource(send, target, url, userAgent, deadline, kind === 'style' ? 'text/css,*/*;q=0.1' : '*/*').then(async response => {
      if (!response) return ''
      const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const supported = kind === 'style' ? type === 'text/css'
        : kind === 'opensearch' ? ['application/opensearchdescription+xml', 'application/xml', 'text/xml'].includes(type)
        : /^(text|application)\/(java|ecma)script$/.test(type)
      if (!response.ok || !supported) {
        await response.body?.cancel()
        return ''
      }
      return (await read(response, kind === 'opensearch' ? 16384 : 256 * 1024)).toString('utf8')
    }).catch(() => '')
    resources.set(key, loading)
    return loading
  }
  return {
    html, address: url.href, userAgent, signal, text, artwork,
    // A document can outlive the initial navigation timeout. Each request has its own deadline.
    async request(target, method, stop) {
      if (target.origin !== url.origin || (method !== 'GET' && method !== 'HEAD')) throw new TypeError('Request denied')
      const response = await fetch(target, {
        method, redirect: 'error', credentials: 'omit', headers: { 'User-Agent': userAgent },
        signal: AbortSignal.any([cancel, stop, AbortSignal.timeout(9000)]),
      })
      const headers = [...response.headers].filter(([key]) => key !== 'set-cookie' && key !== 'set-cookie2')
      const body = response.body ? (await read(response, 512 * 1024)).toString('utf8') : ''
      return { url: response.url, status: response.status, statusText: response.statusText, headers, body }
    },
    pictures: (sources: string[]) => loadPictures(send, sources, url, signal, userAgent),
  }
}
