import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import manifest from '../package.json' with { type: 'json' }
import { desktopUserAgent, openPage, openURL, rasterize, userAgents } from '@luma/engine'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'
import { createFrameScheduler } from '../apps/desktop/src/frames.ts'

test('desktop identity includes the platform and the version of Luma', () => {
  for (const [system, marker] of [['darwin', 'Macintosh'], ['win32', 'Windows NT']] as const) {
    const ua = desktopUserAgent(system)
    assert.ok(ua.includes(marker))
    assert.ok(ua.includes('Luma/' + manifest.version))
    assert.match(ua, /^Mozilla\/5\.0 .*AppleWebKit\/.*Safari\//)
    assert.doesNotMatch(ua, /Chrome\/|[\r\n]/)
  }
  assert.equal(userAgents.desktop, desktopUserAgent(process.platform))
})

test('one identity per window covers redirects, resources, scripts and a search submission', async t => {
  const requests: [string, string | undefined][] = []
  const server = createServer((req, res) => {
    const path = req.url!
    const ua = req.headers['user-agent']
    requests.push([path, ua])
    const send = (type: string, body: string) => res.writeHead(200, { 'Content-Type': type }).end(body)
    if (path === '/') return res.writeHead(302, { Location: '/home' }).end()
    if (path === '/style') return send('text/css', 'textarea {height: 28px; width: 65%; border: none}')
    if (path === '/script') return send('text/javascript', `
      const field = document.querySelector('[name=q]')
      navigator.userAgent = 'changed'
      document.title = navigator.userAgent
      field.oninput = () => document.title = field.value
    `)
    if (path === '/icon' || path === '/poster') return send('image/svg+xml',
      '<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><path d="M0 0H16V16Z"/></svg>')
    if (path.startsWith('/search?')) return send('text/html', '<title>Search</title><p>Results</p>')
    if (ua === 'node') return send('text/html',
      '<input name="q"><script>document.title = navigator.userAgent</script>')
    send('text/html', `<link rel="stylesheet" href="/style"><script src="/script" defer></script>
      <form action="/search"><textarea name="q" rows="1">A&amp;B</textarea>
        <textarea name="skip" disabled>ignored</textarea>
        <input type="hidden" name="lang" value="en"></form>
      <img src="/icon"><video poster="/poster"></video>`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port
  const app = await Browser.start(840, 600)
  const basic = await Browser.start(840, 600, 'basic')
  t.after(() => { app.close(); basic.close() })
  await app.open(base)
  assert.deepEqual(app.page.errors, [])
  assert.equal(app.title, userAgents.desktop)
  assert.deepEqual(requests.map(([path]) => path).sort(), ['/', '/home', '/icon', '/poster', '/script', '/style'])
  assert.ok(requests.every(([, ua]) => ua === app.title))
  assert.equal(app.page.frame.boxes.filter(b => b.image).length, 2)
  await basic.open(base)
  assert.equal(basic.title, 'node')
  assert.equal(basic.page.frame.targets[0]?.node.tag, 'input')
  assert.deepEqual(requests.slice(-2), [['/', 'node'], ['/home', 'node']])
  const fields = app.page.frame.targets.filter(box => box.field)
  assert.equal(fields.length, 1)
  const field = fields[0]!
  assert.equal(field.node.tag, 'textarea')
  assert.equal(field.node.value, 'A&B')
  assert.equal(field.content?.height, 28)
  const x = field.x + field.width / 2, y = barHeight + field.y + field.height / 2
  app.down(x, y)
  await app.up(x, y)
  const before = app.draw().toBuffer('image/png')
  app.edit('insert', ' 中文😀')
  app.edit('backspace')
  assert.equal(app.title, 'A&B 中文')
  assert.notDeepEqual(app.draw().toBuffer('image/png'), before)
  await app.enter()
  assert.equal(app.title, 'Search')
  const url = new URL(app.address)
  assert.equal(url.pathname, '/search')
  assert.deepEqual([...url.searchParams], [['q', 'A&B 中文'], ['lang', 'en']])
  assert.deepEqual(requests.at(-1), [url.pathname + url.search, userAgents.desktop])
})

test('resizing can present inside a native event and coalesces intervening sizes', async t => {
  let now = 0, width = 500
  const shown: number[] = []
  const scheduler = createFrameScheduler(() => shown.push(width), () => now)
  t.after(scheduler.close)
  scheduler.resize()
  assert.deepEqual(shown, [500])
  for (width = 501; width <= 520; width++) {
    now++
    scheduler.resize()
  }
  assert.deepEqual(shown, [500, 516])
  width = 522
  scheduler.resize()
  await new Promise(resolve => setTimeout(resolve, 35))
  assert.deepEqual(shown, [500, 516, 522])
  scheduler.close()
  now += 50
  scheduler.resize()
  assert.equal(shown.length, 3)
})

test('a large HTML response, relative script redirect and a same-document fragment load in order', async t => {
  const requests: string[] = []
  const server = createServer((req, res) => {
    requests.push(req.url!)
    res.setHeader('Content-Type', 'text/html; charset=UTF-8')
    if (req.url === '/start') return res.end(`<script>
      if (location.pathname !== '/start' || document.location !== window.location) throw Error('URL')
      location.replace(location.href.replace('/start', '/article'))
    </script>`)
    if (req.url === '/loop') return res.end('<script>location.href = "/loop"</script>')
    res.end('<!--' + 'x'.repeat(1300000) + '-->' +
      '<title>Article</title><a href="#section">Section</a><div style="height:450px"></div>' +
      '<section id="section" style="height:800px">Content</section>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const base = 'http://127.0.0.1:' + addr.port
  const app = await Browser.start(780, 500)
  t.after(() => app.close())
  await app.open(base + '/start')
  assert.equal(app.status, '')
  assert.equal(app.address, base + '/article')
  const link = app.page.frame.targets[0]!
  app.down(link.x + 2, link.y + barHeight + 2)
  await app.up(link.x + 2, link.y + barHeight + 2)
  assert.equal(app.address, base + '/article#section')
  assert.ok(app.scroll >= 450)
  await app.go('back')
  assert.equal(app.scroll, 0)
  assert.deepEqual(requests, ['/start', '/article'])
  await app.open(base + '/loop')
  assert.equal(app.address, base + '/article')
  assert.ok(app.status)
  assert.equal(requests.filter(url => url === '/loop').length, 6)
})

test('script or HTTP downgrades wait for a click and never grant a persistent exception', async t => {
  const requests: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    requests.push(url.href)
    const redirect = url.pathname === '/redirect' && url.protocol === 'https:'
    const response = new Response(url.protocol === 'http:' ? '<title>Result</title><p>Loaded</p>'
      : '<script>location.replace(location.href.replace("https:", "http:"))</script>', {
      status: redirect ? 302 : 200,
      headers: { 'Content-Type': 'text/html', Location: 'http://unit.invalid/redirect' },
    })
    Object.defineProperty(response, 'url', { value: url.href })
    return response
  })
  const app = await Browser.start(800, 600)
  t.after(() => app.close())
  const click = async (id: string) => {
    const box = app.page.frame.targets.find(item => item.node.attrs.id === id)!
    const x = box.x + 4, y = barHeight + box.y + 4
    app.down(x, y)
    await app.up(x, y)
  }
  await app.open('https://unit.invalid/search')
  assert.deepEqual(requests, ['https://unit.invalid/search'])
  assert.equal(app.page.doc.title, '连接未加密')
  await click('continue')
  assert.equal(app.page.doc.title, 'Result')
  assert.equal(app.address, 'http://unit.invalid/search')
  await app.open('https://unit.invalid/redirect')
  assert.equal(app.page.doc.title, '连接未加密')
  await click('back')
  assert.equal(requests.filter(address => address === 'http://unit.invalid/redirect').length, 0)
})

test('image loading checks the type, size and origin and displays a WebP poster', async t => {
  const source = await openPage('<div style="height:40px;background:#a38674"></div>', 80)
  const webp = rasterize(source.frame, 80).toBuffer('image/webp')
  const wide = rasterize(source.frame, 2049).toBuffer('image/png')
  const tooWide = rasterize(source.frame, 4097).toBuffer('image/png')
  const tooManyPixels = rasterize({ ...source.frame, height: 2049 }, 2049).toBuffer('image/png')
  source.close()
  const server = createServer((req, res) => {
    const send = (type: string, body: string | Buffer) => res.writeHead(200, { 'Content-Type': type }).end(body)
    if (req.url === '/poster') return send('image/webp', webp)
    if (req.url === '/fake') return send('image/png', webp)
    if (req.url === '/wide') return send('image/png', wide)
    if (req.url === '/too-wide') return send('image/png', tooWide)
    if (req.url === '/too-many-pixels') return send('image/png', tooManyPixels)
    if (req.url === '/static') return send('image/svg+xml',
      '<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24"><path d="M0 0L0 24L24 0Z"/></svg>')
    if (req.url === '/external') return send('image/svg+xml',
      '<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><image href="/other"/></svg>')
    send('text/html', `<video poster="/poster" style="width:160px"></video>
      <img src="/static"><img src="/wide" style="width:200px"><img src="/fake"><img src="/external">
      <img src="/too-wide"><img src="/too-many-pixels">
      <img src="https://other.invalid/image.png">`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const page = await openURL('http://127.0.0.1:' + addr.port, 600, 480, new AbortController().signal)
  t.after(page.close)
  const images = page.frame.boxes.filter(box => box.image)
  assert.deepEqual(images.map(box => [box.node.tag, box.width, box.height]), [['video', 160, 80], ['img', 24, 24], ['img', 200, 4]])
})

test('only eligible image requests count toward the per-page limit', async t => {
  const paths: string[] = []
  const server = createServer((req, res) => {
    if (req.url === '/') {
      const others = Array.from({ length: 9 }, (_, i) => `<img src="https://other.invalid/${i}">`).join('')
      const local = Array.from({ length: 9 }, (_, i) => `<img src="/${i}">`).join('')
      res.writeHead(200, { 'Content-Type': 'text/html' }).end(others + '<img src="http://[">' + local)
    } else {
      paths.push(req.url!)
      res.writeHead(200, { 'Content-Type': 'image/svg+xml' }).end('<svg width="20" height="10"><rect width="1" height="1"/></svg>')
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const page = await openURL('http://127.0.0.1:' + addr.port, 600, 480, new AbortController().signal)
  t.after(page.close)
  assert.deepEqual(paths.sort(), ['/0', '/1', '/2', '/3', '/4', '/5', '/6', '/7'])
  assert.equal(page.frame.boxes.filter(box => box.image).length, 8)
})
