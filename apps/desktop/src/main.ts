import sdl from '@kmamal/sdl'
import { createEngine } from '@luma/engine'
import { appIcon } from './mark.ts'
import { Browser, type TabState } from './browser.ts'
import { pageKey, shortcut, type Command } from './commands.ts'
import { Downloads, fileName, revealFile, suggestedName } from './downloads.ts'
import { startPage } from './library.ts'
import { macBridge } from './mac.ts'
import { menuItems, type MenuItem } from './menu.ts'
import { address, agentMode, engineOptions } from './options.ts'
import { Panels } from './panels.ts'
import { Profile, profileDirectory } from './profile.ts'
import { createFrameScheduler } from './frames.ts'
import { sameHit, tabHeight, tabStrip, type TabHit } from './tabs.ts'
import { inAddress } from './toolbar.ts'

const screen = sdl.video.displays[0]?.usable
const width = Math.min(1000, (screen?.width ?? 1100) - 60)
const height = Math.min(760, (screen?.height ?? 860) - 70)
const icon = appIcon(128)

function session(profile: Profile) {
  const downloads = new Downloads(profile)
  const updates = new Set<() => void>()
  downloads.onUpdate = () => updates.forEach(update => update())
  return { profile, downloads, updates, engine: createEngine({ ...engineOptions, loadDocument: profile.loadDocument }) }
}
const normal = session(new Profile(profileDirectory()))
let incognito: ReturnType<typeof session> | undefined

const pollMac = process.platform === 'darwin' ? macBridge() : undefined
let quitting = false
let opening = 0

function waitForWindow() {
  if (!pollMac || quitting || opening || sdl.video.windows.length) return
  const timer = setInterval(() => {
    const action = pollMac()
    if (!action) return
    clearInterval(timer)
    if (action === 'quit') return
    const tab = action === 'restore' ? normal.profile.closed.shift() : undefined
    void openWindow(tab, action === 'private')
  }, 40)
}

