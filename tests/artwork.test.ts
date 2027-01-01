import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { createEngine, defaultModules, openPage, openURL, rasterize } from '@luma/engine'

const require = createRequire(import.meta.resolve('@luma/engine'))
const face = readFileSync(require.resolve('@fontsource-variable/noto-sans-sc/files/noto-sans-sc-latin-wght-normal.woff2'))
const { GlobalFonts } = require('@napi-rs/canvas')

test('backdrop blur samples earlier pixels at device scale and leaves foreground and clipped pixels sharp', async t => {
  const page = await openPage(`<style>
    body{background:blue} div{width:80px;height:64px;background:red}
    section{position:absolute;left:20px;top:16px;width:120px;height:32px;backdrop-filter:blur(6px)}
    b{position:absolute;left:58px;width:4px;height:8px;background:lime}
    footer{position:absolute;top:48px;width:100%;height:16px;backdrop-filter:blur(-6px)}
  </style><div></div><section><b></b></section><footer></footer>`, 160)
  t.after(page.close)
  for (const scale of [1, 2]) {
    const ctx = rasterize(page.frame, 160, scale).getContext('2d')
    const color = (x: number, y: number) => [...ctx.getImageData(x * scale, y * scale, 1, 1).data]
    assert.deepEqual(color(79, 10), [255, 0, 0, 255])
    assert.deepEqual(color(80, 20), [0, 255, 0, 255])
    assert.deepEqual(color(80, 55), [0, 0, 255, 255])
    const [red, green, blue, alpha] = color(80, 32)
    assert.ok(red! > 95 && blue! > 95 && green === 0 && alpha === 255)
    assert.deepEqual(color(20, 32), [255, 0, 0, 255])
  }
})

test('anonymous CDN assets honor CORS, stylesheet bases, visibility and page-local font lifetimes', async t => {
  const source = await openPage('<div style="height:40px;background:#cc3333"></div>', 120)
  const png = rasterize(source.frame, 120).toBuffer('image/png')
  source.close()
  const seen: string[] = []
  const origin = 'https://site.example.com'
  const cdn = 'https://cdn.example.com'
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.origin === origin) {
      return new Response(`<link rel="stylesheet" href="${cdn}/assets/site.css">
        <script src="${cdn}/blocked.js"></script>
        <div style="display:none"><img src="${cdn}/hidden"></div>
        <div><img id="brand" src="${cdn}/brand"><i>Icon</i></div>
        <img id="denied" src="${cdn}/denied"><img src="https://127.0.0.1/icon">`, {
        headers: { 'Content-Type': 'text/html' },
      })
    }
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).get('origin'), origin)
    assert.equal(init.redirect, 'error')
    seen.push(url.href)
    if (url.pathname === '/assets/site.css') {
      return new Response(`@font-face { font-family: Icons; src: url("./icons.woff2") format("woff2") }
        i { font-family: Icons } img { height: 16px; width: unset }`, {
        headers: { 'Content-Type': 'text/css', 'Access-Control-Allow-Origin': '*' },
      })
    }
    if (url.pathname === '/assets/icons.woff2') return new Response(face, {
      headers: { 'Content-Type': 'font/woff2', 'Access-Control-Allow-Origin': origin },
    })
    return new Response(new Uint8Array(png), {
      headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': url.pathname === '/brand' ? '*' : 'null' },
    })
  })
  const page = await openURL(origin, 600, 480, new AbortController().signal)
  t.after(page.close)
  assert.deepEqual(seen.sort(), ['/assets/icons.woff2', '/assets/site.css', '/brand', '/denied'].map(path => cdn + path))
  const brand = page.frame.boxes.find(box => box.node.attrs.id === 'brand')!
  const icon = page.frame.drawings.find(item => 'text' in item && item.text === 'Icon')
  assert.ok(brand.image && icon && 'font' in icon)
  assert.equal(brand.width, 48)
  assert.equal(brand.height, 16)
  assert.equal(brand.y + brand.height / 2, icon.y)
  assert.equal(page.frame.boxes.find(box => box.node.attrs.id === 'denied')?.image, undefined)
  const alias = /"(LumaWeb\d+)"/.exec(icon.font)?.[1]
  assert.ok(alias && GlobalFonts.has(alias))
  page.close()
  assert.equal(GlobalFonts.has(alias), false)
})

