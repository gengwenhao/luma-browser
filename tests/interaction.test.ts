import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

async function visit(t: TestContext, html: string) {
  const requests: URL[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://' + req.headers.host)
    requests.push(url)
    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.end(url.pathname === '/' ? html : '<p>Submitted</p>')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const app = await Browser.start(700, 480)
  t.after(() => app.close())
  await app.open('http://127.0.0.1:' + addr.port + '/')
  assert.deepEqual(app.page.errors, [])

  async function click(id: string) {
    const box = app.page.frame.targets.find(b => b.node.attrs.id === id)
    assert.ok(box, 'missing target ' + id)
    const x = box.x + box.width / 2
    const y = barHeight + box.y + box.height / 2 - app.scroll
    app.down(x, y)
    await app.up(x, y)
  }
  return { app, requests, click }
}

test('removing a focused field during input drops focus before the next keystroke', async t => {
  const { app, click } = await visit(t, `<div><input id="field"></div>
    <script>document.querySelector('input').addEventListener('input', () => {
      document.querySelector('div').textContent = 'Done'
    })</script>`)
  await click('field')
  app.edit('insert', 'a')
  assert.equal(app.page.doc.getElementById('field'), null)
  assert.doesNotThrow(() => app.edit('insert', 'b'))
  assert.equal(app.editor, undefined)
  assert.deepEqual(app.page.errors, [])
})

test('an input script updates the window title immediately and cursor moves do not fire input', async t => {
  const { app, click } = await visit(t, `<title>Field</title><input id="field">
    <script>document.querySelector('input').addEventListener('input', function () {
      document.title = 'Value ' + this.value
    })</script>`)
  await click('field')
  const titles: string[] = []
  app.onUpdate = () => titles.push(app.title)
  app.edit('insert', '汉字')
  app.edit('left')
  app.edit('backspace')
  assert.deepEqual(titles, ['Value 汉字', 'Value 字'])
})

test('a cloned field keeps its current value and submits in DOM order', async t => {
  const { requests, click } = await visit(t, `<form action="/send">
    <input name="field" value="initial"><button id="send">Send</button></form>
    <script>
      const original = document.querySelector('input')
      original.value = 'edited'
      const copy = original.cloneNode(true)
      original.value = 'final'
      original.before(copy)
    </script>`)
  await click('send')
  assert.equal(requests.at(-1)?.search, '?field=edited&field=final')
})

test('moving a subtree transfers form ownership and ignores detached fields', async t => {
  const { app, requests, click } = await visit(t, `<form action="/one"><div id="group"><input id="edit" name="q"></div></form>
    <form action="/two" id="target"><span><input name="old" value="gone"></span></form>
    <script>
      document.querySelector('span').textContent = ''
      document.getElementById('target').appendChild(document.getElementById('group'))
    </script>`)
  await click('edit')
  app.edit('insert', 'ok')
  await app.enter()
  assert.equal(requests.at(-1)?.pathname, '/two')
  assert.equal(requests.at(-1)?.search, '?q=ok')
})

test('location.reload reloads a URL with a fragment without adding history', { timeout: 5000 }, async t => {
  const { app, requests, click } = await visit(t, `<a id="link" href="#section">Go</a>
    <button id="refresh">Reload</button><p id="section">Section</p>
    <script>document.title = location.hash
      document.querySelector('button').addEventListener('click', () => location.reload())</script>`)
  await click('link')
  assert.ok(app.address.endsWith('#section'))
  assert.equal(requests.length, 1)
  const old = app.page
  const settled = new Promise<void>(resolve => { app.onUpdate = () => { if (!app.loading) resolve() } })
  await click('refresh')
  assert.ok(app.loading || app.page !== old, 'expected a new navigation')
  await settled
  assert.notEqual(app.page, old)
  assert.equal(app.page.address, app.address)
  assert.equal(app.title, '#section')
  assert.equal(requests.length, 2)
  assert.ok(app.address.endsWith('#section'))
  await app.go('back')
  assert.equal(new URL(app.address).hash, '')
})

test('a form can own controls outside it and excludes unassociated and disabled controls', async t => {
  const { requests, click } = await visit(t, `<input name="before" value="1" form="search">
    <form id="search" action="/search"><input name="disabled" disabled value="2">
      <input name="inside" value="3"><input name="other" form="missing">
    </form><input form="search" type="hidden" name="after" value="4">
    <div type="hidden" name="skip" form="search"></div><button id="go" form="search">Search</button>`)
  await click('go')
  assert.equal(requests.at(-1)?.pathname, '/search')
  assert.equal(requests.at(-1)?.search, '?before=1&inside=3&after=4')
})

test('edits start from the current value when an input handler changes the field', async t => {
  const { app, click } = await visit(t, `<input id="field">
    <script>document.querySelector('input').addEventListener('input', function () {
      this.value = this.value.toUpperCase()
    })</script>`)
  await click('field')
  app.edit('insert', 'a')
  assert.equal(app.editor?.text, 'A')
  app.edit('insert', '中')
  assert.equal(app.page.doc.getElementById('field')?.value, 'A中')
})
