import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Also run this test with the runtime and application tree from a release archive.
const root = process.argv[2] ? pathToFileURL(resolve(process.argv.splice(2, 1)[0]) + '/') : new URL('../', import.meta.url)
const require = createRequire(new URL('apps/desktop/package.json', root))
const { tabHeight } = await import(new URL('apps/desktop/src/tabs.ts', root))
// Hidden windows alone don't stop SDL from activating the app on macOS.
if (process.platform === 'darwin') process.env.SDL_MAC_BACKGROUND_APP = '1'
const sdl = require('@kmamal/sdl')
const { createCanvas } = require('@napi-rs/canvas')
const image = createCanvas(120, 40)
const ink = image.getContext('2d')
ink.fillStyle = '#3e61c6'
ink.fillRect(0, 0, 120, 40)
const createWindow = sdl.video.createWindow.bind(sdl.video)
sdl.video.createWindow = options => createWindow({ ...options, visible: false })

const profile = mkdtempSync(resolve(tmpdir(), 'luma-e2e-'))
process.env.LUMA_PROFILE_DIR = profile
const requests = []
let pending
const server = createServer((req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1')
  requests.push(url)
  const send = (type, body) => res.writeHead(200, { 'Content-Type': type + '; charset=utf-8' }).end(body)
  switch (url.pathname) {
    case '/go': return res.writeHead(302, { Location: '/app' }).end()
    case '/app': return send('text/html', `<!doctype html><title>Ready</title>
      <link rel="stylesheet" href="/site.css"><button>Save</button>
      <img src="/banner.png"><form action="/submit"><input name="term"></form><script src="/app.js"></script>`)
    case '/banner.png': return send('image/png', image.toBuffer('image/png'))
    case '/site.css': return send('text/css', `
      html { background: #b92132 } html.done { background: #128c42 }
      img { position: absolute; top: 240px; left: 40px; width: 120px; height: 100px; object-fit: contain }
      button { position: absolute; top: 40px; left: 40px; width: 144px; height: 48px }
      input { position: absolute; top: 120px; left: 40px; width: 240px; height: 40px }
      @media (max-width: 640px) { html.done { background: #295cbd } button { left: 300px } }`)
    case '/app.js': return send('text/javascript', `
      document.querySelector('button').addEventListener('click', () => {
        Promise.resolve().then(() => {
          document.documentElement.classList.add('done')
          document.title = 'Saved'
        })
        setTimeout(() => { document.title = 'Timer finished' }, 200)
      })`)
    case '/submit': return send('text/html', '<title>Submitted</title><p>OK</p>')
    case '/late': pending = res; return
    case '/tools': return send('text/html', '<title>Tools</title><style>html{background:#254975}</style>' +
      '<a href="/linked" style="display:block;width:160px;height:44px">Open</a><p>Find alpha twice. Alpha.</p>')
    case '/linked': return send('text/html', '<title>Linked</title><p>Opened</p>')
    case '/session': return res.writeHead(200, { 'Content-Type': 'text/html', 'Set-Cookie': 'session=qa; HttpOnly' })
      .end('<title>Session</title>')
    case '/who': return send('text/html', '<title>' + (req.headers.cookie ? 'Known' : 'Guest') + '</title>')
    default: return res.writeHead(404).end()
  }
})

server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const count = path => requests.filter(url => url.pathname === path).length
let win, color, center, letterbox, panelColor, draws = 0
const titles = []
async function until(check, message) {
  const limit = Date.now() + 8000
  while (!check()) {
    if (Date.now() > limit) assert.fail(message + ', title=' + win.title + ', pixel=' + color)
    await sleep(10)
  }
}
function emit(type, fields) { win.emit(type, { type, ...fields }) }
function key(key, ctrl = false, shift = false) { emit('keyDown', { key, ctrl, shift }) }
function cmd(key, modifiers = {}) { emit('keyDown', { key, super: 1, ...modifiers }) }
async function redraw() {
  const previous = draws
  await until(() => draws > previous, 'Window redraw')
}
function library() { return JSON.parse(readFileSync(resolve(profile, 'library.json'), 'utf8')) }
function open(path) {
  key('l', true)
  emit('textInput', { text: origin + path })
  key('return')
}
function click(x, y) { clickWindow(x, y + tabHeight) }
function clickWindow(x, y) {
  const data = { x, y, button: sdl.mouse.BUTTON.LEFT }
  emit('mouseButtonDown', data)
  emit('mouseButtonUp', data)
}