async function openWindow(initial?: string | TabState, privateMode = false) {
  const group = privateMode ? incognito ??= session(new Profile()) : normal
  const { profile, engine, downloads } = group
  opening++
  let browser: Browser
  try {
    browser = await Browser.start(width, height - tabHeight, agentMode, engine, startPage)
  } finally { opening-- }
  if (quitting) return browser.close()
  const tabs = [browser]
  const pageKeys = new Map<number, Browser['page']>()
  let canceledText: number | undefined
  let tabHover: TabHit | undefined
  let pressed: TabHit | undefined
  let panel: Panels | undefined
  let panelPressed = false
  let lastQuery = ''
  const strip = () => tabStrip(tabs, browser, tabHover, privateMode)
  const win = sdl.video.createWindow({ title: 'Luma', width, height, resizable: true, vsync: false })
  win.setIcon(128, 128, 128 * 4, 'rgba32', icon.data())

  function needsResize() {
    return browser.width !== win.width || browser.height !== Math.max(1, win.height - tabHeight)
  }

  function draw() {
    if (win.destroyed || win.minimized || !win.pixelWidth || !win.pixelHeight) return
    if (win.width <= 0 || win.height <= 0) return
    if (needsResize()) browser.resize(win.width, Math.max(1, win.height - tabHeight))
    const { pixelWidth, pixelHeight } = win
    const canvas = browser.draw(pixelWidth, pixelHeight, strip())
    panel?.paint(canvas.getContext('2d'))
    win.render(pixelWidth, pixelHeight, pixelWidth * 4, 'rgba32', canvas.data())
  }

  const frames = createFrameScheduler(draw)
  const { invalidate } = frames
  group.updates.add(invalidate)
  let lastTitle = ''
  function update() {
    if (win.destroyed) return
    const title = (browser.title || new URL(browser.address).hostname) + (privateMode ? ' · 隐私' : '') + ' · Luma'
    if (title !== lastTitle) win.setTitle(title)
    lastTitle = title
    if (profile.warning) browser.status = profile.warning
    invalidate()
  }

  function navigate(pending: Promise<void>) {
    invalidate()
    pending.then(update).catch(error => {
      browser.status = '操作未完成'
      console.error(error)
      invalidate()
    })
  }

  function dismiss() {
    if (panel?.kind === 'find') {
      lastQuery = panel.editor.text
      browser.find = undefined
    }
    panel = undefined
    invalidate()
  }

  function zoom(step: -1 | 0 | 1) {
    browser.changeZoom(step)
    if (!panel && !browser.loading) browser.status = '网页缩放 ' + browser.zoom + '%'
    invalidate()
  }

  function copy(value: string) {
    sdl.clipboard.setText(value)
    if (!browser.loading) browser.status = '已复制'
  }

  function show(view: ConstructorParameters<typeof Panels>[2]) {
    dismiss()
    if (typeof view === 'string') browser.editor = undefined
    panel = new Panels(browser, {
      profile, downloads, copy, zoom,
      open(name, value) {
        if (name === 'downloads') {
          void revealFile(value).catch(() => { dismiss(); browser.status = '无法定位文件' })
        } else {
          dismiss()
          navigate(browser.open(value))
        }
      },
    }, view, view === 'find' ? lastQuery : '')
    panel.dismiss = dismiss
    invalidate()
  }

  function select(tab: Browser) {
    dismiss()
    browser = tab
    pageKeys.clear()
    canceledText = undefined
    tabHover = pressed = undefined
    if (needsResize()) frames.present()
    update()
  }

  function cycle(direction: number) {
    const next = tabs.indexOf(browser) + direction
    select(tabs[(next + tabs.length) % tabs.length]!)
  }

  function connect(tab: Browser) {
    tab.onUpdate = () => { if (tab === browser) update() }
    tab.onVisit = (url, title) => {
      profile.add('history', url, title)
      if (tab === browser) dismiss()
    }
    tab.onNewTab = url => navigate(newTab(url))
    tab.onDownload = file => {
      void downloads.save(fileName(file), file.response)
      if (!win.destroyed) show('downloads')
    }
  }

  async function newTab(target?: string | TabState, background = false) {
    const tab = await Browser.start(browser.width, browser.height, agentMode, engine, startPage)
    if (win.destroyed) return tab.close()
    connect(tab)
    tabs.push(tab)
    if (!target) tab.focusAddress()
    if (!background) select(tab)
    else invalidate()
    if (typeof target === 'string') await tab.open(target)
    else if (target) await tab.restore(target)
  }

  function closeTab(tab: Browser) {
    profile.closed.unshift(tab.snapshot())
    if (profile.closed.length > 25) profile.closed.pop()
    if (tabs.length === 1) return win.destroy()
    const index = tabs.indexOf(tab)
    tabs.splice(index, 1)
    tab.close()
    select(tab === browser ? tabs[Math.min(index, tabs.length - 1)]! : browser)
  }

  function command(action: Command | number) {
    if (action === 'findNext' || action === 'findPrevious') {
      if (panel?.kind !== 'find') show('find')
      panel?.key('enter', action === 'findPrevious')
      return invalidate()
    }
    if (action === 'find' && panel?.kind === 'find') {
      panel.editor.key('selectAll')
      return invalidate()
    }
    if (action === 'console' && panel?.kind === 'console') return dismiss()
    dismiss()
    if (typeof action === 'number') return select((action === 9 ? tabs.at(-1) : tabs[action - 1]) ?? browser)
    switch (action) {
      case 'new': return navigate(newTab())
      case 'private': case 'window': return navigate(openWindow(undefined, action === 'private'))
      case 'close': return closeTab(browser)
      case 'closeWindow': return win.destroy()
      case 'quit':
        quitting = true
        return [...sdl.video.windows].forEach(window => window.destroy())
      case 'minimize': return win.minimize()
      case 'fullscreen': return win.setFullscreen(!win.fullscreen)
      case 'previous': return cycle(-1)
      case 'next': return cycle(1)
      case 'duplicate': return navigate(newTab(browser.snapshot()))
      case 'restore': {
        const state = profile.closed.shift()
        if (state) navigate(newTab(state))
        return
      }
      case 'moveLeft': case 'moveRight': {
        const i = tabs.indexOf(browser)
        const j = i + (action === 'moveLeft' ? -1 : 1)
        if (tabs[j]) [tabs[i], tabs[j]] = [tabs[j], browser]
        return
      }
      case 'otherTabs': case 'rightTabs': {
        const closing = action === 'otherTabs' ? tabs.filter(tab => tab !== browser) : tabs.slice(tabs.indexOf(browser) + 1)
        for (const tab of closing.reverse()) closeTab(tab)
        return
      }
      case 'address': case 'search': return browser.focusAddress(action === 'search')
      case 'back': case 'forward': case 'reload': case 'home': return navigate(browser.go(action))
      case 'larger': return zoom(1)
      case 'smaller': return zoom(-1)
      case 'reset': return zoom(0)
      case 'bookmark': {
        if (browser.address === startPage) return
        const url = browser.address
        const saved = profile.library.bookmarks.some(item => item.url === url)
        if (saved) profile.remove('bookmarks', url)
        else profile.add('bookmarks', url, browser.title)
        browser.status = saved ? '已移除书签' : privateMode ? '已添加书签，仅本次隐私会话有效' : '已添加书签'
        return update()
      }
      case 'menu': return menu(menuItems(browser, profile, command).main)
      case 'clearCookies': return menu([
        { label: '清除当前会话的 Cookie 并退出登录', run: () => { profile.clearCookies(); update() } },
        { label: '取消', run: dismiss },
      ])
      case 'save': {
        const name = suggestedName(browser.title || 'page') + '.html'
        void downloads.save(name, new Response(browser.page.source))
        return show('downloads')
      }
      case 'history':
        if (privateMode) { browser.status = '隐私窗口不记录浏览历史'; return }
        return show(action)
      default: return show(action)
    }
  }

  function menu(items: MenuItem[], x = win.width, y = tabHeight) {
    show({ items: items.map(item => ({ ...item, run() { dismiss(); item.run() } })), x, y })
  }

  function context(x: number, y: number) {
    const target = strip().hit(x, y)
    if (target && (target.action === 'select' || target.action === 'close')) select(target.tab)
    const items = menuItems(browser, profile, command)
    if (y < tabHeight) return menu(items.tab, x, y)
    if (inAddress(win.width, x, y - tabHeight)) {
      return menu([
        { label: '复制网址', run: () => copy(browser.address) },
        { label: '粘贴并访问', run: () => {
          browser.focusAddress()
          browser.edit('insert', sdl.clipboard.text)
          navigate(browser.enter())
        } },
      ], x, y)
    }
    const link = browser.linkAt(x, y - tabHeight)
    if (!link) return menu(items.page, x, y)
    menu([
      { label: '在新标签页中打开链接', run: () => navigate(newTab(link, true)) },
      { label: '在新窗口中打开链接', run: () => navigate(openWindow(link, privateMode)) },
      { label: '链接另存为…', disabled: link.startsWith('luma://'), run: () => navigate(browser.saveLink(link)) },
      { label: '复制链接地址', run: () => copy(link) },
    ], x, y)
  }

  let cursor = 'arrow'
  function move(x: number, y: number) {
    const over = panel?.inside(x, y)
    if (panel?.hover(x, y)) invalidate()
    const next = !over && y < tabHeight ? strip().hit(x, y) : undefined
    const hover = over ? { cursor: panel?.hit(x, y) ? 'hand' as const : 'arrow' as const, changed: false }
      : browser.point(x, y - tabHeight)
    if (!sameHit(next, tabHover)) invalidate()
    tabHover = next
    if (next) hover.cursor = 'hand'
    if (cursor !== hover.cursor) {
      sdl.mouse.setCursor(hover.cursor)
      cursor = hover.cursor
    }
    if (hover.changed) invalidate()
  }

  win.on('resize', frames.resize)
  win.on('displayChange', frames.resize)
  win.on('expose', invalidate)
  win.on('blur', () => {
    pageKeys.clear()
    canceledText = undefined
    if (panel?.menu) dismiss()
  })
  win.on('mouseMove', e => move(e.x, e.y))
  win.on('mouseButtonDown', e => {
    if (needsResize()) frames.present()
    if (e.button === sdl.mouse.BUTTON.RIGHT) return context(e.x, e.y)
    const target = e.y < tabHeight ? strip().hit(e.x, e.y) : undefined
    if (e.button === sdl.mouse.BUTTON.MIDDLE && target) {
      if (target.action === 'select' || target.action === 'close') closeTab(target.tab)
      return
    }
    if (e.button === sdl.mouse.BUTTON.LEFT && panel) {
      panelPressed = !!panel.inside(e.x, e.y) || !!panel.menu
      if (!panel.inside(e.x, e.y)) dismiss()
      if (panelPressed) return
    }
    const state = sdl.keyboard.getState(), code = sdl.keyboard.SCANCODE
    const mod = state[code.LCTRL] || state[code.RCTRL] || state[code.LGUI] || state[code.RGUI]
    const shift = state[code.LSHIFT] || state[code.RSHIFT]
    if (mod || shift || e.button === sdl.mouse.BUTTON.MIDDLE) {
      const link = browser.linkAt(e.x, e.y - tabHeight)
      if (link) {
        panelPressed = e.button === sdl.mouse.BUTTON.LEFT
        if (shift && !mod) navigate(openWindow(link, privateMode))
        else navigate(newTab(link, !shift))
        return
      }
    }
    if (e.button !== sdl.mouse.BUTTON.LEFT) return
    pressed = target
    if (!pressed) browser.down(e.x, e.y - tabHeight)
  })
  win.on('mouseButtonUp', e => {
    if (e.button !== sdl.mouse.BUTTON.LEFT) return
    if (panelPressed) {
      panelPressed = false
      panel?.hit(e.x, e.y)?.run()
      return invalidate()
    }
    const start = pressed
    pressed = undefined
    if (start) {
      if (!sameHit(start, strip().hit(e.x, e.y))) return
      if (start.action === 'close') return closeTab(start.tab)
      if (start.action === 'select') return select(start.tab)
      return command(start.action)
    }
    navigate(browser.up(e.x, e.y - tabHeight).then(() => {
      if (!win.destroyed) move(e.x, e.y)
    }))
  })
  win.on('mouseWheel', e => {
    if (panel && (panel.menu || panel.inside(e.x, e.y))) {
      panel.scroll(-Math.sign(e.dy) * 3)
      return invalidate()
    }
    if (e.y < tabHeight) {
      if (tabs.length > 1 && e.dy) cycle(-Math.sign(e.dy))
      return
    }
    browser.wheel(e.x, e.y - tabHeight, e.dx * 28, -e.dy * 28)
    move(e.x, e.y)
    invalidate()
  })

  function edit(key: string, value = '', shift = false) {
    if (panel) panel.edit(key, value, shift)
    else browser.edit(key, value, shift)
    invalidate()
  }
  win.on('textInput', e => {
    if (canceledText === undefined || panel || !browser.editor?.fieldId) edit('insert', e.text)
  })
  win.on('keyUp', e => {
    if (canceledText === e.scancode) canceledText = undefined
    const page = pageKeys.get(e.scancode)
    pageKeys.delete(e.scancode)
    if (page !== browser.page || panel || browser.editor && !browser.editor.fieldId) return
    const input = pageKey(e)
    if (input) page.key(browser.editor?.fieldId ?? 0, 'keyup', input.key, input)
  })
  win.on('keyDown', e => {
    canceledText = undefined
    const mod = e.super || e.ctrl
    const key = e.key ?? ''
    const editor = panel?.editor ?? browser.editor
    const action = shortcut(e, !!editor)
    if (action !== undefined) {
      if (e.repeat && !['larger', 'smaller', 'previous', 'next', 'findNext', 'findPrevious'].includes(String(action))) return
      return command(action)
    }
    const enter = key === 'return' || key === 'enter'
    // Field submission already dispatches Enter around the default action.
    if (!panel && (!editor || editor.fieldId && !enter)) {
      const input = pageKey(e)
      if (input) {
        pageKeys.set(e.scancode, browser.page)
        if (browser.page.key(editor?.fieldId ?? 0, 'keydown', input.key, input)) {
          canceledText = e.scancode
          return
        }
      }
    }
    if (key === 'escape') {
      if (panel) return dismiss()
      if (win.fullscreen && !browser.editor && !browser.loading) return win.setFullscreen(false)
      browser.cancel()
      return invalidate()
    }
    if (panel && (enter || ['up', 'down', 'pageUp', 'pageDown'].includes(key))) {
      panel.key(key, !!e.shift)
      return invalidate()
    }
    if (panel?.menu) return
    if (editor) {
      if (enter) {
        if (!editor.fieldId && (e.alt || e.super)) {
          const value = browser.typedAddress()
          if (value) navigate(newTab(value, !!e.super && !e.shift))
          return
        }
        return navigate(browser.enter())
      }
      if (mod && key === 'a') return edit('selectAll')
      if (mod && key === 'v') return edit('insert', sdl.clipboard.text)
      if (mod && (key === 'x' || key === 'c') && editor.selected && !browser.password) {
        sdl.clipboard.setText(editor.selection)
        if (key === 'x') edit('insert')
        return
      }
      if (mod && key === 'z') return edit(e.shift ? 'redo' : 'undo')
      if (e.ctrl && key === 'y') return edit('redo')
      if (e.super && (key === 'left' || key === 'right')) return edit(key === 'left' ? 'home' : 'end', '', !!e.shift)
      if (['home', 'end', 'backspace', 'delete', 'left', 'right'].includes(key)) edit(key, '', !!e.shift)
      return
    }
    const page = browser.viewportHeight * 0.85
    const scroll: Record<string, number> = {
      up: -42, down: 42, pageUp: -page, pageDown: page, space: e.shift ? -page : page, home: -Infinity, end: Infinity,
    }
    const dy = scroll[key]
    if (dy !== undefined) {
      browser.scrollBy(dy)
      invalidate()
    }
  })
  win.on('close', () => {
    frames.close()
    group.updates.delete(invalidate)
    if (group === incognito && !group.updates.size) incognito = undefined
    for (const tab of tabs) tab.close()
    waitForWindow()
  })
  connect(browser)
  if (initial) navigate(typeof initial === 'string' ? browser.open(initial) : browser.restore(initial))
  else browser.focusAddress()
  update()
}

await openWindow(address)