test('closing a previous document keeps shared webfonts alive for generated icons', async t => {
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname.endsWith('.woff2')) return new Response(face, { headers: { 'Content-Type': 'font/woff2' } })
    return new Response(`<style>
      @font-face { font-family: Icons; src:url("${url.pathname}.woff2") }
      i::before { content:"A"; font-family: Icons }
    </style><i></i>`, { headers: { 'Content-Type': 'text/html' } })
  })
  const load = (path: string) => openURL('https://site.example.com/' + path, 320, 240, new AbortController().signal)
  const first = await load('home')
  t.after(first.close)
  const second = await load('results')
  t.after(second.close)
  const glyph = second.frame.drawings.find(d => 'text' in d && d.text === 'A')
  assert.ok(glyph && 'font' in glyph)
  const alias = /"(LumaWeb\d+)"/.exec(glyph.font)?.[1]
  assert.ok(alias && GlobalFonts.has(alias))
  first.close()
  assert.equal(GlobalFonts.has(alias), true)
  second.close()
  assert.equal(GlobalFonts.has(alias), false)
})

test('external active content, private hosts and invalid font data are not usable assets', async t => {
  const seen: string[] = []
  const base = 'https://site.example.com/'
  const other = 'https://cdn.example.com'
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.href === base) return new Response('<p>OK</p>', { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.href)
    return new Response('not a font', { headers: { 'Content-Type': 'font/woff2', 'Access-Control-Allow-Origin': '*' } })
  })
  const loader = await defaultModules.loadDocument(base, new AbortController().signal)
  assert.equal(await loader.text(other + '/file', 'script'), '')
  assert.equal(await loader.text(other + '/file', 'opensearch'), '')
  for (const host of ['http://cdn.example.com', 'https://192.168.1.1', 'https://[::1]', 'https://host.local', 'https://localhost', other + ':8443']) {
    assert.equal(await loader.artwork!(host + '/a', 'image'), undefined)
  }
  for (let i = 0; i < 5; i++) assert.equal(await loader.artwork!(other + '/' + i, 'font'), undefined)
  assert.deepEqual(seen, [other + '/0', other + '/1', other + '/2'])
})

test('a cancelled page disposes resources allocated during renderer initialization exactly once', async () => {
  const controller = new AbortController()
  let disposed = 0
  const engine = createEngine({
    async loadDocument(address, signal) {
      return { address, html: '<p>Text</p>', signal, userAgent: 'Test', text: async () => '', pictures: async () => new Map() }
    },
    async createRenderer() {
      controller.abort()
      return Object.assign(() => { throw Error('unexpected render') }, { dispose() { disposed++ } })
    },
  })
  await assert.rejects(engine.openURL('https://site.example.com/', 700, 480, controller.signal), { name: 'AbortError' })
  assert.equal(disposed, 1)
})

test('inline SVG in a link paints into its content box and reserves its padding', async t => {
  const page = await openPage('<a style="display:inline" href="#">' +
    '<svg style="display:inline;box-sizing:content-box;padding:4px 8px;width:20px;height:10px" viewBox="0 0 20 10">' +
    '<path d="M0 0H20V10H0Z" fill="red"/></svg></a>', 120)
  t.after(page.close)
  const ctx = rasterize(page.frame, 120).getContext('2d')
  const sample = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
  assert.equal(page.frame.boxes.find(b => b.node.tag === 'a')?.width, 36)
  assert.deepEqual(sample(5, 10), [255, 255, 255, 255])
  assert.deepEqual(sample(10, 3), [255, 255, 255, 255])
  assert.deepEqual(sample(10, 5), [255, 0, 0, 255])
  assert.deepEqual(sample(25, 13), [255, 0, 0, 255])
  assert.deepEqual(sample(30, 10), [255, 255, 255, 255])
})

test('SVG primitives inherit CSS and ignore invalid dimensions', async t => {
  const page = await openPage(`<style>svg g{fill:#123456} line,polyline{stroke:red;stroke-width:2}</style>
    <svg width="100" height="20"><g>
    <ellipse cx="10" cy="10" rx="8" ry="4"/><polygon points="20,20 30,0 40,20"/>
    <line x1="40" y1="10" x2="60" y2="10"/><polyline points="60 10 80 10"/>
    <rect x="100" width="-20" height="20"/><circle cx="90" cy="10" r="-6"/></g></svg>`, 120)
  t.after(page.close)
  const ctx = rasterize(page.frame, 120).getContext('2d')
  const sample = (x: number) => [...ctx.getImageData(x, 10, 1, 1).data]
  for (const x of [10, 30]) assert.deepEqual(sample(x), [18, 52, 86, 255])
  for (const x of [50, 70]) assert.deepEqual(sample(x), [255, 0, 0, 255])
  assert.deepEqual(sample(90), [255, 255, 255, 255])
})

