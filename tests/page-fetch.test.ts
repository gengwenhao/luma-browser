import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { arrayBuffer } from 'node:stream/consumers'
import { test, type TestContext } from 'node:test'
import { createEngine, openPage, textOf, type Page } from '@luma/engine'

async function site(t: TestContext, script: string) {
  const requests: string[] = []
  const server = createServer((req, res) => {
    const path = req.url!
    requests.push(req.method + ' ' + path)
    if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' })
      .end('<body style="margin:0"><button>ready</button><script>const b=document.querySelector("button");' + script + '</script>')
    if (path.startsWith('/post/')) {
      req.resume()
      return res.writeHead(Number(path.slice(6)), { Location: '/echo' }).end()
    }
    if (path === '/echo') {
      const chunks: Buffer[] = []
      req.on('data', chunk => chunks.push(chunk))
      req.on('end', () => res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify([
        req.method, req.headers['content-type'], req.headers['content-encoding'], req.headers['x-session'],
        req.headers.cookie, Buffer.concat(chunks).toString('hex'),
      ])))
      return
    }
    if (path === '/route') {
      const headers = [req.headers['route-mode'], req.headers['view'], req.headers['x-session']]
      return res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(headers))
    }
    if (path === '/redirect') return res.writeHead(302, { Location: '/private', 'X-Secret': 'hidden' }).end('secret')
    if (path === '/cross') return res.writeHead(301, { Location: 'http://localhost:' + req.headers.host!.split(':')[1] + '/outside' }).end()
    if (path === '/missing-location') return res.writeHead(302).end('no location')
    if (path.startsWith('/hops/')) {
      const remaining = Number(path.slice(6))
      if (remaining) return res.writeHead(302, { Location: String(remaining - 1) }).end()
      return res.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>OK</title>')
    }
    if (path === '/bytes') return res.writeHead(200, { 'Content-Type': 'application/octet-stream' }).end(Buffer.from([0, 255, 194, 42]))
    if (path === '/upload') {
      const headers = { 'Content-Type': req.headers['content-type'] ?? '' }
      void arrayBuffer(req).then(bytes => new Response(bytes, { headers }).formData()).then(async form => {
        const file = form.get('file') as File
        res.end(JSON.stringify([form.getAll('name'), file.name, file.type, [...new Uint8Array(await file.arrayBuffer())]]))
      }).catch(() => res.writeHead(400).end('invalid'))
      return
    }
    if (path === '/bundle' || path === '/oversize') {
      return res.writeHead(200, { 'Content-Type': 'text/javascript; charset=utf-8' })
        .end('x'.repeat((path === '/bundle' ? 512 : 2048) * 1024 + 1))
    }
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
  return { page, requests, phases, click, origin: 'http://127.0.0.1:' + addr.port }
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

test('HTTP errors resolve, oversized bodies, disallowed redirects, foreign URLs and unsafe methods reject', { timeout: 4000 }, async t => {
  const { page, requests, click } = await site(t, `
    b.onclick = async () => {
      const reject = p => p.then(() => 'unexpected', e => e.name)
      const missing = await fetch('/miss')
      const head = await fetch('/head',{method:'HEAD'})
      const refused = await Promise.all([
        reject(fetch('/redirect', { redirect: 'error' })),reject(fetch('/large')),reject(fetch('file:///invalid')),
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

test('same-origin routes can negotiate responses without overriding browser-controlled headers', { timeout: 4000 }, async t => {
  const { page, requests, click } = await site(t, `
    b.onclick = async () => {
      const headers = { 'Route-Mode': 'partial', View: 'detail', 'X-Session': '1' }
      const data = await fetch('/route', { headers }).then(r => r.json(), error => [error.name])
      const blocked = ['COOKIE','Host','Content-Length','Referer','Origin','Sec-Fetch-Site',
        'Proxy-Authorization','Authorization','Forwarded','X-Forwarded-For','X-HTTP-Method-Override']
      for (const name of blocked) {
        try { await fetch('/blocked', {headers:{[name]:'test'}}) }
        catch (error) { if (error.name === 'TypeError') continue }
        document.title = 'accepted ' + name
        return
      }
      document.title = data.join('/')
    }
  `)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  if (!page.doc.title) await done
  assert.equal(page.doc.title, 'partial/detail/1')
  assert.deepEqual(requests, ['GET /', 'GET /route'])
  assert.deepEqual(page.errors, [])
})

test('scripts fetched as data have room for application chunks but still enforce size limits', { timeout: 4000 }, async t => {
  const { page, click } = await site(t, `
    b.onclick = async () => {
      const length = url => fetch(url).then(r => r.text()).then(s => s.length, e => e.name)
      document.title = (await Promise.all(['/bundle', '/oversize', '/large'].map(length))).join('/')
    }
  `)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, '524289/TypeError/TypeError')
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

test('follow is the default, manual filters the response, and redirects cannot leave the origin', async t => {
  const { page, requests, click } = await site(t, `
    b.onclick = async () => {
      const req = new Request('/redirect')
      const response = await fetch(req.clone())
      const copy = response.clone()
      const manual = await fetch(new Request(req, {redirect: 'manual'}).clone())
      const head = await fetch(req, {method: 'HEAD'})
      const missing = await fetch('/missing-location')
      const reject = p => p.then(() => 'unexpected', e => e.name)
      const invalid = await reject(fetch(req, {redirect: 'invalid'}))
      const denied = await reject(fetch('/cross'))
      document.title = [req.redirect, copy.redirected, new URL(copy.url).pathname, (await copy.json()).value,
        manual.type, manual.status, manual.ok, manual.redirected, new URL(manual.url).pathname, [...manual.headers].length,
        (await manual.text()).length, head.redirected, missing.status, missing.redirected, invalid, denied].join('|')
    }`)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, 'follow|true|/private|ok|opaqueredirect|0|false|false|/redirect|0|0|true|302|false|TypeError|TypeError')
  assert.deepEqual(requests, ['GET /', 'GET /redirect', 'GET /private', 'GET /redirect',
    'HEAD /redirect', 'HEAD /private', 'GET /missing-location', 'GET /cross'])
  assert.deepEqual(page.errors, [])
})

test('navigation and page fetch follow 20 redirects and stop before the 21st', async t => {
  const { page, requests, click, origin } = await site(t, `
    b.onclick = async () => {
      const ok = await fetch('/hops/20')
      const error = await fetch('/hops/21').catch(e => e.name)
      document.title = [ok.status, ok.redirected, error].join('/')
    }`)
  const load = (n: number) => createEngine().openURL(origin + '/hops/' + n + '#part', 480, 360, new AbortController().signal)
  const final = await load(20)
  t.after(final.close)
  assert.equal(final.address, origin + '/hops/0#part')
  await assert.rejects(load(21), /Too many redirects/)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, '200/true/TypeError')
  assert.equal(requests.filter(path => path === 'GET /hops/0').length, 2)
  assert.equal(requests.filter(path => path === 'GET /hops/1').length, 4)
})

test('POST redirects drop the entity on 301/302/303 and replay the same bytes on 307/308', { timeout: 5000 }, async t => {
  const { page, click, requests } = await site(t, `
    const trace = []
    b.onclick = async () => {
      const bytes = new Uint8Array([1, 255, 0, 42, 7])
      const options = { method: 'POST', body: bytes.subarray(1, 4),
        headers: { 'content-type':'application/octet-stream', 'content-encoding':'identity', 'x-session':'ok' } }
      for (const status of [301,302,303,307,308]) {
        const req = new Request('/post/' + status, options)
        const result = await fetch(req.clone())
        trace.push(await result.json())
      }
      for (const [url, overrides] of [['/cross',{}], ['/blocked',{headers:{Cookie:'x=1'}}],
        ['/blocked',{headers:{Host:'other.invalid'}}], ['/blocked',{body:new Uint8Array(262145)}]]) {
        trace.push(await fetch(url,{...options,...overrides}).then(()=>'bad', e=>e.name))
      }
      document.title = 'done'
    }`)
  const done = waitForUpdate(page, () => page.doc.title === 'done')
  click()
  await done
  await page.evaluate('JSON.stringify(trace)')
  const get = ['GET', null, null, 'ok', null, '']
  const post = ['POST', 'application/octet-stream', 'identity', 'ok', null, 'ff002a']
  assert.deepEqual(JSON.parse(page.messages.at(-1)!.message), [get, get, get, post, post, ...Array(4).fill('TypeError')])
  assert.equal(requests.filter(r => r === 'GET /echo').length, 3)
  assert.equal(requests.filter(r => r === 'POST /echo').length, 2)
  assert.ok(!requests.some(r => /outside|blocked/.test(r)))
  assert.deepEqual(page.errors, [])
})

test('XMLHttpRequest dispatches ordered states, exposes the final URL and cancels a pending request', async t => {
  const { page, click } = await site(t, `
    b.onclick = () => {
      const xhr = new XMLHttpRequest()
      const steps = []
      xhr.onreadystatechange = () => steps.push(xhr.readyState)
      xhr.onload = () => {
        const slow = new XMLHttpRequest()
        slow.open('GET', '/slow')
        slow.onabort = () => steps.push('abort')
        slow.send()
        slow.abort()
        document.title = [steps.join(''), xhr.status, xhr.response.value, new URL(xhr.responseURL).pathname,
          xhr.getResponseHeader('set-cookie'), slow.readyState].join('|')
      }
      xhr.open('GET', '/redirect')
      xhr.responseType = 'json'
      xhr.send()
    }`)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, '1234abort|200|ok|/private||0')
  assert.deepEqual(page.errors, [])
})

test('binary fetch, stream locking, clone, blob URLs and XHR preserve the exact response bytes', { timeout: 5000 }, async t => {
  const { page, click, requests } = await site(t, `
    const xhr = type => new Promise((resolve, reject) => {
      const req = new XMLHttpRequest()
      req.open('GET', '/bytes')
      req.responseType = type
      req.onerror = reject
      req.onload = () => resolve(req.response)
      req.send()
    })
    const values = []
    b.onclick = async () => {
      try {
        const res = await fetch('/bytes')
        const copy = res.clone()
        const reader = res.body.getReader()
        values.push(res.body.locked, res.bodyUsed, await res.text().catch(e => e.name))
        values.push([...(await reader.read()).value], (await reader.read()).done, res.bodyUsed)
        const blob = await copy.blob()
        const url = URL.createObjectURL(blob)
        values.push(blob.type, [...await (await fetch(url)).bytes()])
        URL.revokeObjectURL(url)
        values.push(await fetch(url).catch(e => e.name))
        values.push([...new Uint8Array(await xhr('arraybuffer'))], [...await (await xhr('blob')).bytes()])
      } catch (e) { values.push(String(e)) }
      document.title = 'done'
    }`)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  await page.evaluate('JSON.stringify(values)')
  const bytes = [0, 255, 194, 42]
  assert.deepEqual(JSON.parse(page.messages.at(-1)!.message),
    [true, false, 'TypeError', bytes, true, true, 'application/octet-stream', bytes, 'TypeError', bytes, bytes])
  assert.deepEqual(requests, ['GET /', 'GET /bytes', 'GET /bytes', 'GET /bytes'])
  assert.deepEqual(page.errors, [])
})

test('FormData POST preserves duplicate fields, binary file slices and generated boundaries', { timeout: 5000 }, async t => {
  const { page, click, requests } = await site(t, `
    const bytes = new Uint8Array([7, 0, 255, 1, 9])
    const form = new FormData()
    form.append('name', '中文')
    form.append('file', new File([bytes.subarray(1,4)], 'sample.dat', {type: 'APPLICATION/OCTET-STREAM'}))
    form.append('name', 'two')
    bytes.fill(0)
    b.onclick = async () => {
      const req = new Request('/upload', {method:'POST', body:form})
      const res = await fetch(req)
      document.title = [await res.text(), req.bodyUsed, await fetch(req).catch(e => e.name)].join('|')
    }`)
  const done = waitForUpdate(page, () => !!page.doc.title)
  click()
  await done
  assert.equal(page.doc.title, '[["中文","two"],"sample.dat","application/octet-stream",[0,255,1]]|true|TypeError')
  assert.deepEqual(requests, ['GET /', 'POST /upload'])
  assert.deepEqual(page.errors, [])
})
