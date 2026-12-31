import { userAgents, webURL } from '../network/index.ts'
import type { RuntimeHost, ScriptRuntime } from '../runtime/index.ts'
import type { CreatePage, Navigation, Page, PageServices, PageOptions } from './index.ts'
import { checked, control, isCheckable, optionDisabled, selectedOptions, selectOptions, textOf,
  type Element, type PageDocument } from '../dom/index.ts'
import { discoverSearch, searchURL } from './search.ts'
import { collectModules, collectResources } from './resources.ts'
import { activationTarget, createLayout } from './layout.ts'
import { pageImages } from './images.ts'
import { pageStorage } from './storage.ts'
import { createTasks } from './tasks.ts'

export const createPage: CreatePage = async (services, html, width, options) => {
  options.loader?.signal.throwIfAborted()
  const doc = services.createDocument(html)
  try {
    // Large documents often contain embedded application state. Limit text shaping
    // separately so a multimegabyte unbroken string cannot exhaust the renderer.
    if (html.length > 2 * 1024 * 1024) {
      let length = 0
      for (const node of doc.elements()) {
        if (node.tag === 'script' || node.tag === 'style') continue
        for (const child of node.children) if (typeof child === 'string') length += child.length
        if (length > 2 * 1024 * 1024) throw new Error('Document text too large')
      }
    }
    return await initialize(services, doc, html, width, options)
  } catch (error) {
    doc.dispose?.()
    throw error
  }
}

