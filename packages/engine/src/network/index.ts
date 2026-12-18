import { imageSize } from 'image-size'
import { userAgents, type AgentMode } from './identity.ts'

export { desktopUserAgent, userAgents, type AgentMode } from './identity.ts'

function request(userAgent: string, url: URL, signal: AbortSignal, accept: string, redirect: 'manual' | 'error' = 'error') {
  return fetch(url, { signal, redirect, headers: { Accept: accept, 'User-Agent': userAgent } })
}

export function webURL(value: string, base?: string) {
  const url = new URL(value, base)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsupported address')
  }
  return url
}

export class InsecureRedirect extends Error {
  readonly target: URL
  constructor(target: URL) {
    super('Insecure redirect')
    this.target = target
  }
}

export function redirectURL(value: string, base: string) {
  const next = webURL(value, base)
  if (new URL(base).protocol === 'https:' && next.protocol === 'http:') throw new InsecureRedirect(next)
  return next
}

export function typedURL(input: string) {
  const value = input.trim()
  if (!value || /[\r\n]/.test(value)) throw new Error('Invalid address')
  const qualified = /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(value)
  return webURL(qualified ? value : 'https://' + value).href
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

async function loadPictures(sources: string[], base: URL, signal: AbortSignal, userAgent: string) {
  const images = new Map<string, Buffer>()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  await Promise.all(sources.slice(0, 8).map(async src => {
    try {
      const url = webURL(src, base.href)
      if (url.origin !== base.origin) return
      const response = await request(userAgent, url, deadline, 'image/png,image/webp,image/jpeg,image/svg+xml')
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

async function requestDocument(url: URL, signal: AbortSignal, userAgent: string) {
  for (let hops = 0; hops <= 5; hops++) {
    const response = await request(userAgent, url, signal, 'text/html', 'manual')
    const location = response.headers.get('location')
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return response
    await response.body?.cancel()
    url = redirectURL(location, url.href)
  }
  throw new Error('Too many redirects')
}

export async function loadDocument(address: string, cancel: AbortSignal, mode: AgentMode = 'desktop') {
  const userAgent = userAgents[mode]
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15000)])
  const response = await requestDocument(webURL(address), signal, userAgent)
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || !/^text\/html(?:;|$)/i.test(type)) {
    await response.body?.cancel()
    throw new Error(response.ok ? 'Unsupported content' : 'HTTP ' + response.status)
  }
  const url = webURL(response.url)
  const data = await read(response, 2 * 1024 * 1024)
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(data.toString('latin1', 0, 1024))?.[1]
  const html = new TextDecoder(charset ?? 'utf-8').decode(data)
  const resources = new Map<string, Promise<string>>()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  async function text(src: string, kind: 'style' | 'script') {
    let target: URL
    try { target = webURL(src, url.href) } catch { return '' }
    if (target.origin !== url.origin) return ''
    const key = kind + ' ' + target.href
    const pending = resources.get(key)
    if (pending) return pending
    if (resources.size >= 12) return ''
    const loading = request(userAgent, target, deadline, kind === 'style' ? 'text/css,*/*;q=0.1' : '*/*').then(async response => {
      const type = (response.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      const supported = kind === 'style' ? type === 'text/css'
        : /^(text|application)\/(java|ecma)script$/.test(type)
      if (!response.ok || !supported) {
        await response.body?.cancel()
        return ''
      }
      return (await read(response, 256 * 1024)).toString('utf8')
    }).catch(() => '')
    resources.set(key, loading)
    return loading
  }
  return {
    html, address: url.href, userAgent, signal, text,
    pictures: (sources: string[]) => loadPictures(sources, url, signal, userAgent),
  }
}

export type NetworkDocument = Awaited<ReturnType<typeof loadDocument>>
