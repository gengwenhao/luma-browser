import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'
import { typedURL } from '@luma/network'
import { home } from '../apps/desktop/src/library.ts'

async function fixture(t: TestContext) {
  const requests: URL[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://' + req.headers.host)
    requests.push(url)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    if (url.pathname === '/slow') return
    if (url.pathname === '/large') return res.end('x'.repeat(2 * 1024 * 1024 + 1))
    if (url.pathname === '/redirect') return res.writeHead(302, { Location: '/articles/start' }).end()
    if (url.pathname === '/missing') return res.writeHead(404).end()
    if (url.pathname === '/file') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end()
    if (url.pathname === '/search') return res.end('<title>结果</title><h1>搜索结果</h1><a href="./next">下一页</a>')
    if (url.pathname === '/notes') return res.end(`
      <form action="http://other.invalid/">
        <textarea readonly>Original</textarea>
        <textarea name="note" rows="1"></textarea>
      </form>`)
    if (url.pathname === '/articles/next') return res.end('<title>第二页</title><p>一段文字</p>')
    res.end(`<title>搜索</title><style>#marker {color: teal} .concealed {display: none}</style><p id="marker">原文</p><button class="concealed">Hidden</button>
      <a href="next">下一页</a><a href="javascript:void(0)">无效</a>
      <form action="/search">
        <input type="hidden" name="source" value="docs">
        <span><input name="q" type="search" value=""></span>
        <input disabled name="skip" value="x">
        <span><input type="submit" value="查找" name="go"></span>
      </form>
      <script>document.getElementById('marker').textContent = 'modified'</script>
      <script src="https://example.invalid/never.js"></script><img src="data:text/plain,no"><img src="/file" alt="占位">`)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const base = 'http://127.0.0.1:' + address.port
  const app = await Browser.start(900, 680)
  t.after(() => {
    app.close()
    server.close()
    server.closeAllConnections()
  })
  async function click(x: number, y: number) {
    app.down(x, y)
    await app.up(x, y)
  }
  async function target(index: number) {
    const item = app.page.frame.targets[index]!
    await click(item.x + 3, item.y + barHeight + 4)
  }
  return { base, app, click, target, requests }
}

test('bare host uses HTTPS and privileged or malformed addresses are rejected', () => {
  assert.equal(typedURL(' www.baidu.com '), 'https://www.baidu.com/')
  assert.equal(typedURL('example.org:8443/path'), 'https://example.org:8443/path')
  for (const value of ['file:///tmp/x', 'javascript:alert(1)', 'https://user:secret@host/', 'data:text/html,x', '']) {
    assert.throws(() => typedURL(value))
  }
})

test('type a URL, follow a redirect and a relative link, navigate back and forward', async t => {
  const { app, base, click, target, requests } = await fixture(t)
  await click(230, 22)
  app.edit('insert', base + '/redirect')
  await app.enter()
  assert.equal(app.address, base + '/articles/start')
  assert.equal(app.page.doc.title, '搜索')
  assert.equal(app.page.doc.scripts.length, 1)
  assert.deepEqual(app.page.errors, [])
  assert.equal(app.page.doc.getElementById('marker')?.children[0], 'modified')
  assert.ok(app.page.frame.drawings.some(item => 'text' in item && item.text === 'modified' && item.color === 'teal'))
  assert.ok(!app.page.frame.drawings.some(item => 'text' in item && item.text === 'Hidden'))
  assert.ok(app.page.frame.drawings.some(item => 'text' in item && item.text === '占位'))
  assert.deepEqual(requests.map(url => url.pathname), ['/redirect', '/articles/start', '/file'])
  await target(1)
  assert.equal(app.address, base + '/articles/start')
  assert.match(app.status, /链接/)
  await target(0)
  assert.equal(app.address, base + '/articles/next')
  await app.go('back')
  assert.equal(app.page.doc.title, '搜索')
  await app.go('forward')
  assert.equal(app.page.doc.title, '第二页')
  await app.go('home')
  assert.equal(app.address, home)
})

test('submit an edited GET form by button and by Enter, including hidden fields', async t => {
  const { app, base, target, requests } = await fixture(t)
  await app.open(base)
  await target(2)
  app.edit('insert', '网页😀')
  app.edit('backspace')
  app.edit('insert', ' + TS')
  const draft = app.draw().toBuffer('image/png')
  await target(3)
  assert.equal(app.page.doc.title, '结果')
  const url = requests.at(-1)!
  assert.deepEqual([...url.searchParams], [['source', 'docs'], ['q', '网页 + TS'], ['go', '查找']])
  assert.notDeepEqual(app.draw().toBuffer('image/png'), draft)
  await app.go('back')
  app.resize(360, 600)
  await target(2)
  app.edit('insert', 'ABC')
  app.edit('left')
  app.edit('delete')
  await app.enter()
  assert.equal(requests.at(-1)?.searchParams.get('q'), 'AB')
})

test('textarea editing respects read-only fields and the same-origin form boundary', async t => {
  const { app, base, target, requests } = await fixture(t)
  await app.open(base + '/notes')
  await target(0)
  assert.equal(app.editor, undefined)
  await target(1)
  app.edit('insert', 'Draft')
  await app.enter()
  assert.equal(app.address, base + '/notes')
  assert.equal(requests.length, 1)
  assert.match(app.status, /GET/)
  assert.equal(app.page.doc.querySelector('textarea')?.value, 'Original')
  assert.equal(app.page.doc.querySelector('[name=note]')?.value, 'Draft')
})

test('a failed, cancelled or superseded request leaves no broken history entry', async t => {
  const { app, base } = await fixture(t)
  for (const path of ['/missing', '/file', '/large']) {
    await app.open(base + path)
    assert.equal(app.address, home)
    assert.ok(app.status)
    assert.equal(app.can('back'), false)
  }
  const slow = app.open(base + '/slow')
  assert.equal(app.loading, true)
  app.cancel()
  await slow
  assert.equal(app.loading, false)
  const older = app.open(base + '/slow')
  await app.open(base + '/articles/next')
  await older
  assert.equal(app.page.doc.title, '第二页')
  await app.go('back')
  assert.equal(app.address, home)
})
