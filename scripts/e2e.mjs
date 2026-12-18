import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { resolve } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { pathToFileURL } from 'node:url'

// Also run this test with the runtime and application tree from a release archive.
const root = process.argv[2] ? pathToFileURL(resolve(process.argv.splice(2, 1)[0]) + '/') : new URL('../', import.meta.url)
const require = createRequire(new URL('apps/desktop/package.json', root))
const sdl = require('@kmamal/sdl')
const { createCanvas } = require('@napi-rs/canvas')
const image = createCanvas(120, 40)
const ink = image.getContext('2d')
ink.fillStyle = '#3e61c6'
ink.fillRect(0, 0, 120, 40)
const createWindow = sdl.video.createWindow.bind(sdl.video)
sdl.video.createWindow = options => createWindow({ ...options, visible: false })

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
    default: return res.writeHead(404).end()
  }
})

server.listen(0, '127.0.0.1')
await once(server, 'listening')
const origin = 'http://127.0.0.1:' + server.address().port
const count = path => requests.filter(url => url.pathname === path).length
let win, color, center, letterbox
const titles = []
async function until(check, message) {
  const limit = Date.now() + 8000
  while (!check()) {
    if (Date.now() > limit) assert.fail(message + ', title=' + win.title + ', pixel=' + color)
    await sleep(10)
  }
}
function emit(type, fields) { win.emit(type, { type, ...fields }) }
function key(key, ctrl = false) { emit('keyDown', { key, ctrl }) }
function open(path) {
  key('l', true)
  emit('textInput', { text: origin + path })
  key('return')
}
function click(x, y) {
  const data = { x, y, button: sdl.mouse.BUTTON.LEFT }
  emit('mouseButtonDown', data)
  emit('mouseButtonUp', data)
}

try {
  await import(new URL('apps/desktop/src/main.ts', root))
  win = sdl.video.windows[0]
  assert.ok(win && !win.visible)
  const render = win.render.bind(win)
  win.render = (width, height, stride, format, data, ...rest) => {
    assert.equal(format, 'rgba32')
    render(width, height, stride, format, data, ...rest)
    // Sample the background in device pixels, including on Retina displays.
    function pixel(x, y) {
      const offset = Math.floor(y * height / win.height) * stride + Math.floor(x * width / win.width) * 4
      return Buffer.from(data.subarray(offset, offset + 3)).toString('hex')
    }
    color = pixel(345, 260)
    center = pixel(90, 345)
    letterbox = pixel(90, 302)
    if (titles.at(-1) !== win.title) titles.push(win.title)
  }
  emit('expose')
  await until(() => color && win.title.includes('灯塔亮起之前'), 'Start page')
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
  }
  await until(() => win.width === 560 && win.height === 540 && color === '295cbd', 'Final viewport')
  click(80, 115)
  await sleep(45)
  assert.equal(win.title, 'Timer finished · Luma')
  click(352, 115)
  await until(() => win.title === 'Saved · Luma', 'Hit testing after resize')
  console.log('PASS 40 resizes, media query and updated hit targets')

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
  click(134, 26)
  await until(() => win.title.includes('灯塔亮起之前'), 'Home')
  console.log('PASS history, reload, cancellation and home')
} finally {
  if (win && !win.destroyed) win.destroy()
  server.close()
  server.closeAllConnections()
}
assert.equal(sdl.video.windows.length, 0)
console.log('PASS window cleanup')
