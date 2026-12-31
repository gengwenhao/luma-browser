import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test, type TestContext } from 'node:test'
import { createEngine, openPage, textOf, type Page } from '@luma/engine'

async function site(t: TestContext, script: string) {
  const requests: string[] = []
  const server = createServer((req, res) => {
    const path = req.url!
    requests.push(req.method + ' ' + path)
    if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<body style="margin:0"><button>ready</button><script>const b=document.querySelector("button");' + script + '</script>')
    if (path === '/redirect') return res.writeHead(302, { Location: '/private' }).end()
    if (path === '/large') return res.end('x'.repeat(512 * 1024 + 1))
    if (path === '/slow') return
    if (path === '/miss') return res.writeHead(404).end('missing')
    res.writeHead(200, { 'Content-Type': 'application/json', 'Set-Cookie': 'test=private' })
      .end(JSON.stringify({ value: 'ok' }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.close(); server.closeAllConnections() })
  const addr = server.address()
  assert.ok(addr && typeof addr === 'object')
  const phases: string[] = []
  const page = await createEngine({ trace: step => phases.push(step.event ?? step.phase) })
    .openURL('http://127.0.0.1:' + addr.port + '/', 420, 300, new AbortController().signal)
  t.after(page.close)
  const click = () => { page.pointerDown(3, 3); page.pointerUp(3, 3) }
  return { page, requests, phases, click }
}

function waitForUpdate(page: Page, done = () => true) {
  return new Promise<void>(resolve => {
    page.onUpdate = () => { if (done()) resolve() }
  })
}

test('Node fetch settles inside QuickJS and commits after the async listener resumes', { timeout: 4000 }, async t => {
  const { page, requests, phases, click } = await site(t, `
    b.onclick = async () => {
      b.textContent = 'pending'
      history.pushState({}, '', '/area/index')
      const response = await fetch('./data#fragment')
      const copy = response.clone()
      const data = await response.json()
      let used = false
      try { await response.text() } catch { used = true }
      b.textContent = [data.value, response.status, response.ok, response.bodyUsed, used,
        response.headers.has('set-cookie'), copy.headers.get('Content-Type'), (await copy.json()).value].join('/')
    }
  `)
  const next = waitForUpdate(page)
  click()
  const button = page.doc.querySelector('button')!
  assert.equal(textOf(button), 'pending')
  await next
  assert.equal(textOf(button), 'ok/200/true/true/true/false/application/json/ok')
  assert.deepEqual(requests, ['GET /', 'GET /area/data'])
  assert.equal(page.frameCount, 3)
  assert.ok(phases.indexOf('fetch') > phases.indexOf('click'))
  assert.deepEqual(page.errors, [])
})

test('HTTP errors resolve, oversized bodies, redirects, foreign URLs and unsafe methods reject', { timeout: 4000 }, async t => {
  const { page, requests, click } = await site(t, `
    b.onclick = async () => {
      const reject = p => p.then(() => 'unexpected', e => e.name)
      const missing = await fetch('/miss')
      const head = await fetch('/head',{method:'HEAD'})
      const refused = await Promise.all([
        reject(fetch('/redirect')),reject(fetch('/large')),reject(fetch('file:///invalid')),
        reject(fetch('https://other.invalid/')),reject(fetch('/write',{method:'POST'})),
      ])
      document.title = [missing.status, missing.ok, await missing.text(), (await head.text()).length, ...refused].join('/')
    }
  `)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, '404/false/missing/0/TypeError/TypeError/TypeError/TypeError/TypeError')
  assert.deepEqual(requests.sort(), ['GET /', 'GET /large', 'GET /miss', 'GET /redirect', 'HEAD /head'])
  assert.deepEqual(page.errors, [])
})

test('abort and close prevent a late network task from entering a disposed VM', { timeout: 4000 }, async t => {
  const { page, click, phases } = await site(t, `
    b.onclick = () => {
      const controller = new AbortController()
      fetch('/slow', {signal: controller.signal}).catch(e => document.title = e.name)
      controller.abort()
      fetch('/slow').then(() => document.title = 'late')
    }
  `)
  click()
  assert.equal(page.doc.title, 'AbortError')
  page.close()
  await new Promise(resolve => setTimeout(resolve, 30))
  assert.equal(page.doc.title, 'AbortError')
  assert.equal(phases.at(-1), 'close')
  assert.deepEqual(page.errors, [])
})

test('a local document cannot use page fetch as a host network client', async t => {
  const page = await openPage(`<script>fetch('https://test.invalid/').catch(e => document.title = e.name)</script>`, 440)
  t.after(page.close)
  assert.equal(page.doc.title, 'TypeError')
})
