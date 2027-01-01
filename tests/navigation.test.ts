import { test } from 'node:test'
import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

test('a scriptless HTML document keeps its load position and inline handlers in the desktop viewport', async t => {
  const server = createServer((_req, res) => res.writeHead(200, { 'Content-Type': 'text/html' }).end(`
    <!doctype html><style>body{margin:0;height:1200px}div{position:absolute;top:280px;width:120px;height:64px}</style>
    <body onload="document.title=event.target===document?'ready':'failed';scrollTo(0,260)">
    <div id="card" onclick="document.title += ':' + id + ':' + event.type">Item</div>`))
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const socket = server.address()
  assert.ok(socket && typeof socket !== 'string')
  const app = await Browser.start(640, 420)
  t.after(async () => {
    await app.close()
    server.close()
    server.closeAllConnections()
  })
  app.focusAddress()
  app.edit('insert', 'http://127.0.0.1:' + socket.port + '/')
  await app.enter()
  assert.equal(app.scroll, 260)
  assert.equal(app.page.doc.title, 'ready')
  app.down(30, barHeight + 36)
  await app.up(30, barHeight + 36)
  assert.equal(app.page.doc.title, 'ready:card:click')
  assert.deepEqual(app.page.errors, [])
})

test('load external CSS and JS, then paint the result of a real click in the desktop viewport',
  { timeout: 25000 }, async t => {
    const server = createServer((req, res) => {
      if (req.url === '/site.css') return res.writeHead(200, { 'Content-Type': 'text/css' }).end(`
        html { background: rgb(201, 31, 43) }
        html.active { background: rgb(18, 140, 66) }
        button { position: absolute; left: 32px; top: 50px; width: 160px; height: 48px; }
      `)
      if (req.url === '/interaction.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(`
        const button = document.querySelector('button')
        button.addEventListener('click', () => {
          button.textContent = 'Done'
          document.documentElement.classList.add('active')
          history.pushState({}, '', '/first')
          history.replaceState({}, '', '/final')
        })
      `)
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(`<!doctype html>
        <title>Page</title><link rel="stylesheet" href="/site.css">
        <button>Click</button><script src="/interaction.js"></script>
      `)
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const socket = server.address()
    assert.ok(socket && typeof socket !== 'string')
    const app = await Browser.start(700, 500)
    t.after(async () => {
      await app.close()
      server.close()
      server.closeAllConnections()
    })
    const url = 'http://127.0.0.1:' + socket.port + '/'
    app.focusAddress()
    app.edit('insert', url)
    await app.enter()
    assert.equal(app.status, '')
    assert.equal(app.address, url)
    const pixel = () => Array.from(app.draw().getContext('2d').getImageData(400, 250, 1, 1).data)
    assert.deepEqual(pixel(), [201, 31, 43, 255])
    app.down(80, barHeight + 72)
    await app.up(80, barHeight + 72)
    assert.deepEqual(app.page.errors, [])
    assert.equal(app.page.frame.targets[0]?.node.children[0], 'Done')
    assert.equal(app.page.frameCount, 2)
    assert.deepEqual(pixel(), [18, 140, 66, 255])
    assert.equal(app.address, url + 'final')
    await app.go('back')
    assert.equal(app.address, url)
    await app.go('back')
    assert.equal(app.address, 'luma://notes/coast')
    assert.equal(app.page.frame.targets[0]?.node.tag, 'button')
  })
