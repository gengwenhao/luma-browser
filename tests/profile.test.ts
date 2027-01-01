import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { createServer, type RequestListener } from 'node:http'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { createEngine, createJsdomDocument, defaultModules, FileResponse } from '@luma/engine'
import { Browser } from '../apps/desktop/src/browser.ts'
import { Downloads, fileName, suggestedName } from '../apps/desktop/src/downloads.ts'
import { Profile } from '../apps/desktop/src/profile.ts'
import { desktopProxy } from '../apps/desktop/src/proxy.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

test('desktop loads public scripts only with a CORS grant and without any profile cookies', async t => {
  const base = 'https://app.example.com', cdn = 'https://cdn.example.com'
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.origin === base) return new Response(`
      <script src="${cdn}/app"></script><script src="${cdn}/denied"></script>
      <script src="${cdn}/private" crossorigin="use-credentials"></script>
      <script src="${cdn}/integrity" integrity="sha256-x"></script>
      <script src="https://127.0.0.1/private"></script>`, { headers: {
      'Content-Type': 'text/html', 'Set-Cookie': 'shared=test; Domain=example.com; Secure',
    } })
    const headers = new Headers(init.headers)
    seen.push([url.href, headers.get('Origin'), headers.has('Cookie'), init.credentials, init.redirect].join('|'))
    return new Response('document.title += "' + url.pathname + '"', { headers: {
      'Content-Type': 'text/javascript', 'Access-Control-Allow-Origin': url.pathname === '/app' ? base : 'null',
    } })
  })
  const engine = createEngine({ loadDocument: new Profile().loadDocument })
  const page = await engine.openURL(base, 320, 240, new AbortController().signal)
  t.after(page.close)
  assert.equal(page.doc.title, '/app')
  assert.deepEqual(seen.sort(), ['/app', '/denied'].map(path => [cdn + path, base, false, 'omit', 'error'].join('|')))
})

function temporary(t: TestContext) {
  const path = mkdtempSync(join(tmpdir(), 'luma-test-'))
  t.after(() => rmSync(path, { recursive: true, force: true }))
  return path
}

async function server(t: TestContext, handler: RequestListener) {
  const http = createServer(handler)
  http.listen(0, '127.0.0.1')
  await once(http, 'listening')
  t.after(() => { http.close(); http.closeAllConnections() })
  const host = http.address()
  assert.ok(host && typeof host !== 'string')
  return 'http://127.0.0.1:' + host.port
}

test('persistent cookies are sealed, session cookies expire and private windows are isolated', async t => {
  const directory = temporary(t)
  const key = () => Buffer.alloc(32, 23)
  const profile = new Profile(directory, key)
  const received: string[] = []
  const base = await server(t, (req, res) => {
    if (req.url === '/login') return res.writeHead(302, {
      Location: '/me', 'Set-Cookie': ['id=example; Path=/; HttpOnly; Max-Age=3600', 'session=temporary; Path=/',
        'secure=invalid; SameSite=None', 'otherSite=value; Domain=example.org', 'private=hidden; Path=/settings'],
    }).end()
    received.push(req.headers.cookie ?? '')
    res.setHeader('Content-Type', 'text/html')
    res.end('<p>Account</p>')
  })
  const get = (p: Profile, path = '/me') => p.loadDocument(base + path, new AbortController().signal)
  await get(profile, '/login')
  assert.equal(received.at(-1), 'id=example; session=temporary')
  assert.equal(profile.warning, '')
  assert.ok(!readFileSync(join(directory, 'cookies.bin')).includes('example'))
  const incognito = new Profile()
  await get(incognito)
  assert.equal(received.at(-1), '')
  await get(incognito, '/login')
  await get(incognito)
  assert.equal(received.at(-1), 'id=example; session=temporary')
  const locked = new Profile(directory, () => Buffer.alloc(32))
  assert.ok(locked.warning)
  await get(locked)
  assert.equal(received.at(-1), '')
  const restored = new Profile(directory, key)
  await get(restored)
  assert.equal(received.at(-1), 'id=example')
  restored.clearCookies()
  await get(new Profile(directory, key))
  assert.equal(received.at(-1), '')
  await get(incognito)
  assert.equal(received.at(-1), 'id=example; session=temporary')
})