try {
  await import(new URL('apps/desktop/src/main.ts', root))
  win = sdl.video.windows[0]
  assert.ok(win && !win.visible)
  const primary = win
  const render = primary.render.bind(win)
  primary.render = (width, height, stride, format, data, ...rest) => {
    assert.equal(format, 'rgba32')
    assert.equal(width, primary.pixelWidth)
    assert.equal(height, primary.pixelHeight)
    render(width, height, stride, format, data, ...rest)
    // Sample the background in device pixels, including on Retina displays.
    function pixel(x, y) {
      y += tabHeight
      const offset = Math.floor(y * height / primary.height) * stride + Math.floor(x * width / primary.width) * 4
      return Buffer.from(data.subarray(offset, offset + 3)).toString('hex')
    }
    draws++
    panelColor = pixel(primary.width - 21, 103)
    color = pixel(345, 260)
    center = pixel(90, 345)
    letterbox = pixel(90, 302)
    if (titles.at(-1) !== primary.title) titles.push(primary.title)
  }
  emit('expose')
  await until(() => color && win.title === '新标签页 · Luma', 'Start page')
  open('/go')
  await until(() => win.title === 'Ready · Luma' && color === 'b92132', 'Redirect and CSS')
  assert.equal(count('/app.js'), 1)
  assert.equal(count('/site.css'), 1)
  console.log('PASS SDL window, local HTTP redirect and stylesheet')

  assert.equal(count('/banner.png'), 1)
  assert.equal(center, '3e61c6')
  assert.equal(letterbox, 'b92132')
  console.log('PASS image aspect ratio and letterboxing')

  click(80, 115)
  await until(() => color === '128c42' && win.title === 'Timer finished · Luma', 'Click and timer')
  assert.ok(titles.includes('Saved · Luma'))
  console.log('PASS click, QuickJS, Promise, timer and pixels')

  for (let i = 0; i < 40; i++) {
    const width = 950 - i * 10
    win.setSize(width, 540)
    emit('resize', { width, height: 540 })
    if (width === 630) {
      // Still dragging. The narrow media query must already apply before the next resize.
      await sleep(24)
      win.setSize(625, 540)
      emit('resize', { width: 625, height: 540 })
      assert.equal(color, '295cbd')
    }
  }
  await until(() => win.width === 560 && win.height === 540 && color === '295cbd', 'Final viewport')
  click(80, 115)
  await sleep(45)
  assert.equal(win.title, 'Timer finished · Luma')
  click(352, 115)
  await until(() => win.title === 'Saved · Luma', 'Hit testing after resize')
  console.log('PASS live resize, media query and updated hit targets')

  cmd('-')
  cmd('-')
  await until(() => color === '128c42', 'Zoom out across CSS breakpoint')
  cmd('0')
  await until(() => color === '295cbd', 'Reset zoom')
  assert.equal(count('/app'), 1)
  console.log('PASS zoom changes CSS viewport without reloading the document')

  click(115, 191)
  emit('textInput', { text: '中文 Luma' })
  key('return')
  await until(() => win.title === 'Submitted · Luma', 'Submit')
  assert.equal(requests.find(url => url.pathname === '/submit')?.searchParams.get('term'), '中文 Luma')
  await sleep(250)
  assert.equal(win.title, 'Submitted · Luma')
  console.log('PASS Unicode form and retired timers')

  key('left', true)
  await until(() => win.title === 'Ready · Luma', 'Back')
  key('right', true)
  await until(() => win.title === 'Submitted · Luma', 'Forward')
  const before = count('/submit')
  key('f5')
  await until(() => count('/submit') > before, 'Reload')
  open('/late')
  await until(() => pending, 'Slow request')
  key('escape')
  await until(() => pending.destroyed, 'Cancel')
  assert.equal(win.title, 'Submitted · Luma')
  clickWindow(265, 22)
  await until(() => win.title === '新标签页 · Luma', 'New tab')
  clickWindow(60, 22)
  await until(() => win.title === 'Submitted · Luma', 'Return to existing tab')
  assert.equal(count('/submit'), before + 1)
  key('tab', true)
  pending = undefined
  open('/late')
  await until(() => pending, 'Load in second tab')
  click(97, 24)
  await until(() => pending.destroyed, 'Stop request from toolbar')
  pending = undefined
  open('/late')
  await until(() => pending, 'Load before close')
  clickWindow(464, 22)
  await until(() => pending.destroyed && win.title === 'Submitted · Luma', 'Close loading tab')
  key('t', true)
  await until(() => win.title === '新标签页 · Luma', 'New tab shortcut')
  key('w', true)
  await until(() => win.title === 'Submitted · Luma', 'Close tab shortcut')
  console.log('PASS tab selection, preserved page, stop, close and shortcuts')

  click(134, 26)
  await until(() => win.title === '新标签页 · Luma', 'Home')
  console.log('PASS history, reload, cancellation and home')

  click(497, 25)
  emit('textInput', { text: 'luma://notes/coast' })
  key('return')
  await until(() => win.title.includes('灯塔亮起之前'), 'Article from address bar')
  click(533, 25)
  emit('textInput', { text: 'luma://lab' })
  key('return')
  await until(() => win.title.includes('一次点击的执行顺序'), 'Lab from address bar')
  key('left', true)
  await until(() => win.title.includes('灯塔亮起之前'), 'Back to article')
  console.log('PASS address bar extends to the right after resize')

  open('/tools')
  await until(() => win.title === 'Tools · Luma' && color === '254975', 'Open tools fixture')
  cmd('d')
  assert.equal(library().bookmarks[0].url, origin + '/tools')
  cmd('b', { alt: 1 })
  await until(() => color !== '254975', 'Bookmarks panel')
  key('escape')
  await until(() => color === '254975', 'Close panel')
  cmd('y')
  emit('textInput', { text: '灯塔' })
  key('return')
  await until(() => win.title.includes('灯塔亮起之前'), 'Search and open history')
  cmd('b', { alt: 1 })
  key('return')
  await until(() => win.title === 'Tools · Luma' && color === '254975', 'Open bookmark')
  cmd('d')
  assert.equal(library().bookmarks.length, 0)
  console.log('PASS bookmarks, search history, activation and removal')

  cmd('f')
  emit('textInput', { text: 'alpha' })
  await until(() => panelColor !== '254975', 'Find bar')
  cmd('g')
  key('return', false, true)
  key('escape')
  await until(() => panelColor === '254975', 'Dismiss find bar')
  cmd('u', { alt: 1 })
  await until(() => color !== '254975', 'View source')
  emit('textInput', { text: 'title' })
  await redraw()
  key('escape')
  await until(() => color === '254975', 'Dismiss source')
  cmd('j', { alt: 1 })
  emit('textInput', { text: 'document.title = "Console OK"' })
  key('return')
  await until(() => win.title === 'Console OK · Luma', 'Evaluate in the page VM')
  key('escape')
  cmd('j', { shift: 1 })
  await until(() => color !== '254975', 'Downloads panel')
  key('escape')
  await until(() => color === '254975', 'Close downloads')
  console.log('PASS find, source, QuickJS console and downloads panel')

  emit('mouseButtonDown', { button: sdl.mouse.BUTTON.RIGHT, x: 40, y: tabHeight + 72 })
  await redraw()
  key('down')
  key('return')
  await until(() => count('/linked') === 1, 'Open background link from context menu')
  assert.equal(win.title, 'Console OK · Luma')
  cmd('9')
  await until(() => win.title === 'Linked · Luma', 'Last tab')
  cmd('1')
  await until(() => win.title === 'Console OK · Luma', 'First tab kept its state')
  cmd('9')
  cmd('w')
  cmd('t', { shift: 1 })
  await until(() => win.title === 'Linked · Luma' && count('/linked') === 2, 'Restore closed tab')
  cmd('w')
  await until(() => win.title === 'Console OK · Luma', 'Close restored tab')
  clickWindow(win.width - 22, 22)
  await redraw()
  key('down')
  key('return')
  await until(() => win.title === '新标签页 · Luma', 'New tab via app menu')
  cmd('w')
  console.log('PASS link menu, background tab, numbered tabs, restore closed tab and main menu')

  open('/session')
  await until(() => win.title === 'Session · Luma', 'Set ordinary session')
  for (const privateMode of [false, true, true]) {
    cmd('n', { shift: privateMode ? 1 : 0 })
    await until(() => sdl.video.windows.length === 2, 'New native window')
    win = sdl.video.windows.find(w => w !== primary)
    const suffix = privateMode ? ' · 隐私 · Luma' : ' · Luma'
    const before = JSON.stringify(library())
    open('/who')
    await until(() => win.title === (privateMode ? 'Guest' : 'Known') + suffix, 'Check session isolation')
    if (privateMode) {
      open('/session')
      await until(() => win.title === 'Session' + suffix, 'Set private session')
      open('/who')
      await until(() => win.title === 'Known' + suffix, 'Use private session')
      assert.equal(JSON.stringify(library()), before)
    }
    cmd('w', { shift: 1 })
    win = primary
    await until(() => sdl.video.windows.length === 1, 'Close native window')
  }
  console.log('PASS normal windows share cookies, private windows forget them and leave no history')

  cmd('n')
  await until(() => sdl.video.windows.length === 2, 'Second window for close shortcuts')
  win = sdl.video.windows.find(w => w !== primary)
  open('/linked')
  await until(() => win.title === 'Linked · Luma', 'First tab of second window')
  cmd('t')
  await until(() => win.title === '新标签页 · Luma', 'Second tab of second window')
  cmd('w')
  assert.equal(win.title, 'Linked · Luma')
  assert.equal(sdl.video.windows.length, 2)
  cmd('w')
  assert.ok(win.destroyed)
  win = primary
  assert.equal(sdl.video.windows.length, 1)
  assert.equal(win.title, 'Session · Luma')
  cmd('t', { shift: 1 })
  await until(() => win.title === 'Linked · Luma', 'Restore the last tab of a closed window')
  cmd('w')
  assert.equal(win.title, 'Session · Luma')
  console.log('PASS close one tab, close its last window tab and restore in another window')

  cmd('n')
  await until(() => sdl.video.windows.length === 2, 'Second window before quit')
  cmd('q')
  assert.equal(sdl.video.windows.length, 0)
  console.log('PASS quit closes all windows')
} finally {
  if (sdl.video.windows.length) {
    win = sdl.video.windows[0]
    cmd('q')
  }
  server.close()
  server.closeAllConnections()
  rmSync(profile, { recursive: true, force: true })
}
assert.equal(sdl.video.windows.length, 0)
console.log('PASS window cleanup')