async function initialize(services: PageServices, doc: PageDocument, source: string, width: number, options: PageOptions): Promise<Page> {
  const { loader, images = new Map(), startedAt = performance.now() } = options
  let height = options.height ?? 0
  const [{ pictures, styleBases, modules, inlineModules, entries }, search] = await Promise.all([
    collectResources(doc, loader, width),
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
  let activeSelect: Element | undefined
  let watchPress = false
  let pressed: { id: number; suppressMouse: boolean; skipFocus: boolean } | undefined
  let edited: number | undefined
  let scriptFailed = false
  let observing = false
  const resourceLoads = new AbortController()
  let dynamicScripts = 0
  let scrollEvent: NodeJS.Immediate | undefined
  let address = loader?.address
  let pending: Navigation | undefined
  // Only URL and state handles leave the VM. The tab owns cross-document history.
  const history = [{ url: address ?? 'about:blank', hasState: false }]
  let current = 0
  function record(url: string, replace: boolean, hasState = false) {
    const entry = { url, hasState }
    if (replace) history[current] = entry
    else history.splice(++current, Infinity, entry)
    address = url
    page.onHistory?.(url, replace)
  }
  function queueHashChange(oldURL: string, url: string) {
    setImmediate(() => {
      if (closed) return
      dispatch(-1, 'hashchange', JSON.stringify({ oldURL, newURL: url }))
      page.onUpdate?.()
    })
  }

  function fragment(url: string, replace: boolean) {
    const oldURL = address
    if (!oldURL || url === oldURL) return false
    record(url, replace)
    queueHashChange(oldURL, url)
    return true
  }

  function takeNavigation() {
    const result = pending
    pending = undefined
    return result
  }

  let runtime: ScriptRuntime | undefined
  const tasks = createTasks(loader, () => address ?? 'about:blank', (id, type, payload, bytes) => {
    if (closed || runtime?.stopped) return
    dispatch(id, type, payload, bytes)
    if (!closed) page.onUpdate?.()
  }, layout.whenPainted, trace)
  const picturesForPage = pageImages(doc, loader, render, resourceLoads.signal, () => address ?? 'about:blank', (id, type) => {
    dispatch(id, type)
    if (!closed) page.onUpdate?.()
  })
  for (const node of doc.elements()) if (node.tag === 'img') picturesForPage.update(node, width, true)
  // Serialize graph updates so simultaneous imports never see half-loaded dependencies.
  let moduleWork = Promise.resolve()
  function prepareModule(url: string, inline?: string) {
    moduleWork = moduleWork.then(async () => {
      if (closed || modules.has(url)) return
      if (inline) {
        modules.set(url, inline)
        inlineModules.add(url)
      }
      if (loader) await collectModules(loader, modules, inline ? [] : [url], resourceLoads.signal, inline ? url : undefined)
    }).catch(() => { modules.delete(url) })
    return moduleWork
  }
  const host: RuntimeHost = {
    storage: pageStorage(services, options.session ?? doc, address),
    modules, inlineModules, timer: tasks.timer, animation: tasks.animation, request: tasks.request,
    image(id) { picturesForPage.update(doc.node(id), width) },
    loadModule(id, base, name) {
      if (!loader || !/^(?:\.{0,2}\/|https?:)/i.test(name)) throw new TypeError('Unsupported module specifier')
      const url = webURL(name, base)
      if (url.origin !== new URL(loader.address).origin) throw new TypeError('Cross-origin module')
      void prepareModule(url.href).then(() => setImmediate(() => {
        if (closed || runtime?.stopped) return
        dispatch(id, 'module', modules.has(url.href) ? url.href : '')
        page.onUpdate?.()
      }))
    },
    listen(id, enabled, pointer) {
      watchPress ||= pointer
      layout.listen(id, enabled)
    },
    measure: layout.measure, report, trace, loadScript,
    onConsole(level, message) {
      log(level, message)
      services.onConsole?.(level, message)
    },
    observe(enabled) { observing = enabled },
    userAgent: loader?.userAgent ?? userAgents.desktop, startedAt,
    redirectCount: loader?.redirectCount, responseStart: loader?.responseStart, responseEnd: loader?.responseEnd, cookie: loader?.cookie, cookies: loader?.cookies,
    address: () => address ?? 'about:blank',
    reload() {
      if (address) pending = { address, replace: true }
    },
    scroll(y) {
      if (!Number.isFinite(y)) return
      const top = Math.max(0, Math.min(y, layout.maxScroll))
      page.setScroll?.(top)
      page.onScroll?.(top)
    },
    navigate(url, replace) {
      if (!address) return
      const target = webURL(url, address)
      if ((target.href.includes('#') || new URL(address).hash) && target.href.split('#')[0] === address.split('#')[0]) {
        fragment(target.href, replace)
      } else pending = { address: target.href, replace }
    },
    historyLength: () => history.length,
    historyState: () => history[current]!.hasState ? current + 1 : 0,
    go(delta) {
      setImmediate(() => {
        if (closed) return
        if (!page.traverse(delta)) page.onTraverse?.(delta)
      })
    },
    history(url, replace) {
      if (!address) return
      const target = new URL(url, address)
      if (target.origin !== new URL(address).origin || target.username || target.password) {
        throw new Error('History URL must have the same origin')
      }
      record(target.href, replace, true)
    },
  }

  function loadScript(id: number) {
    const node = doc.node(id)
    if (node.tag !== 'script' || ++dynamicScripts > 32) return
    // Never re-enter QuickJS on the caller's stack. Dynamically added scripts run as new tasks.
    const module = node.attrs.type?.trim().toLowerCase() === 'module'
    let url: string
    const load = async () => {
      if (module && !('src' in node.attrs)) {
        url = (address ?? 'about:blank').split('#')[0] + '#inline-' + id
        await prepareModule(url, textOf(node))
        return modules.get(url)
      }
      if (!loader || !address || !node.attrs.src) return
      const target = webURL(node.attrs.src, address)
      if (target.origin !== new URL(loader.address).origin) return
      url = target.href
      if (!module) return loader.text(url, 'script', resourceLoads.signal)
      await prepareModule(url)
      return modules.get(url)
    }
    void load().catch(() => '').then(source => {
      if (closed) return
      setImmediate(() => {
        if (closed || !runtime || runtime.stopped) return
        let success = !!source
        if (source) {
          trace?.({ phase: 'task', event: 'script', node: id })
          try { runtime.evaluate(source, module ? 'module' : 'global', { id, url, module: module ? url : undefined }) }
          catch (error) { report(error); if (module) success = false }
        }
        dispatch(id, success ? 'load' : 'error')
        if (!closed) page.onUpdate?.()
      })
    })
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

  function dispatch(id: number, type: string, payload?: string, bytes?: Uint8Array) {
    if (closed) return false
    let prevented = false
    trace?.({ phase: 'task', event: type, node: id })
    if (runtime && !runtime.stopped) {
      try { prevented = runtime.dispatch(id, type, payload, bytes) } catch (error) { report(error) }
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

  function choose(select: Element, option: Element) {
    if (optionDisabled(option) || !selectOptions(select).includes(option)) return
    const selected = selectedOptions(select).includes(option)
    if (selected && !('multiple' in select.attrs)) return
    doc.change(option.nodeId, 'selected', selected ? '' : '1')
    dispatch(select.nodeId, 'input')
    dispatch(select.nodeId, 'change')
  }

  function selectKey(select: Element, key: string) {
    if (key === 'Tab') { layout.options(); activeSelect = undefined; return false }
    if (key === 'Escape' && layout.menuOpen) { layout.options(); return true }
    if (key === 'Enter' || key === ' ') {
      layout.options(layout.menuOpen ? undefined : select)
      return true
    }
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(key)) return false
    const options = selectOptions(select).filter(node => !optionDisabled(node))
    const selected = selectedOptions(select)[0]
    const index = options.findIndex(node => selected === node)
    const next = key === 'Home' ? 0 : key === 'End' ? options.length - 1 : index + (key === 'ArrowUp' ? -1 : 1)
    const option = options[next]
    if (option) {
      const open = layout.menuOpen
      choose(select, option)
      if (open) layout.options(select)
    }
    return true
  }

  function pointer(x: number, y: number, buttons: number, skipFocus = false) {
    return JSON.stringify({ clientX: x, clientY: y - layout.scrollY, pointerType: 'mouse', pointerId: 1,
      isPrimary: true, buttons, detail: 1, skipFocus })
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
    resourceLoads.abort()
    clearImmediate(scrollEvent)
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
    get historyEntries() { return history.map(item => item.url) },
    traverse(delta) {
      const next = history[current + delta]
      if (closed || !address || !delta || !next) return false
      const oldURL = address
      current += delta
      address = next.url
      page.onHistory?.(address, false, delta)
      dispatch(-1, 'popstate')
      if (!closed && new URL(oldURL).hash !== new URL(next.url).hash) {
        queueHashChange(oldURL, next.url)
      }
      if (!closed) page.onUpdate?.()
      return true
    },
    setFragment(hash: string) {
      if (!address) return
      const url = new URL(address)
      url.hash = hash
      if (fragment(url.href, false)) dispatch(-1, 'popstate')
    },
    get address() { return address },
    get frame() { return layout.frame },
    get frameCount() { return layout.frameCount },
    setScroll(y) {
      if (closed || !layout.setScroll(y) || !runtime) return
      scrollEvent ??= setImmediate(() => {
        scrollEvent = undefined
        dispatch(0, 'scroll')
        if (!closed) page.onUpdate?.()
      })
    },
    resize(nextWidth: number, nextHeight = height) {
      if (closed || !layout.resize(nextWidth, nextHeight)) return
      height = nextHeight
      width = nextWidth
      picturesForPage.resize(width)
      pressed = undefined
      dispatch(-1, 'resize')
    },
    searchURL(id) {
      if (closed || !scriptFailed) return
      return searchURL(doc, layout.frame, search, edited, id)
    },
    key(id, type, key, options) {
      if (activeSelect && !layout.frame.targets.some(box => box.node === activeSelect)) activeSelect = undefined
      const canceled = dispatch(id || activeSelect?.nodeId || 0, type, JSON.stringify({ key, ...options })) ||
        (!id && type === 'keydown' && !!activeSelect && selectKey(activeSelect, key))
      if (!closed) page.onUpdate?.()
      return canceled
    },
    submit(id, fromButton) {
      const form = doc.formOwner(id)
      if (!form) return false
      const canceled = dispatch(form.nodeId, 'submit', JSON.stringify({ submitter: fromButton ? id : 0 }))
      if (!closed) page.onUpdate?.()
      return canceled
    },
    input(id: number, value: string, inputType = 'insertText', data = null) {
      if (closed) return
      const field = layout.frame.targets.find(box => box.field && box.node.nodeId === id)?.node
      if (!field || 'readonly' in field.attrs) return
      const payload = JSON.stringify({ inputType, data })
      if (runtime && dispatch(id, 'beforeinput', payload)) {
        page.onUpdate?.()
        return
      }
      if (closed) return
      edited = id
      doc.change(id, 'value', value)
      dispatch(id, 'input', payload)
      page.onUpdate?.()
    },
    pointerDown(x: number, y: number) {
      if (closed) return
      const target = layout.eventTarget(x, y)
      if (activeSelect && target !== activeSelect && target?.tag !== 'option') {
        layout.options()
        activeSelect = undefined
      }
      pressed = undefined
      if (!target) return
      const id = target.nodeId
      const payload = watchPress && pointer(x, y, 1)
      const suppressMouse = !!payload && dispatch(id, 'pointerdown', payload)
      const skipFocus = suppressMouse || !!payload && dispatch(id, 'mousedown', payload)
      if (!closed) pressed = { id, suppressMouse, skipFocus }
    },
    pointerUp(x: number, y: number) {
      if (closed) return
      const target = layout.eventTarget(x, y)
      const previous = pressed
      pressed = undefined
      if (!target) return
      const point = pointer(x, y, 0, previous?.skipFocus)
      if (watchPress) {
        dispatch(target.nodeId, 'pointerup', point)
        if (!previous?.suppressMouse) dispatch(target.nodeId, 'mouseup', point)
      }
      if (closed || target.nodeId !== previous?.id || dispatch(target.nodeId, 'click', point)) return
      if (activeSelect && target.tag === 'option') {
        layout.options()
        choose(activeSelect, target)
        return activeSelect
      }
      const node = activationTarget(target)
      if (node?.tag === 'select') {
        activeSelect = node
        layout.options(layout.menuOpen ? undefined : node)
        return node
      }
      if (previous.skipFocus && node && control(node) === 'text') return
      if (!node) return
      if ((!runtime || runtime.stopped) && isCheckable(node)) {
        doc.change(node.nodeId, 'checked', node.attrs.type?.toLowerCase() === 'radio' || !checked(node) ? '1' : '')
        commit()
      }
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
        const entry = entries[index]!
        try { runtime.evaluate(script, entry.module ? 'module' : 'global', entry) } catch (error) { report(error) }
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
