import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import { test } from 'node:test'
import { createEngine, createChromiumRenderer, createJsdomDocument, rasterize, textOf } from '@luma/engine'
import { loadArticle } from '../apps/desktop/src/library.ts'

test('Chromium supplies pixels and boxes while QuickJS owns all page callbacks', { timeout: 25000 }, async t => {
  const engine = createEngine({ createRenderer: createChromiumRenderer, createDocument: createJsdomDocument })
  const page = await loadArticle('luma://lab', 1000, engine)
  t.after(page.close)
  const order = () => page.doc.querySelectorAll('.slot').map(node => textOf(node)[0]).join('')
  const rect = (id: string) => page.frame.boxes.find(b => b.node.attrs.id === id)!
  const click = async (id: string) => {
    const { x, y, width, height } = rect(id)
    const pt = [x + width / 2, y + height / 2] as const
    assert.equal(page.hitTest(...pt)?.attrs.id, id)
    page.pointerDown(...pt)
    page.pointerUp(...pt)
    await page.whenPainted()
  }
  assert.ok(page.frame.surface)
  assert.equal(page.frame.surface.height, 706)
  assert.equal(rect('copy').height, 66)
  const before = rasterize(page.frame, 1000).toBuffer('image/png')
  await click('direct')
  assert.equal(order(), 'AMB')
  assert.notDeepEqual(before, rasterize(page.frame, 1000).toBuffer('image/png'))
  await click('nested')
  assert.equal(order(), 'ABM')
  await click('toggle')
  assert.ok(rect('copy').height > 66)
  assert.equal(textOf(page.doc.getElementById('size')!), '实际高度　' + rect('copy').height + 'px')
  page.resize(450, 640)
  await page.whenPainted()
  assert.equal(page.frame.surface?.width, 450)
  await click('toggle')
  assert.equal(rect('copy').height, 66)
  page.resize(1000, 706)
  await page.whenPainted()
  assert.equal(page.frame.surface?.width, 1000)
  assert.deepEqual(page.errors, [])
})

test('the projection neither runs page scripts nor loads external resources', { timeout: 25000 }, async t => {
  let requests = 0
  const server = createServer((_, res) => { requests++; res.end('unexpected request') })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())))
  const address = server.address()
  assert.ok(address && typeof address === 'object')
  const url = 'http://127.0.0.1:' + address.port + '/never-load'
  const engine = createEngine({ createRenderer: createChromiumRenderer })
  const page = await engine.openPage(`
    <style>body{margin:0;background-image:url("${url}")} #card{height:42px;width:120px;background:rgb(200,50,30);transform:translateX(12px)}</style>
    <div id="card"></div>
    <iframe src="${url}"></iframe><img src="${url}" onerror="document.getElementById('card').style.height='99px'">
    <script>
      const el = document.getElementById('card')
      if (typeof document.createElement('img').getBoundingClientRect !== 'function') throw Error('bindings')
      const req = new XMLHttpRequest()
      req.open('GET', '${url}')
      req.onload = () => el.style.height = '99px'
      req.send()
      if (typeof Worker !== 'undefined') el.style.height = '99px'
      document.title = [el.getBoundingClientRect().left, el.offsetHeight].join(',')
    </script>`, 300, { height: 180 })
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, '12,42')
  assert.equal(page.frame.boxes.find(b => b.node.attrs.id === 'card')?.height, 42)
  const ctx = rasterize(page.frame, 300).getContext('2d')
  assert.deepEqual([...ctx.getImageData(30, 24, 1, 1).data], [200, 50, 30, 255])
  assert.equal(requests, 0)
})

test('viewport units, hit boxes and pixels stay in sync past the fold after resize', { timeout: 25000 }, async t => {
  const engine = createEngine({ createRenderer: createChromiumRenderer })
  const page = await engine.openPage(`
    <style>
      body { margin: 0 }
      main { height: 100vh; background: linear-gradient(red, blue) }
      a { display: block; height: 100px; background: #ff0 }
    </style><main></main><a href="/next"></a>`, 1000, { height: 548 })
  t.after(page.close)
  for (const [width, height] of [[1000, 548], [450, 650], [800, 400]] as const) {
    page.resize(width, height)
    await page.whenPainted()
    const ctx = rasterize(page.frame, width).getContext('2d')
    const pixel = (y: number) => [...ctx.getImageData(5, y, 1, 1).data]
    assert.equal(page.frame.height, height + 100)
    assert.equal(page.frame.targets[0]?.y, height)
    assert.equal(page.hitTest(5, height + 99)?.tag, 'a')
    assert.ok(pixel(height - 1)[2]! > 250)
    assert.deepEqual(pixel(height), [255, 255, 0, 255])
    assert.deepEqual(pixel(height + 99), [255, 255, 0, 255])
  }
})