test('inline SVG groups inherit paint, allow path overrides and skip inactive definitions', async t => {
  const page = await openPage(`<svg viewBox="0 0 60 20" width="60" height="20" style="color:#336699">
    <g fill="currentColor"><g><path d="M0 0H20V20H0Z"/></g>
      <path d="M20 0H40V20H20Z" fill="#ff6600"/></g>
    <defs><path d="M0 0H60V20H0Z" fill="red"/></defs>
  </svg>`, 120)
  t.after(page.close)
  const ctx = rasterize(page.frame, 120).getContext('2d')
  const color = (x: number) => [...ctx.getImageData(x, 10, 1, 1).data]
  assert.deepEqual(color(10), [51, 102, 153, 255])
  assert.deepEqual(color(30), [255, 102, 0, 255])
  assert.notDeepEqual(color(50), [255, 0, 0, 255])
})

test('gradient masks fade the entire layer without clearing earlier content or masking siblings', async t => {
  const page = await openPage('<main style="background:red;padding:12px;width:124px">' +
    '<section style="mask:linear-gradient(to right,transparent 25%,black 75%);background:blue">' +
    '<div style="position:relative;height:70px;background:lime"></div></section>' +
    '<div style="height:15px;background:blue"></div></main>', 235)
  t.after(page.close)
  const ctx = rasterize(page.frame, 235).getContext('2d')
  const pixel = (x: number, y = 35) => [...ctx.getImageData(x, y, 1, 1).data]
  assert.deepEqual(pixel(18), [255, 0, 0, 255])
  assert.deepEqual(pixel(102), [0, 255, 0, 255])
  assert.ok(pixel(62)[0]! > 120 && pixel(62)[1]! > 120)
  assert.deepEqual(pixel(18, 88), [0, 0, 255, 255])
})

test('a joined field paints its rounded end and leaves the connecting edge open', async t => {
  const page = await openPage(`<div style="width:120px;height:40px;background:white;border:3px solid black;
    border-right:0;border-radius:20px 0 0 20px"></div>`, 160)
  t.after(page.close)
  const ctx = rasterize(page.frame, 160).getContext('2d')
  const rgb = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3)
  assert.deepEqual(rgb(6, 6), [0, 0, 0])
  assert.deepEqual(rgb(118, 1), [0, 0, 0])
  assert.deepEqual(rgb(118, 20), [255, 255, 255])
})

test('a background position without a color does not paint over earlier content', async t => {
  const page = await openPage(`<div style="background:#336699;height:60px"></div>
    <div style="position:absolute;inset:0;background:0 0"></div>`, 120, { height: 60 })
  t.after(page.close)
  const ctx = rasterize(page.frame, 120).getContext('2d')
  assert.deepEqual([...ctx.getImageData(10, 10, 1, 1).data], [51, 102, 153, 255])
})

test('object-fit controls image pixels without changing the layout box', async t => {
  const source = await openPage('<div style="height:10px;background:#cc3333"></div>', 30)
  const png = rasterize(source.frame, 30).toBuffer('image/png')
  source.close()
  for (const [fit, expected] of [['contain', 20], ['cover', 60], ['fill', 60], ['none', 10], ['scale-down', 10]] as const) {
    const page = await openPage(`<img src="tile" style="width:60px;height:60px;object-fit:${fit}">`,
      100, { images: new Map([['tile', png]]) })
    t.after(page.close)
    const box = page.frame.boxes.find(box => box.image)!
    assert.equal(box.width, 60)
    assert.equal(box.height, 60)
    const ctx = rasterize(page.frame, 100).getContext('2d')
    const column = ctx.getImageData(30, 0, 1, 60).data
    let colored = 0
    for (let y = 0; y < 60; y++) if (column[y * 4 + 1]! < 120) colored++
    assert.equal(colored, expected, fit)
    assert.equal(ctx.getImageData(65, 30, 1, 1).data[1], 255)
  }
})

test('a late image decodes once, updates intrinsic layout and paints only the last source', { timeout: 5000 }, async t => {
  const source = await openPage('<div style="height:20px;background:#cc3333"></div>', 80)
  const png = rasterize(source.frame, 80).toBuffer('image/png')
  source.close()
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/') return new Response(`<body style="margin:0"><script>
      const image = new Image()
      image.onload = () => { document.title += 'load/' }
      image.src = '/discard'
      image.src = '/cover'
      const pending = !image.complete
      document.body.appendChild(image)
      image.decode().then(() => {
        document.title += [pending, image.complete, image.naturalWidth, image.naturalHeight, image.width].join('/')
      })
    </script>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } })
  })
  const page = await openURL('https://test.invalid/', 400, 260, new AbortController().signal)
  t.after(page.close)
  if (!page.doc.title) await new Promise<void>(resolve => { page.onUpdate = resolve })
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'load/true/true/80/20/80')
  assert.deepEqual(seen, ['/cover'])
  const box = page.frame.boxes.find(box => box.node.tag === 'img')!
  assert.ok(box.image)
  assert.equal(box.width, 80)
  assert.deepEqual([...rasterize(page.frame, 400).getContext('2d').getImageData(box.x + 4, box.y + 4, 1, 1).data], [204, 51, 51, 255])
})

