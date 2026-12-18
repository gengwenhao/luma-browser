import { userAgents, webURL } from '../network/index.ts'
import { contains, type Frame } from '../render/index.ts'
import type { RuntimeHost, ScriptRuntime } from '../runtime/index.ts'
import type { CreatePage, Navigation, Page } from './index.ts'
import { discoverSearch, searchURL } from './search.ts'
import { collectResources } from './resources.ts'

export const createPage: CreatePage = async (services, html, width, options) => {
  const { loader, images = new Map(), startedAt = performance.now() } = options
  let height = options.height ?? 0
  loader?.signal.throwIfAborted()
  const doc = services.createDocument(html)
  const [{ pictures, styleBases }, search] = await Promise.all([
    collectResources(doc, loader),
    loader && discoverSearch(doc, loader, services.createDocument),
  ])
  loader?.signal.throwIfAborted()
  const artwork = loader?.artwork ? {
    width, height, address: loader.address, styleBases, load: loader.artwork.bind(loader),
  } : undefined
  const render = await services.createRenderer(doc, pictures ?? images, !!loader, artwork)
  const errors: string[] = []
  const timers = new Map<number, ReturnType<typeof setTimeout>>()
  let frame: Frame
  let version = -1
  let frameCount = 0
  let closed = false
  let pressed: number | undefined
  let edited: number | undefined
  let scriptFailed = false
  let address = loader?.address
  let timerTasks = 0
  let pending: Navigation | undefined

  function takeNavigation() {
    const result = pending
    pending = undefined
    return result
  }

  let runtime: ScriptRuntime | undefined
  const host: RuntimeHost = {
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
    reload() {
      if (address) pending = { address, replace: true }
    },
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
  }

  function commit() {
    if (version === doc.revision) return
    frame = render(width, height)
    version = doc.revision
    frameCount++
  }

  function report(error: unknown) {
    scriptFailed = true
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
    try { runtime?.dispose() } finally { render.dispose?.() }
  }

  const page: Page = {
    doc, errors, hitTest, close, takeNavigation,
    takeErrors() { return errors.splice(0) },
    setFragment(hash: string) {
      if (!address) return
      const url = new URL(address)
      url.hash = hash
      address = url.href
    },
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
    searchURL(id) {
      if (closed || !scriptFailed) return
      return searchURL(doc, frame, search, edited, id)
    },
    input(id: number, value: string) {
      if (closed) return
      const field = frame.targets.find(box => box.field && box.node.nodeId === id)?.node
      if (!field || 'readonly' in field.attrs) return
      edited = id
      field.value = value
      dispatch(id, 'input')
      page.onUpdate?.()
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
        doc.change(node.parent.nodeId, 'open' in node.parent.attrs ? 'remove.open' : 'open', '')
        commit()
      }
      return node
    },
  }

  try {
    loader?.signal.throwIfAborted()
    if (doc.scripts.length) {
      runtime = await services.createRuntime(doc, host)
      loader?.signal.throwIfAborted()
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