test('history and bookmarks persist independently, deduplicate and allow deletion', t => {
  const directory = temporary(t)
  const normal = new Profile(directory)
  const url = 'https://example.org/'
  normal.add('history', url, 'One')
  normal.add('history', url, 'Latest')
  normal.add('bookmarks', url, 'Bookmark')
  const other = new Profile(directory)
  assert.deepEqual(other.library.history.map(i => i.title), ['Latest'])
  other.remove('history')
  assert.deepEqual(new Profile(directory).library.history, [])
  assert.equal(other.library.bookmarks[0]?.title, 'Bookmark')
  other.remove('bookmarks', url)
  assert.deepEqual(new Profile(directory).library.bookmarks, [])
  const incognito = new Profile()
  incognito.add('history', url, 'Never saved')
  assert.deepEqual(incognito.library.history, [])
})

for (const createDocument of [undefined, createJsdomDocument]) {
  test((createDocument ? 'jsdom' : 'parse5') + ' · credentials stay out of the URL and history, 303 returns to GET', async t => {
    const requests: string[] = []
    let submitted = ''
    const base = await server(t, async (req, res) => {
      requests.push(req.method + ' ' + req.url)
      res.setHeader('Content-Type', 'text/html')
      if (req.url === '/account') return res.end('<title>' + (req.headers.cookie ? 'Welcome' : 'Unknown') + '</title>')
      if (req.url === '/auth') {
        for await (const data of req) submitted += data
        return res.writeHead(303, { Location: '/account', 'Set-Cookie': 'login=ok; HttpOnly' }).end()
      }
      res.end('<form method="post" action="/auth"><input name="login" value="Test" type="email">' +
        '<input name="secret" type="password"></form>')
    })
    const profile = new Profile()
    const engine = createEngine({ createDocument, loadDocument: profile.loadDocument })
    const tab = await Browser.start(900, 640, 'desktop', engine)
    t.after(() => tab.close())
    await tab.open(base)
    const box = tab.page.frame.targets[1]!
    tab.down(box.x + 5, box.y + barHeight + 5)
    await tab.up(box.x + 5, box.y + barHeight + 5)
    assert.equal(tab.password, true)
    tab.edit('insert', 'mock-value')
    assert.ok(!tab.page.source.includes('mock-value'))
    await tab.enter()
    assert.equal(submitted, 'login=Test&secret=mock-value')
    assert.equal(tab.title, 'Welcome')
    await tab.go('reload')
    assert.deepEqual(requests, ['GET /', 'POST /auth', 'GET /account', 'GET /account'])
    assert.ok(!JSON.stringify(tab.snapshot()).includes('mock-value'))
  })
}

test('307 cannot forward a form body to a different origin', async () => {
  let calls = 0
  await assert.rejects(defaultModules.loadDocument('https://example.test/login', new AbortController().signal, 'desktop', {
    body: new URLSearchParams({ sample: 'data' }), source: 'https://example.test/',
    async send() { calls++; return Response.redirect('https://other.test/', 307) },
  }), /Cross-origin/)
  assert.equal(calls, 1)
})

test('attachments and save link stream to a picked location without replacing the current page', async t => {
  const directory = temporary(t)
  const base = await server(t, (req, res) => {
    if (req.url === '/page') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<p>Save me</p>')
    res.writeHead(200, { 'Content-Type': 'application/octet-stream',
      'Content-Disposition': "attachment; filename=english; filename*=UTF-8''..%2F%E4%B8%AD%E6%96%87.bin" })
    res.write(Buffer.alloc(8192, 9))
    res.end('done')
  })
  const tab = await Browser.start(700, 560)
  t.after(() => tab.close())
  const profile = new Profile(directory)
  const downloads = new Downloads(profile, async name => join(directory, name))
  let saved: Promise<void> | undefined
  tab.onDownload = file => { saved = downloads.save(fileName(file), file.response) }
  const original = tab.page
  await tab.open(base + '/download')
  assert.ok(saved)
  await saved
  assert.equal(tab.page, original)
  assert.equal(tab.can('back'), false)
  assert.equal(readFileSync(join(directory, '中文.bin')).length, 8196)
  await tab.saveLink(base + '/page')
  await saved
  assert.equal(readFileSync(join(directory, 'page'), 'utf8'), '<p>Save me</p>')
  assert.equal(new Profile(directory).library.downloads.length, 2)
  assert.equal(suggestedName('a\\..\\CON.txt'), 'download')
  assert.equal(downloads.active.size, 0)
  const bad = new FileResponse(new URL(base + '/%XX'), new Response(''))
  assert.equal(fileName(bad), '%XX')
})

