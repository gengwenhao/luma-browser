import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

async function visit(t: TestContext, html: string, descriptor?: string) {
  const requests: URL[] = []
  const server = createServer((req, res) => {
    const url = new URL(req.url!, 'http://' + req.headers.host)
    requests.push(url)
    if (url.pathname === '/search.xml' && descriptor) {
      res.writeHead(200, { 'Content-Type': 'application/xml' }).end(descriptor)
      return
    }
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
  if (!descriptor) assert.deepEqual(app.page.errors, [])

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

const searchPage = `<link rel="search" type="application/opensearchdescription+xml" href="/search.xml">
  <section><div><textarea id="widget" rows="1"></textarea><button id="find">Search</button></div>
  <form action="/find" style="display:none"><input name="q">
    <input type="hidden" name="trace" value="tracking"><input type="submit" value="Search"></form></section>
  <script>missingWidget()</script>`
const descriptor = `<?xml version="1.0"?><OpenSearchDescription>
  <Url type="text/html" template="/find?q={searchTerms}"/>
  </OpenSearchDescription>`

test('a failed search widget uses the advertised GET template on Enter or an explicit click', async t => {
  for (const action of ['enter', 'click']) {
    const { app, requests, click } = await visit(t, searchPage, descriptor)
    assert.match(app.page.takeErrors()[0]!, /missingWidget/)
    await click('find')
    assert.equal(requests.length, 2)
    await click('widget')
    app.edit('insert', '中文 & C++')
    if (action === 'enter') await app.enter()
    else await click('find')
    assert.equal(requests.at(-1)?.pathname, '/find')
    assert.deepEqual([...requests.at(-1)!.searchParams], [['q', '中文 & C++']])
  }
})

test('search fallback rejects unrelated fields, working scripts and ambiguous or external targets', async t => {
  const cases = [
    [searchPage.replace('missingWidget()', ''), descriptor],
    [searchPage.replace('rows="1"', 'rows="4"'), descriptor],
    [searchPage.replace('rows="1"', 'rows="1" name="message"'), descriptor],
    [searchPage.replace('Search</button>', 'Submit</button>'), descriptor],
    [searchPage.replace('<section>', '<input type="search"><section>'), descriptor],
    [searchPage, descriptor.replace('/find?', 'https://other.invalid/find?')],
    [searchPage, descriptor.replace('/find?', '/different?')],
    [searchPage, descriptor.replace('?q=', '?wrong=')],
    [searchPage.replace('href="/search.xml"', 'href="https://other.invalid/search.xml"'), descriptor],
    [searchPage, '<!DOCTYPE html><html></html>'],
  ] as const
  for (const [html, xml] of cases) {
    const { app, requests, click } = await visit(t, html, xml)
    await click('widget')
    app.edit('insert', 'test')
    await app.enter()
    await click('find')
    assert.equal(new URL(app.address).pathname, '/')
    assert.ok(requests.every(url => ['/', '/search.xml'].includes(url.pathname)))
    assert.ok(requests.every(url => !url.search))
    app.close()
  }
})

test('Enter dispatches cancellable keyboard and submit events before navigation', async t => {
  const { app, requests, click } = await visit(t, `<form action="/send" id="form">
    <input id="edit" name="q"><button id="send">Search</button></form>
    <script>
      const field = document.getElementById('edit')
      field.onkeydown = e => { document.title = e.key + e.keyCode; if (field.value === 'cancel') e.preventDefault() }
      field.onkeyup = e => { document.title += '/' + e.code }
      field.form.onsubmit = e => {
        e.preventDefault()
        document.title += '/' + (e.submitter?.id || 'submit')
        field.value = ''
      }
    </script>`)
  await click('edit')
  app.edit('insert', 'cancel')
  await app.enter()
  assert.equal(app.title, 'Enter13/Enter')
  app.edit('insert', '!')
  await app.enter()
  assert.equal(app.title, 'Enter13/submit/Enter')
  assert.equal(app.editor?.text, '')
  await click('send')
  assert.equal(app.title, 'Enter13/submit/Enter/send')
  assert.equal(requests.length, 1)
  assert.deepEqual(app.page.errors, [])
})

test('router history keeps the current document, state, form data and back/forward order', async t => {
  const { app, requests, click } = await visit(t, `<input id="q"><button id="filter">Filter</button><script>
    history.replaceState({filter:'all'}, '', location.href)
    document.querySelector('button').onclick = () => {
      const next = {filter:'active'}
      history.pushState(next, '', '/active')
      next.filter = 'wrong'
    }
    onpopstate = e => { document.title = e.state.filter + ':' + location.pathname + ':' + (e.state === history.state) }
  </script>`)
  const page = app.page
  await click('q')
  app.edit('insert', 'keep me')
  await click('filter')
  assert.ok(app.address.endsWith('/active'))
  await app.go('back')
  assert.equal(app.title, 'all:/:true')
  await app.go('forward')
  assert.equal(app.title, 'active:/active:true')
  assert.equal(page.doc.getElementById('q')!.value, 'keep me')
  assert.equal(app.page, page)
  assert.equal(requests.length, 1)
  await page.evaluate(`try { history.pushState(0, '', 'https://example.invalid/') } catch (e) { document.title = e.name }`)
  assert.equal(app.title, 'SecurityError')
  assert.ok(app.address.endsWith('/active'))
  await app.go('back')
  await page.evaluate(`history.pushState(null, '', '?sort=new')`)
  assert.equal(app.can('forward'), false)
  assert.deepEqual(page.errors, [])
})

test('hash routing and script traversal reuse the page and deliver events in order', { timeout: 5000 }, async t => {
  const { app, requests } = await visit(t, `<script>
    const seen = []
    onpopstate = () => seen.push('pop')
    onhashchange = e => {
      seen.push(new URL(e.oldURL).hash + '>' + new URL(e.newURL).hash)
      document.title = seen.join('|')
    }
  </script>`)
  async function navigate(script: string, expected: string) {
    const done = new Promise<void>(resolve => { app.onUpdate = () => { if (app.title === expected) resolve() } })
    await app.page.evaluate(script)
    await done
  }
  await navigate("location.hash = 'done'", 'pop|>#done')
  await navigate("history.back()", 'pop|>#done|pop|#done>')
  await navigate("history.go(1)", 'pop|>#done|pop|#done>|pop|>#done')
  assert.equal(requests.length, 1)
  assert.equal(new URL(app.address).hash, '#done')
  assert.deepEqual(app.page.errors, [])
})

test('canceling beforeinput leaves both the editor and field unchanged', async t => {
  const { app, click } = await visit(t, `<input id="q"><script>
    const q = document.querySelector('input')
    q.onbeforeinput = event => { if (event.data === 'skip') event.preventDefault() }
    q.oninput = event => { document.title = [event.inputType, event.data, q.value].join('|') }
  </script>`)
  await click('q')
  app.edit('insert', 'go')
  app.edit('insert', 'skip')
  assert.equal(app.title, 'insertText|go|go')
  assert.equal(app.editor?.text, 'go')
  assert.equal(app.page.doc.getElementById('q')!.value, 'go')
})
