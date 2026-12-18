import { imageSize } from 'image-size'
import { userAgents } from './identity.ts'
import { redirectURL, webURL } from './url.ts'
import type { LoadDocument } from './index.ts'

function request(userAgent: string, url: URL, signal: AbortSignal, accept: string, redirect: 'manual' | 'error' = 'error') {
  return fetch(url, { signal, redirect, headers: { Accept: accept, 'User-Agent': userAgent } })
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
    if (!location || ![301, 302, 303, 307, 308].includes(response.status)) return { response, url }
    await response.body?.cancel()
    const next = redirectURL(location, url.href)
    if (!location.includes('#')) next.hash = url.hash
    url = next
  }
  throw new Error('Too many redirects')
}

export const loadDocument: LoadDocument = async (address, cancel, mode = 'desktop') => {
  const userAgent = userAgents[mode]
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(15000)])
  const { response, url } = await requestDocument(webURL(address), signal, userAgent)
  const type = response.headers.get('content-type') ?? ''
  if (!response.ok || !/^text\/html(?:;|$)/i.test(type)) {
    await response.body?.cancel()
    throw new Error(response.ok ? 'Unsupported content' : 'HTTP ' + response.status)
  }
  const data = await read(response, 2 * 1024 * 1024)
  const charset = /charset\s*=\s*["']?([\w-]+)/i.exec(type)?.[1] ??
    /<meta\b[^>]*charset\s*=\s*["']?([\w-]+)/i.exec(data.toString('latin1', 0, 1024))?.[1]
  const html = new TextDecoder(charset ?? 'utf-8').decode(data)
  const resources = new Map<string, Promise<string>>()
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(9000)])
  async function text(src: string, kind: 'style' | 'script' | 'opensearch') {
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
    html, address: url.href, userAgent, signal, text,
    pictures: (sources: string[]) => loadPictures(sources, url, signal, userAgent),
  }
}