test('cancelling a download releases the response and leaves no file', async t => {
  const directory = temporary(t)
  let cancelled = false
  const response = new Response(new ReadableStream({
    start(c) { c.enqueue(new Uint8Array(256)) },
    cancel() { cancelled = true },
  }))
  const downloads = new Downloads(new Profile(), async name => join(directory, name))
  downloads.onUpdate = () => {
    for (const item of downloads.active) if (item.received) item.stop.abort()
  }
  await downloads.save('test', response)
  assert.ok(cancelled)
  assert.equal(downloads.active.size, 0)
  assert.deepEqual(readdirSync(directory), [])
})

test('desktop proxy forwards outside traffic while keeping loopback local', async t => {
  const { fetch } = createRequire(new URL('../apps/desktop/package.json', import.meta.url))('undici')
  const direct = await server(t, (_req, res) => res.end('local'))
  const proxy = createServer((req, res) => res.end(req.url))
  let destination = ''
  proxy.on('connect', (req, socket) => {
    destination = req.url ?? ''
    socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n')
  })
  proxy.listen(0, '127.0.0.1')
  await once(proxy, 'listening')
  t.after(() => proxy.close())
  const host = proxy.address()
  assert.ok(host && typeof host !== 'string')
  const settings = ['HTTP', 'HTTPS'].map(key =>
    key + 'Enable : 1\n' + key + 'Proxy : 127.0.0.1\n' + key + 'Port : ' + host.port).join('\n')
  const dispatcher = desktopProxy(settings, {})
  assert.ok(dispatcher)
  t.after(() => dispatcher.close())
  assert.equal(await (await fetch(direct, { dispatcher })).text(), 'local')
  assert.equal(destination, '')
  assert.equal(await (await fetch('http://example.invalid/test', { dispatcher })).text(), 'http://example.invalid/test')
  await assert.rejects(fetch('https://example.invalid/', { dispatcher, signal: AbortSignal.timeout(1500) }))
  assert.equal(destination, 'example.invalid:443')
  assert.equal(desktopProxy('HTTPEnable : 0\nHTTPProxy : 127.0.0.1\nHTTPPort : 123', {}), undefined)
})

test('script cookies share the profile without exposing HttpOnly or foreign values', { timeout: 5000 }, async t => {
  const directory = temporary(t)
  const key = () => Buffer.alloc(32, 5)
  const profile = new Profile(directory, key)
  const url = 'https://store.example.com/'
  const received: string[] = []
  t.mock.method(globalThis, 'fetch', async (target: URL, init: RequestInit) => {
    received.push(new Headers(init.headers).get('cookie') ?? '')
    const headers = new Headers({ 'Content-Type': 'text/html' })
    if (target.pathname === '/') headers.set('Set-Cookie', 'id=hidden; Path=/; Secure; HttpOnly; Max-Age=3600')
    return new Response('<body></body>', { headers })
  })
  const controller = new AbortController()
  const loader = await profile.loadDocument(url, controller.signal)
  const page = await createEngine().openPage(loader.html, 400, { loader })
  t.after(page.close)
  await page.evaluate(`
    const changes = []
    cookieStore.onchange = e => {
      changes.push(e.changed[0]?.name || '-' + e.deleted[0].name)
      if (e.deleted.length) document.title = changes.join()
    }
    document.cookie = 'id=overwritten; Path=/'
    document.cookie = 'bad=1; HttpOnly'
    document.cookie = 'other=2; Domain=example.org'
    document.cookie = 'theme=light; Secure; Path=/; Max-Age=600'
    cookieStore.set('cart', 'new')
      .then(() => cookieStore.get('cart'))
      .then(c => document.title = [document.cookie, c.value, c.secure].join('|'))
  `)
  assert.equal(page.doc.title, 'theme=light; cart=new|new|true')
  const changed = new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title.includes('-cart')) resolve() }
  })
  await page.evaluate("cookieStore.delete('cart')")
  await changed
  assert.equal(page.doc.title, 'theme,cart,-cart')
  assert.equal(loader.cookie!('https://other.example.com/'), '')
  assert.deepEqual(loader.cookies!('https://other.example.com/'), [])
  const restored = await new Profile(directory, key).loadDocument(url + 'next', controller.signal)
  assert.equal(restored.cookie!(url), 'theme=light')
  assert.equal(received.at(-1), 'id=hidden; theme=light')
  assert.deepEqual(page.errors, [])
})
