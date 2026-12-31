import { userAgents, webURL } from '../network/index.ts'
import type { RuntimeHost, ScriptRuntime } from '../runtime/index.ts'
import type { CreatePage, Navigation, Page, PageServices, PageOptions } from './index.ts'
import type { PageDocument } from '../dom/index.ts'
import { discoverSearch, searchURL } from './search.ts'
import { collectResources } from './resources.ts'
import { activationTarget, createLayout } from './layout.ts'
import { createTasks } from './tasks.ts'

export const createPage: CreatePage = async (services, html, width, options) => {
  options.loader?.signal.throwIfAborted()
  const doc = services.createDocument(html)
  try {
    return await initialize(services, doc, html, width, options)
  } catch (error) {
    doc.dispose?.()
    throw error
  }
}

async function initialize(services: PageServices, doc: PageDocument, source: string, width: number, options: PageOptions): Promise<Page> {
  const { loader, images = new Map(), startedAt = performance.now() } = options
  let height = options.height ?? 0
  const [{ pictures, styleBases, modules }, search] = await Promise.all([
    collectResources(doc, loader),
    loader && discoverSearch(doc, loader, services.createDocument),
  ])
  loader?.signal.throwIfAborted()
  const artwork = loader?.artwork ? {
    width, height, address: loader.address, styleBases, load: loader.artwork.bind(loader),
  } : undefined
  const render = await services.createRenderer(doc, pictures ?? images, !!loader, artwork)
  const errors: string[] = []
  const messages: { level: string; message: string }[] = []
  function log(level: string, message: string) {
    if (messages.length === 256) messages.shift()
    messages.push({ level, message: message.slice(0, 2048) })
  }
  const { trace } = services
  const layout = createLayout(doc, render, width, height, trace)
  let closed = false
  let pressed: number | undefined
  let edited: number | undefined
  let scriptFailed = false
  let observing = false
  let address = loader?.address
  let pending: Navigation | undefined

  function takeNavigation() {
    const result = pending
    pending = undefined
    return result
  }

  let runtime: ScriptRuntime | undefined
  const tasks = createTasks(loader, () => address ?? 'about:blank', (id, type, payload) => {
    if (closed || runtime?.stopped) return
    dispatch(id, type, payload)
    if (!closed) page.onUpdate?.()
  }, layout.whenPainted, trace)
  const host: RuntimeHost = {
    timer: tasks.timer, animation: tasks.animation, request: tasks.request,
    listen: layout.listen, measure: layout.measure, report, trace,
    onConsole(level, message) {
      log(level, message)
      services.onConsole?.(level, message)
    },
    observe(enabled) { observing = enabled },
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

  function report(error: unknown) {
    scriptFailed = true
    log('error', String(error))
    if (errors.length < 32) errors.push(String(error).replace(/[\u0000-\u001f]/g, ' ').slice(0, 200))
  }

  function notifyObservers() {
    if (observing && runtime && !runtime.stopped) {
      try { runtime.dispatch(0, 'observers') } catch (error) { report(error) }
    }
  }

  let painting: Promise<void> | undefined
  function commit() {
    notifyObservers()
    const next = layout.commit()
    if (!next || next === painting) return
    painting = next
    void next.then(() => { if (!closed) page.onUpdate?.() }, error => { if (!closed) report(error) })
  }

  function dispatch(id: number, type: string, payload?: string) {
    if (closed) return false
    let prevented = false
    trace?.({ phase: 'task', event: type, node: id })
    if (runtime && !runtime.stopped) {
      try { prevented = runtime.dispatch(id, type, payload) } catch (error) { report(error) }
    }
    return finishTask() || prevented
  }

  function finishTask() {
    commit()
    if (page.onNavigate && pending) {
      page.onNavigate(takeNavigation()!)
      return true
    }
    return false
  }

  function hitTest(x: number, y: number) {
    if (closed) return
    return layout.hitTest(x, y)
  }

  function close() {
    if (closed) return
    try { release() } finally { doc.dispose?.() }
  }

  function release() {
    if (closed) return
    closed = true
    tasks.close()
    try { runtime?.dispose() } finally { layout.dispose() }
    trace?.({ phase: 'close' })
  }

  let starting: Promise<void> | undefined
  const page: Page = {
    doc, source, messages, errors, hitTest, close, takeNavigation, whenPainted: layout.whenPainted,
    takeErrors() { return errors.splice(0) },
    clearConsole() { messages.length = 0 },
    async evaluate(command) {
      if (closed || !command.trim()) return
      log('input', command)
      try {
        if (!runtime) {
          starting ??= services.createRuntime(doc, host).then(result => {
            if (closed) result.dispose()
            else runtime = result
          })
          await starting
        }
        if (closed) return
        if (!runtime?.evaluateCommand) throw new Error('Console unavailable')
        trace?.({ phase: 'task', event: 'console' })
        log('result', runtime.evaluateCommand(command))
      } catch (error) {
        log('error', String(error))
      }
      if (!closed) {
        finishTask()
        page.onUpdate?.()
      }
    },
    setFragment(hash: string) {
      if (!address) return
      const url = new URL(address)
      url.hash = hash
      address = url.href
    },
    get address() { return address },
    get frame() { return layout.frame },
    get frameCount() { return layout.frameCount },
    setScroll: layout.setScroll,
    resize(nextWidth: number, nextHeight = height) {
      if (closed || !layout.resize(nextWidth, nextHeight)) return
      height = nextHeight
      pressed = undefined
      dispatch(-1, 'resize')
    },
    searchURL(id) {
      if (closed || !scriptFailed) return
      return searchURL(doc, layout.frame, search, edited, id)
    },
    input(id: number, value: string) {
      if (closed) return
      const field = layout.frame.targets.find(box => box.field && box.node.nodeId === id)?.node
      if (!field || 'readonly' in field.attrs) return
      edited = id
      doc.change(id, 'value', value)
      dispatch(id, 'input')
      page.onUpdate?.()
    },
    pointerDown(x: number, y: number) {
      if (!closed) pressed = layout.eventTarget(x, y)?.nodeId
    },
    pointerUp(x: number, y: number) {
      if (closed) return
      const target = layout.eventTarget(x, y)
      const previous = pressed
      pressed = undefined
      if (!target || target.nodeId !== previous || dispatch(target.nodeId, 'click')) return
      const node = activationTarget(target)
      if (!node) return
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
      for (const [index, script] of doc.scripts.entries()) {
        if (runtime.stopped || pending) break
        trace?.({ phase: 'task', event: 'script' })
        try { runtime.evaluate(script, modules.has(index) ? 'module' : 'global') } catch (error) { report(error) }
      }
      for (const event of ['DOMContentLoaded', 'load']) {
        if (runtime.stopped) break
        trace?.({ phase: 'task', event })
        try { runtime.dispatch(event === 'load' ? -1 : 0, event) } catch (error) { report(error) }
      }
    }
    notifyObservers()
    await layout.commit()
    loader?.signal.throwIfAborted()
    return page
  } catch (error) {
    release()
    throw error
  }
}
