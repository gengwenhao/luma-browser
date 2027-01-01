import { publicAsset, requestQueue, webURL, type NetworkDocument } from '../network/index.ts'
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
  const concurrency = 8
  const runRequest = requestQueue(concurrency)
  const runForeign = requestQueue(4)
  const localLimit = 64
  const remaining = { local: localLimit, foreign: 128 }
  let localPending = 0
  const animations = new Set<number>()
  let frameTimer: ReturnType<typeof setTimeout> | undefined
  let intersections: ReturnType<typeof setImmediate> | undefined
  let timerLevel = 0
  let closed = false

  function timer(id: number, delay: number) {
    if (delay < 0) {
      clearTimeout(timers.get(id))
      return timers.delete(id)
    }
    // Bound outstanding work, not the lifetime of a tab. HTML timers share
    // a nesting level across chained timeouts and repeating intervals.
    if (closed || timers.size >= 512) return false
    const level = timerLevel + 1
    const timeout = timerLevel > 5 ? Math.max(4, delay) : delay
    timers.set(id, setTimeout(() => {
      timers.delete(id)
      if (closed) return
      timerLevel = level
      try { deliver(id, 'timer') } finally { timerLevel = 0 }
    }, timeout))
    return true
  }

  // Intersection delivery is one task per document, independent of page timer quotas.
  function queueIntersections() {
    if (closed || intersections) return
    intersections = setImmediate(() => {
      intersections = undefined
      deliver(0, 'intersections')
    })
  }

  function animation(id: number, cancel: boolean) {
    if (cancel) return animations.delete(id)
    // The internal animation tick (0) does not consume a script callback.
    if (closed || id && animations.size - Number(animations.has(0)) >= 64) return false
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

  // Only the host input path can replenish one batch. Queued work still
  // counts against the same cap, including aborted jobs waiting for a slot.
  function activate() {
    if (closed) return
    remaining.local = Math.min(localLimit - localPending, remaining.local + concurrency)
    loader?.activate?.()
  }

  function request(id: number, src: string, method: string, redirect: string, rawHeaders = '[]', body?: Uint8Array<ArrayBuffer>, include = false) {
    if (method === 'abort') {
      requests.get(id)?.abort()
      requests.delete(id)
      return
    }
    if (closed || !loader?.request ||
        (method !== 'GET' && method !== 'HEAD' && method !== 'POST') || src.length > 8192) throw new TypeError('Request denied')
    if (redirect !== 'follow' && redirect !== 'error' && redirect !== 'manual') throw new TypeError('Invalid redirect mode')
    const target = webURL(src, address())
    const base = new URL(loader.address)
    const foreign = target.origin !== base.origin
    if (foreign && (method === 'POST' || !publicAsset(target, base))) throw new TypeError('Request denied')
    target.hash = ''
    if (rawHeaders.length > 8192) throw new TypeError('Request headers too large')
    const headers: unknown = JSON.parse(rawHeaders)
    if (!Array.isArray(headers) || !headers.every(pair => Array.isArray(pair) && pair.length === 2 &&
      typeof pair[0] === 'string' && allowedHeader(pair[0]) && typeof pair[1] === 'string')) {
      throw new TypeError('Unsupported request headers')
    }
    const fields = new Headers(headers)
    // CDN bursts must leave both queue slots and a request budget for navigation data.
    const pool = foreign ? 'foreign' : 'local'
    if (!remaining[pool]) throw new TypeError('Request limit exceeded')
    remaining[pool]--
    if (!foreign) localPending++
    const controller = new AbortController()
    const send = () => runRequest(controller.signal, () =>
      loader.request!(target, method, controller.signal, redirect, fields, body, include))
    const pending = foreign ? runForeign(controller.signal, send) : send()
    requests.set(id, controller)
    trace?.({ phase: 'request', event: method })
    function complete(payload?: string, bytes?: Uint8Array) {
      if (!foreign) localPending--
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
    clearImmediate(intersections)
    for (const controller of requests.values()) controller.abort()
    clearTimeout(frameTimer)
    timers.clear()
    requests.clear()
    animations.clear()
  }

  return { timer, animation, queueIntersections, activate, request, close }
}
