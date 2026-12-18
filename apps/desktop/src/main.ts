import sdl from '@kmamal/sdl'
import { Browser } from './browser.ts'
import { address, agentMode } from './options.ts'
import { createFrameScheduler } from './frames.ts'
import type { Action } from './toolbar.ts'

const screen = sdl.video.displays[0]?.usable
const width = Math.min(1000, (screen?.width ?? 1100) - 60)
const height = Math.min(760, (screen?.height ?? 860) - 70)
const browser = await Browser.start(width, height, agentMode)
const win = sdl.video.createWindow({ title: 'Luma', width, height, resizable: true, vsync: false })

function draw() {
  if (win.destroyed || win.minimized || !win.pixelWidth || !win.pixelHeight) return
  if (win.width <= 0 || win.height <= 0) return
  if (browser.width !== win.width || browser.height !== win.height) browser.resize(win.width, win.height)
  const surface = browser.draw(win.pixelWidth, win.pixelHeight)
  win.render(win.pixelWidth, win.pixelHeight, win.pixelWidth * 4, 'rgba32', surface.data())
}

const frames = createFrameScheduler(draw)
const { invalidate } = frames

let lastTitle = ''
function update() {
  if (win.destroyed) return
  const title = (browser.title || new URL(browser.address).hostname) + ' · Luma'
  if (title !== lastTitle) win.setTitle(title)
  lastTitle = title
  for (const error of browser.page.errors.splice(0)) console.error(error)
  invalidate()
}

function navigate(pending: Promise<void>) {
  invalidate()
  pending.then(update).catch(console.error)
}

let cursor = 'arrow'
function move(x: number, y: number) {
  const hover = browser.point(x, y)
  if (cursor !== hover.cursor) {
    sdl.mouse.setCursor(hover.cursor)
    cursor = hover.cursor
  }
  if (hover.changed) invalidate()
}

win.on('resize', frames.resize)
win.on('displayChange', frames.resize)
win.on('expose', invalidate)
win.on('mouseMove', e => move(e.x, e.y))
win.on('mouseButtonDown', e => {
  if (browser.width !== win.width || browser.height !== win.height) frames.present()
  if (e.button === sdl.mouse.BUTTON.LEFT) browser.down(e.x, e.y)
})
win.on('mouseButtonUp', e => {
  if (e.button !== sdl.mouse.BUTTON.LEFT) return
  navigate(browser.up(e.x, e.y).then(() => {
    if (win.destroyed) return
    move(e.x, e.y)
  }))
})
win.on('mouseWheel', e => {
  browser.scrollBy(-e.dy * 28)
  move(e.x, e.y)
  invalidate()
})
win.on('textInput', e => {
  if (!browser.editor) return
  browser.edit('insert', e.text)
  invalidate()
})
win.on('keyDown', e => {
  const shortcut = e.super || e.ctrl
  const key = e.key ?? ''
  if (shortcut && key === 'l') {
    browser.focusAddress()
    invalidate()
    return
  }
  if (key === 'escape') {
    browser.cancel()
    invalidate()
    return
  }
  if (browser.editor && key !== 'f5' && !(shortcut && key === 'r')) {
    if (key === 'return' || key === 'enter') return navigate(browser.enter())
    if (shortcut && key === 'a') browser.edit('selectAll')
    if (shortcut && key === 'v') browser.edit('insert', sdl.clipboard.text)
    if (shortcut && key === 'c' && browser.editor.selected) sdl.clipboard.setText(browser.editor.text)
    if (['home', 'end', 'backspace', 'delete', 'left', 'right'].includes(key)) browser.edit(key)
    invalidate()
    return
  }
  const shortcuts: Record<string, Action> = { left: 'back', right: 'forward', r: 'reload' }
  const action = e.key === 'f5' ? 'reload' : (e.super || e.ctrl || e.alt) && shortcuts[e.key ?? '']
  if (action) {
    navigate(browser.go(action))
    return
  }
  const scroll: Record<string, number> = {
    up: -42, down: 42, pageUp: -browser.height * 0.8, pageDown: browser.height * 0.8, home: -Infinity, end: Infinity,
  }
  const dy = scroll[e.key ?? '']
  if (dy !== undefined) {
    browser.scrollBy(dy)
    invalidate()
  }
})
win.on('close', () => {
  frames.close()
  browser.close()
})
browser.onUpdate = update
if (address) navigate(browser.open(address))
else browser.focusAddress()
update()
