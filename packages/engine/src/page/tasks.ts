import { webURL, type NetworkDocument } from '../network/index.ts'
import type { Trace } from '../runtime/index.ts'

type Deliver = (id: number, type: string, payload?: string, bytes?: Uint8Array) => void

// Reject browser-controlled fields at the host boundary, even if the page
// replaces Headers. Luma also reserves credentials and routing overrides.
// https://fetch.spec.whatwg.org/#forbidden-request-header
const restricted = new Set([
  'accept-charset', 'accept-encoding', 'access-control-request-headers', 'access-control-request-method',
  'connection', 'content-length', 'cookie', 'cookie2', 'date', 'dnt', 'expect', 'host', 'keep-alive',
  'origin', 'referer', 'set-cookie', 'te', 'trailer', 'transfer-encoding', 'upgrade', 'via',
  'authorization', 'user-agent', 'forwarded',
])
function allowedHeader(name: string) {
  return /^[a-z0-9-]+$/.test(name) && !restricted.has(name) &&
    !/^(?:proxy-|sec-|x-http-method|x-method-override|x-forwarded-|x-real-ip)/.test(name)
}

// Node owns the clocks and I/O. Only the page may enter the guest or publish a frame.
export function createTasks(loader: NetworkDocument | undefined, address: () => string, deliver: Deliver,
  painted: () => Promise<void>, trace?: Trace) {
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  const requests = new Map<number, AbortController>()
  const animations = new Set<number>()
  let frameTimer: ReturnType<typeof setTimeout> | undefined
  let timerTasks = 0, networkTasks = 0
  let closed = false

  function timer(id: number, delay: number) {
    if (delay < 0) {
      clearTimeout(timers.get(id))
      return timers.delete(id)
    }
    if (closed || timers.size >= 64 || ++timerTasks > 512) return false
    timers.set(id, setTimeout(() => {
      timers.delete(id)
      if (!closed) deliver(id, 'timer')
    }, Math.min(delay, 60000)))
    return true
  }

  function animation(id: number, cancel: boolean) {
    if (cancel) return animations.delete(id)
    if (closed || animations.size >= 64) return false
    animations.add(id)
    // Snapshot once per tick. Callbacks registered by a callback run on the next tick.
    frameTimer ??= setTimeout(async () => {
      // A slow renderer must get a chance to publish before the next animation mutates the DOM.
      try { await painted() } catch { /* the page reports render failures */ }
      frameTimer = undefined
      const batch = [...animations]
      animations.clear()
      if (!closed && batch.length) deliver(0, 'animation', JSON.stringify(batch))
    }, 16)
    return true
  }

  function request(id: number, src: string, method: string, redirect: string, rawHeaders = '[]', body?: Uint8Array<ArrayBuffer>) {
    if (method === 'abort') {
      requests.get(id)?.abort()
      requests.delete(id)
      return
    }
    if (closed || !loader?.request || requests.size >= 8 || networkTasks >= 64 ||
        (method !== 'GET' && method !== 'HEAD' && method !== 'POST') || src.length > 8192) throw new TypeError('Request denied')
    if (redirect !== 'follow' && redirect !== 'error' && redirect !== 'manual') throw new TypeError('Invalid redirect mode')
    const target = webURL(src, address())
    if (target.origin !== new URL(loader.address).origin) throw new TypeError('Request denied')
    target.hash = ''
    if (rawHeaders.length > 8192) throw new TypeError('Request headers too large')
    const headers: unknown = JSON.parse(rawHeaders)
    if (!Array.isArray(headers) || !headers.every(pair => Array.isArray(pair) && pair.length === 2 &&
      typeof pair[0] === 'string' && allowedHeader(pair[0]) && typeof pair[1] === 'string')) {
      throw new TypeError('Unsupported request headers')
    }
    const controller = new AbortController()
    const pending = loader.request(target, method, controller.signal, redirect, new Headers(headers), body)
    networkTasks++
    requests.set(id, controller)
    trace?.({ phase: 'request', event: method })
    function complete(payload?: string, bytes?: Uint8Array) {
      if (closed || !requests.delete(id)) return
      // Move the completion out of Node's Promise queue into a separate page task.
      setImmediate(() => { if (!closed) deliver(id, 'fetch', payload, bytes) })
    }
    void pending.then(({ body, ...metadata }) => {
      if (body instanceof Uint8Array) complete(JSON.stringify(metadata), body)
      else complete(JSON.stringify({ ...metadata, body }))
    }, () => complete())
  }

  function close() {
    closed = true
    for (const handle of timers.values()) clearTimeout(handle)
    for (const controller of requests.values()) controller.abort()
    clearTimeout(frameTimer)
    timers.clear()
    requests.clear()
    animations.clear()
  }

  return { timer, animation, request, close }
}
