import { createDocument } from '../dom/index.ts'
import { createRenderer, contains, type Frame, type ImageFiles } from '../render/index.ts'
import { createRuntime } from '../runtime/index.ts'
import { loadDocument, redirectURL, userAgents, webURL, type AgentMode, type NetworkDocument } from '../network/index.ts'
import { collectResources } from './resources.ts'

export type Page = Awaited<ReturnType<typeof openPage>>

export async function openURL(url: string, width: number, height: number, cancel: AbortSignal, mode?: AgentMode) {
  for (let hop = 0; hop <= 5; hop++) {
    const startedAt = performance.now()
    const loader = await loadDocument(url, cancel, mode)
    const page = await openPage(loader.html, width, { height, loader, startedAt })
    const next = page.takeNavigation()
    if (!next) return page
    page.close()
    url = redirectURL(next.address, page.address!).href
  }
  throw new Error('Too many script redirects')
}

type Navigation = { address: string; replace: boolean }
type Options = { height?: number; images?: ImageFiles; loader?: NetworkDocument; startedAt?: number }

export async function openPage(html: string, width: number, options: Options = {}) {
  const { loader, images = new Map(), startedAt = performance.now() } = options
  let height = options.height ?? 0
  const doc = createDocument(html)
  const pictures = await collectResources(doc, loader)
  loader?.signal.throwIfAborted()
  const render = await createRenderer(doc, pictures ?? images, !!loader)
  loader?.signal.throwIfAborted()
  const errors: string[] = []
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let frame: Frame
  let version = -1
  let frameCount = 0
  let closed = false
  let pressed: number | undefined
  let address = loader?.address
  let timerTasks = 0
  let pending: Navigation | undefined

  function takeNavigation() {
    const result = pending
    pending = undefined
    return result
  }

  const runtime = doc.scripts.length ? await createRuntime(doc, {
    timer(id, delay) {
      if (delay < 0) {
        clearTimeout(timers.get(id))
        return timers.delete(id)
      }
      if (closed || timers.size >= 64 || ++timerTasks > 512) return false
      timers.set(id, setTimeout(() => {
        timers.delete(id)
        if (closed || runtime?.stopped) return
        dispatch(id, 'timer')
        page.onUpdate?.()
      }, Math.min(delay, 60000)))
      return true
    },
    userAgent: loader?.userAgent ?? userAgents.desktop, startedAt,
    address: () => address ?? 'about:blank',
    navigate(url, replace) {
      if (!address) return
      const target = webURL(url, address)
      if (target.hash && target.href.split('#')[0] === address.split('#')[0]) {
        address = target.href
        page.onHistory?.(address, replace)
      } else pending = { address: target.href, replace }
    },
    history(url, replace) {
      if (!address) return
      const target = new URL(url, address)
      if (target.origin !== new URL(address).origin || target.username || target.password) {
        throw new Error('History URL must have the same origin')
      }
      address = target.href
      page.onHistory?.(address, replace)
    },
  }) : undefined

  function commit() {
    if (version === doc.revision) return
    frame = render(width, height)
    version = doc.revision
    frameCount++
  }

  function report(error: unknown) {
    if (errors.length < 32) errors.push(String(error).replace(/[\u0000-\u001f]/g, ' ').slice(0, 200))
  }

  function dispatch(id: number, type: string) {
    if (closed || !runtime || runtime.stopped) return false
    let prevented = false
    try { prevented = runtime.dispatch(id, type) } catch (error) { report(error) }
    // A click and the Promise callbacks it creates share one layout pass.
    if (!runtime.stopped) commit()
    if (page.onNavigate && pending) {
      page.onNavigate(takeNavigation()!)
      return true
    }
    return prevented
  }

  function hitTest(x: number, y: number) {
    if (closed) return
    return frame.targets.findLast(box => contains(box, x, y))?.node
  }

  function close() {
    if (closed) return
    closed = true
    for (const timer of timers.values()) clearTimeout(timer)
    timers.clear()
    runtime?.dispose()
  }

  const page = {
    doc, errors, hitTest, close, takeNavigation,
    onNavigate: undefined as ((navigation: Navigation) => void) | undefined,
    setFragment(hash: string) {
      if (!address) return
      const url = new URL(address)
      url.hash = hash
      address = url.href
    },
    onUpdate: undefined as (() => void) | undefined,
    onHistory: undefined as ((url: string, replace: boolean) => void) | undefined,
    get address() { return address },
    get frame() { return frame },
    get frameCount() { return frameCount },
    resize(nextWidth: number, nextHeight = height) {
      if (closed || (nextWidth === width && nextHeight === height)) return
      height = nextHeight
      width = nextWidth
      pressed = undefined
      version = -1
      commit()
    },
    input(id: number, value: string) {
      if (closed) return
      doc.node(id).value = value
      dispatch(id, 'input')
    },
    pointerDown(x: number, y: number) {
      pressed = hitTest(x, y)?.nodeId
    },
    pointerUp(x: number, y: number) {
      const node = hitTest(x, y)
      const previous = pressed
      pressed = undefined
      if (!node || node.nodeId !== previous || dispatch(node.nodeId, 'click')) return
      if (node.tag === 'summary' && node.parent?.tag === 'details') {
        const attrs = node.parent.attrs
        if ('open' in attrs) delete attrs.open
        else attrs.open = ''
        doc.revision++
        commit()
      }
      return node
    },
  }

  try {
    if (runtime) {
      for (const script of doc.scripts) {
        if (runtime.stopped || pending) break
        try { runtime.evaluate(script) } catch (error) { report(error) }
      }
      for (const event of ['DOMContentLoaded', 'load']) {
        if (runtime.stopped) break
        try { runtime.dispatch(event === 'load' ? -1 : 0, event) } catch (error) { report(error) }
      }
    }
    commit()
    return page
  } catch (error) {
    close()
    throw error
  }
}