test('responsive images reselect on resize, reject broken data and abort outstanding loads on close', { timeout: 5000 }, async t => {
  const source = await openPage('<div style="height:10px"></div>', 24)
  const png = rasterize(source.frame, 24).toBuffer('image/png')
  source.close()
  const seen: string[] = []
  let pending: AbortSignal | undefined
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname === '/') return new Response(`<img srcset="/small 400w, /large 800w">
      <script>
        const picture = document.querySelector('img')
        picture.onload = () => document.title = new URL(picture.currentSrc).pathname
      </script>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    if (url.pathname === '/pending') {
      pending = init.signal!
      return new Promise<Response>((_, reject) => pending!.addEventListener('abort', reject, { once: true }))
    }
    return new Response(url.pathname === '/bad' ? 'not an image' : new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } })
  })
  const page = await openURL('https://test.invalid/', 380, 200, new AbortController().signal)
  t.after(page.close)
  assert.deepEqual(seen, ['/small'])
  const updated = (title: string) => new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title === title) resolve() }
  })
  const large = updated('/large')
  page.resize(710)
  await large
  const failed = updated('EncodingError')
  await page.evaluate(`const other = new Image()
    other.src = '/bad'
    other.decode().catch(e => document.title = e.name)`)
  await failed
  await page.evaluate("other.src = '/pending'")
  assert.deepEqual(seen, ['/small', '/large', '/bad', '/pending'])
  page.close()
  assert.equal(pending?.aborted, true)
})

test('font subsets load after first paint with bounded requests, concurrency and decompressed sizes', async () => {
  let active = 0, peak = 0, requests = 0
  const signal = new AbortController().signal
  const loader = await defaultModules.loadDocument('https://site.example.com/', signal, 'desktop', {
    async send(url) {
      if (url.pathname === '/') return new Response('<main/>', { headers: { 'Content-Type': 'text/html' } })
      requests++
      peak = Math.max(peak, ++active)
      await new Promise(resolve => setImmediate(resolve))
      active--
      const bytes = Buffer.from(face)
      if (url.pathname === '/large') bytes.writeUInt32BE(5 * 1024 * 1024, 16)
      return new Response(bytes, { headers: { 'Content-Type': 'font/woff2' } })
    },
  })
  assert.equal(await loader.artwork!('/large', 'font', signal), undefined)
  const subsets = await Promise.all(Array.from({ length: 20 }, (_, i) => loader.artwork!('/' + i, 'font', signal)))
  assert.equal(requests, 16)
  assert.equal(peak, 3)
  assert.equal(subsets.filter(Boolean).length, 15)
})

test('single-face font directories must fit the response and cannot overlap', async () => {
  const signal = new AbortController().signal
  // Exercise the transport only. Outline decoding is the native renderer's job.
  const tables = ['head', 'cmap', 'maxp', 'name', 'hhea', 'hmtx']
  const directory = 12 + 16 * tables.length
  const file = Buffer.alloc(directory + tables.length * 64)
  file.writeUInt32BE(0x10000)
  file.writeUInt16BE(tables.length, 4)
  tables.forEach((name, i) => {
    file.write(name, 12 + 16 * i)
    file.writeUInt32BE(directory + 64 * i, 20 + 16 * i)
    file.writeUInt32BE(64, 24 + 16 * i)
  })
  file.writeUInt32BE(0x5f0f3cf5, directory + 12)
  const loader = await defaultModules.loadDocument('https://site.example.com/', signal, 'desktop', {
    async send({ pathname }) {
      if (pathname === '/') return new Response('<main/>', { headers: { 'Content-Type': 'text/html' } })
      const bytes = Buffer.from(file)
      if (pathname === '/cff') bytes.write('OTTO')
      if (pathname === '/overlap') bytes.writeUInt32BE(directory, 36)
      if (pathname === '/short') bytes.writeUInt32BE(file.length, 24)
      if (pathname === '/magic') bytes.writeUInt32BE(0, directory + 12)
      return new Response(bytes, { headers: { 'Content-Type': pathname === '/wrong' ? 'font/woff2' : 'font/ttf' } })
    },
  })
  for (const path of ['/true', '/cff']) assert.equal((await loader.artwork!(path, 'font', signal))?.length, file.length)
  for (const path of ['/overlap', '/short', '/magic', '/wrong']) assert.equal(await loader.artwork!(path, 'font', signal), undefined)
})
