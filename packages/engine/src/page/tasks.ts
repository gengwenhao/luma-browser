import { webURL, type NetworkDocument } from '../network/index.ts'
import type { Trace } from '../runtime/index.ts'

type Deliver = (id: number, type: string, payload?: string) => void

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

  function request(id: number, src: string, method: string) {
    if (method === 'abort') {
      requests.get(id)?.abort()
      requests.delete(id)
      return
    }
    if (closed || !loader?.request || requests.size >= 8 || ++networkTasks > 64 ||
        (method !== 'GET' && method !== 'HEAD') || src.length > 8192) throw new TypeError('Request denied')
    const target = webURL(src, address())
    if (target.origin !== new URL(loader.address).origin) throw new TypeError('Request denied')
    target.hash = ''
    const controller = new AbortController()
    const pending = loader.request(target, method, controller.signal)
    requests.set(id, controller)
    trace?.({ phase: 'request', event: method })
    function complete(payload?: string) {
      if (closed || !requests.delete(id)) return
      // Move the completion out of Node's Promise queue into a separate page task.
      setImmediate(() => { if (!closed) deliver(id, 'fetch', payload) })
    }
    void pending.then(response => complete(JSON.stringify(response)), () => complete())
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
