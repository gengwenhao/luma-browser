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

test('GIFs decode on the initial page and after a source change, with the same image limits', async t => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')
  const large = Buffer.from(gif)
  large.writeUInt16LE(2049, 6)
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.pathname === '/') return new Response('<img id="logo" src="/logo.gif"><img id="large" src="/large.gif">', {
      headers: { 'Content-Type': 'text/html' },
    })
    assert.match(new Headers(init.headers).get('Accept')!, /image\/gif/)
    return new Response(new Uint8Array(url.pathname === '/large.gif' ? large : gif), {
      headers: { 'Content-Type': 'image/gif' },
    })
  })
  const page = await openURL('https://site.example.com/', 320, 240, new AbortController().signal)
  t.after(page.close)
  const logo = () => page.frame.boxes.find(b => b.node.attrs.id === 'logo')!
  assert.equal(logo().image?.width, 1)
  assert.equal(page.frame.boxes.find(b => b.node.attrs.id === 'large')?.image, undefined)
  const decoded = new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title) resolve() }
  })
  await page.evaluate(`const image = document.querySelector('#logo')
    image.onload = () => document.title = 'loaded'
    image.onerror = () => document.title = 'failed'
    image.src = 'data:image/gif;base64,${gif.toString('base64')}'`)
  await decoded
  assert.equal(page.doc.title, 'loaded')
  assert.equal(logo().image?.height, 1)
  assert.equal(logo().node.picture?.complete, true)
})

test('classic CDN scripts need anonymous opt-in, CORS and a JavaScript MIME type', { timeout: 5000 }, async t => {
  const base = 'https://site.example.com', cdn = 'https://cdn.example.com'
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.origin === base) return new Response(`
      <script src="${cdn}/implicit"></script>
      <script src="${cdn}/credentials" crossorigin="use-credentials"></script>
      <script src="${cdn}/protected" integrity="sha256-abc" crossorigin></script>
      <script src="https://127.0.0.1/local" crossorigin></script>
      <script src="${cdn}/wrong-origin" crossorigin></script>
      <script src="${cdn}/plain" crossorigin></script>
      <script src="${cdn}/library" crossorigin="anonymous"></script>
      <script>
        document.title += 'inline'
        const s = document.createElement('script')
        s.crossOrigin = 'anonymous'
        s.src = '${cdn}/late'
        s.onload = () => document.title += 'loaded'
        document.head.append(s)
      </script>`, { headers: { 'Content-Type': 'text/html' } })
    const headers = new Headers(init.headers)
    seen.push(url.pathname)
    assert.equal(init.credentials, 'omit')
    assert.equal(init.redirect, 'error')
    assert.equal(headers.get('Origin'), base)
    assert.equal(headers.has('Cookie'), false)
    return new Response('document.title += "' + url.pathname + '"', { headers: {
      'Content-Type': url.pathname === '/plain' ? 'text/plain' : 'text/javascript',
      'Access-Control-Allow-Origin': url.pathname === '/wrong-origin' ? 'https://other.example.com'
        : url.pathname === '/late' ? '*' : base,
    } })
  })
  const page = await openURL(base, 320, 240, new AbortController().signal)
  t.after(page.close)
  assert.ok(page.doc.title.startsWith('/libraryinline'), page.doc.title)
  if (!page.doc.title.endsWith('loaded')) await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title.endsWith('loaded')) resolve() }
  })
  assert.deepEqual(seen.sort(), ['/late', '/library', '/plain', '/wrong-origin'])
  assert.equal(page.doc.title, '/libraryinline/lateloaded')
  assert.deepEqual(page.errors, [])
})

test('cross-origin module scripts load relative imports once and reject unapproved chunks', { timeout: 5000 }, async t => {
  const base = 'https://site.example.com', cdn = 'https://cdn.example.com'
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.origin === base) return new Response(`
      <link rel="modulepreload" href="${cdn}/app/shared.js">
      <script type="module" src="${cdn}/app/index.js"></script>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).get('Origin'), base)
    const sources: Record<string, string> = {
      '/app/index.js': `
        import { value } from './shared.js'
        document.title = value
        import('./late.js').then(async m => {
          document.title += m.extra
          try { await import('./private.js') } catch { document.title += '/blocked' }
        })`,
      '/app/shared.js': 'export const value = "loaded"',
      '/app/late.js': 'export { value as extra } from "./shared.js"',
      '/app/private.js': 'document.title = "leaked"',
    }
    return new Response(sources[url.pathname], { headers: {
      'Content-Type': 'text/javascript',
      'Access-Control-Allow-Origin': url.pathname === '/app/private.js' ? 'null' : '*',
    } })
  })
  const page = await openURL(base, 320, 240, new AbortController().signal)
  t.after(page.close)
  if (!page.doc.title.endsWith('/blocked')) await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title.endsWith('/blocked')) resolve() }
  })
  assert.equal(page.doc.title, 'loadedloaded/blocked')
  assert.deepEqual(seen.sort(), ['index', 'late', 'private', 'shared'].map(name => '/app/' + name + '.js'))
  assert.deepEqual(page.errors, [])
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

test('CSS font loading shares requests, reflows text and rejects failed faces', { timeout: 4000 }, async t => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/') return new Response(`<style>
      @font-face {font-family: Late;src:url("/late.woff2")}
      @font-face {font-family: Missing;src:url("/missing.woff2")}
      main::before {content:"A";color:red}
    </style><main>label</main>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    return new Response(url.pathname === '/late.woff2' ? face : null, { headers: { 'Content-Type': 'font/woff2' } })
  })
  const page = await openURL('https://site.example.com/', 320, 240, new AbortController().signal)
  t.after(page.close)
  const done = new Promise<void>(resolve => { page.onUpdate = () => { if (page.doc.title) resolve() } })
  await page.evaluate(`
    const main = document.querySelector('main'), before = getComputedStyle(main, '::before'), fonts = document.fonts
    main.style.fontFamily = 'Late'
    const values = [before.content, before.color, getComputedStyle(main, ':after').content,
      fonts.size, fonts.check('16px Late'), fonts.check('16px sans-serif')]
    const load = fonts.load('16px Late'), again = fonts.load('16px late')
    values.push(fonts.status)
    Promise.all([load, again, fonts.ready]).then(async ([[a], [b], ready]) => {
      values.push(a === b, ready === fonts, fonts.check('16px Late'))
      try { await fonts.load('16px Missing') } catch (e) { values.push(e.name) }
      document.title = [...values, fonts.status].join('/')
    })
  `)
  await done
  assert.deepEqual(seen, ['/late.woff2', '/missing.woff2'])
  assert.equal(page.doc.title, '"A"/rgb(255, 0, 0)/none/2/false/true/loading/true/true/true/NetworkError/loaded')
  assert.ok(page.frame.drawings.some(d => 'text' in d && d.text === 'label' && d.font.includes('LumaWeb')))
})

test('font matching uses weight, source order and Unicode coverage for both layout and script', async t => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/') return new Response(`<style id="faces">
      @font-face {font-family: Subset; font-weight:300; src:url("/thin.woff2")}
      @font-face {font-family: Subset; font-weight:500; src:url("/bold.woff2")}
      @font-face {font-family: Subset; font-weight:500; unicode-range:U+04??; src:url("/cyrillic.woff2")}
      @font-face {font-family: Subset; font-weight:500; unicode-range:U+00-7F; src:url("/latin.woff2")}
      @font-face {font-family: Subset; font-weight:500; font-style:italic; src:url("/italic.woff2")}
      @font-face {font-family: Other; src:url("/latin.woff2")}
      main {font:400 18px Subset,Arial}
    </style><main>Heading</main><i style="font-family:Other">Example</i>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    return new Response(face, { headers: { 'Content-Type': 'font/woff2' } })
  })
  const page = await openURL('https://site.example.com/', 320, 240, new AbortController().signal)
  t.after(page.close)
  assert.deepEqual(seen, ['/latin.woff2'])
  const font = () => page.frame.drawings.find(d => 'text' in d && d.text === 'Heading' && d.font.includes('LumaWeb'))
  assert.ok(font())
  await page.evaluate(`
    const set = document.fonts
    const checks = [set.size, set.check('400 18px Subset','T'), set.check('400 18px Subset','Б'),
      set.check('italic 500 18px Subset','T'), set.check('300 18px Subset','T')]
    const loading = set.load('18px Subset', 'TБ')
    loading.then(faces => { document.title = [...checks, faces.length, faces.every(f=>set.has(f))].join() })
  `)
  if (!page.doc.title) await new Promise<void>(resolve => { page.onUpdate = () => { if (page.doc.title) resolve() } })
  assert.equal(page.doc.title, '6,true,false,false,false,2,true')
  assert.deepEqual(seen, ['/latin.woff2', '/cyrillic.woff2'])
  await page.evaluate('faces.remove(); document.title = String(set.size)')
  assert.equal(page.doc.title, '0')
  assert.equal(font(), undefined)
  assert.deepEqual(page.errors, [])
})

test('adding and removing a script font updates the same document and cannot bypass CORS', { timeout: 4000 }, async t => {
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/') return new Response('<main style="font-family:Dynamic">test</main>', { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    return new Response(face, { headers: { 'Content-Type': 'font/woff2' } })
  })
  const page = await openURL('https://site.example.com/', 320, 240, new AbortController().signal)
  t.after(page.close)
  const done = new Promise<void>(resolve => { page.onUpdate = () => { if (page.doc.title) resolve() } })
  await page.evaluate(`
    const set = document.fonts, f = new FontFace('Dynamic', 'url("/data") format("woff2")')
    const blocked = new FontFace('Remote', 'url("https://cdn.example.com/font.woff2")')
    set.add(f).add(blocked)
    document.querySelector('main').getBoundingClientRect()
    const ready = set.ready
    Promise.all([f.loaded, ready, blocked.load().catch(e=>e.name)]).then(([loaded, s, error]) => {
      document.title = [loaded===f,s===set,set.has(f),f.status,error].join()
    })
  `)
  await done
  assert.equal(page.doc.title, 'true,true,true,loaded,NetworkError')
  assert.deepEqual(seen.sort(), ['/data', '/font.woff2'])
  const alias = () => page.frame.drawings.some(d => 'text' in d && d.text === 'test' && d.font.includes('LumaWeb'))
  assert.ok(alias())
  await page.evaluate('set.clear()')
  assert.equal(alias(), false)
  assert.deepEqual(page.errors, [])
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

test('local SVG references follow their own tree, preserveAspectRatio and live paint attributes', async t => {
  const page = await openPage(`<svg width="80" height="20" viewBox="0 0 40 20" preserveAspectRatio="none">
    <defs><symbol id="mark" viewBox="0 0 10 10"><rect width="10" height="10" rx="1" fill="currentColor"/></symbol></defs>
    <use href="#mark" x="10" width="20" height="20" style="color:red"/>
    <use id="cycle" href="#cycle"/><use href="https://example.org/icons.svg#mark"/>
  </svg><div id="host"></div>`, 120)
  t.after(page.close)
  const sample = () => {
    const ctx = rasterize(page.frame, 120).getContext('2d')
    return (x: number, y = 10) => [...ctx.getImageData(x, y, 1, 1).data]
  }
  const initial = sample()
  assert.deepEqual(initial(18), [255, 255, 255, 255])
  assert.deepEqual(initial(56), [255, 0, 0, 255])
  await page.evaluate(`
    document.querySelector('rect').setAttribute('fill','lime')
    const root = host.attachShadow({mode:'open'})
    root.innerHTML = '<svg width="80" height="20"><defs><circle id="mark" cx="20" cy="10" r="7" fill="blue"/></defs>' +
      '<use xlink:href="#mark"/></svg>'
  `)
  const current = sample()
  assert.deepEqual(current(56), [0, 255, 0, 255])
  assert.deepEqual(current(20, 30), [0, 0, 255, 255])
  assert.deepEqual(current(4, 24), [255, 255, 255, 255])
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

test('background images and alpha masks use the stylesheet URL and never resize their element', { timeout: 5000 }, async t => {
  const site = 'https://site.example.com', cdn = 'https://assets.example.com'
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL, init: RequestInit) => {
    if (url.origin === site) return new Response(`
      <link rel="stylesheet" href="${cdn}/css/art.css">
      <a href="/next"></a><div></div><i></i><span style="display:none;background-image:url(/hidden)"></span>
    `, { headers: { 'Content-Type': 'text/html' } })
    assert.equal(init.credentials, 'omit')
    assert.equal(new Headers(init.headers).get('origin'), site)
    seen.push(url.pathname)
    const headers = { 'Access-Control-Allow-Origin': '*', 'Content-Type': 'image/svg+xml' }
    if (url.pathname === '/css/art.css') return new Response(`
      body { margin:0; background:white }
      a, div, i { display:block; height:40px; width:40px }
      a { background: url(../cover.svg) center / cover no-repeat }
      div { color:#339966; background-color:currentColor; mask:url("./shape.svg") no-repeat center / contain }
      i { background-color:red; mask-image:url(bad.svg) }
    `, { headers: { ...headers, 'Content-Type': 'text/css' } })
    if (url.pathname === '/cover.svg') return new Response(
      '<svg width="120" height="40"><rect x="40" width="40" height="40" fill="#336699"/></svg>', { headers })
    if (url.pathname === '/css/shape.svg') return new Response(
      '<!-- icon --><svg width="20" height="20"><path d="M0 0H10V20H0Z"/></svg>', { headers })
    return new Response('<svg width="20" height="20"><image href="file:///unsafe"/></svg>', { headers })
  })
  const page = await openURL(site, 200, 160, new AbortController().signal)
  t.after(page.close)
  const ready = () => page.frame.boxes.some(b => b.backgroundImage) && page.frame.boxes.some(b => b.mask)
  if (!ready()) await new Promise<void>(resolve => { page.onUpdate = () => { if (ready()) resolve() } })
  assert.deepEqual(seen.sort(), ['/cover.svg', '/css/art.css', '/css/bad.svg', '/css/shape.svg'])
  const ctx = rasterize(page.frame, 200).getContext('2d')
  const pixel = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data]
  assert.deepEqual(pixel(4, 20), [51, 102, 153, 255])
  assert.deepEqual(pixel(4, 55), [51, 153, 102, 255])
  assert.deepEqual(pixel(35, 55), [255, 255, 255, 255])
  assert.deepEqual(pixel(10, 95), [255, 255, 255, 255])
  assert.equal(page.hitTest(38, 32)?.attrs.href, '/next')
  assert.equal(page.hitTest(42, 32), undefined)
})

test('a single dimension attribute scales the other dimension by the natural aspect ratio', async t => {
  const source = await openPage('<div style="height:40px"></div>', 80)
  const png = rasterize(source.frame, 80).toBuffer('image/png')
  source.close()
  const page = await openPage(`<img src="tile" width="24"><img src="tile" height="16">
    <img src="tile" width="32" height="32"><img src="tile" width="24" style="width:48px">`,
    120, { images: new Map([['tile', png]]) })
  t.after(page.close)
  const sizes = () => page.frame.boxes.filter(b => b.image).map(b => [b.width, b.height])
  assert.deepEqual(sizes(), [[24, 12], [32, 16], [32, 32], [48, 24]])
  page.resize(20)
  assert.deepEqual(sizes().slice(0, 2), [[20, 10], [20, 10]])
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

test('in-flight loads keep the original detached image and script event targets', { timeout: 3000 }, async t => {
  t.mock.method(globalThis, 'fetch', async (url: URL) => url.pathname === '/'
    ? new Response('<body></body>', { headers: { 'Content-Type': 'text/html' } })
    : new Response('', { status: 404 }))
  const page = await openURL('https://test.invalid/', 320, 240, new AbortController().signal)
  t.after(page.close)
  const completed = new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title.length === 2) resolve() }
  })
  const data = rasterize(page.frame, 320).toBuffer('image/png').toString('base64')
  await page.evaluate(`(() => {
    const image = new Image()
    image.note = 'i'
    image.onload = function () { document.title += this.note }
    image.src = 'data:image/png;base64,${data}'
    const script = document.createElement('script')
    script.note = 's'
    script.onerror = function () { document.title += this.note }
    script.src = 'missing.js'
    document.body.append(script)
    script.remove()
  })()`)
  await completed
  assert.deepEqual(page.errors, [])
  assert.equal([...page.doc.title].sort().join(''), 'is')
})

test('a gallery continues loading beyond the eager batch and shares the chosen responsive source', { timeout: 5000 }, async t => {
  const seen: string[] = []
  const source = await openPage('<p>cover</p>', 120)
  const png = rasterize(source.frame, 120).toBuffer('image/png')
  source.close()
  const cdn = 'https://images.example.com'
  const covers = Array.from({ length: 5 }, (_, i) => '<img src="' + cdn + '/' + i + '">').join('')
  const sources = 'srcset="' + cdn + '/small 300w, ' + cdn + '/big 600w" sizes="(max-width: 40em) 50vw, 500px"'
  let finish!: () => void
  const wait = new Promise<void>(resolve => { finish = resolve })
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.origin !== cdn) return new Response(covers + '<img ' + sources + '><img ' + sources + '>', {
      headers: { 'Content-Type': 'text/html' },
    })
    seen.push(url.pathname)
    if (url.pathname === '/small') await wait
    return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png', 'Access-Control-Allow-Origin': '*' } })
  })
  const page = await openURL('https://page.example.com/', 600, 400, new AbortController().signal)
  t.after(page.close)
  assert.equal(page.doc.querySelectorAll('img')[6]?.picture?.complete, false)
  const painted = () => new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.frame.boxes.filter(box => box.image).length === 7) resolve() }
  })
  const small = painted()
  finish()
  await small
  assert.deepEqual(seen.sort(), ['/0', '/1', '/2', '/3', '/4', '/small'])
  const big = painted()
  page.resize(800)
  await big
  assert.deepEqual(seen.slice(6), ['/big'])
})

test('picture chooses a supported source before img and responds to media, density and tree changes', { timeout: 5000 }, async t => {
  const source = await openPage('<div style="height:24px"></div>', 80)
  const png = rasterize(source.frame, 80).toBuffer('image/png')
  source.close()
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.pathname === '/') return new Response(`<picture id="container">
      <source type="image/unknown" srcset="/unknown">
      <source id="choice" type="image/png" media="(min-width:500px)" srcset="/wide 2x">
      <img id="pic" src="/fallback">
      <source srcset="/late">
      </picture><script>
        const describe=()=>[new URL(pic.currentSrc).pathname,pic.naturalWidth,pic.naturalHeight,pic.width].join()
        pic.onload=()=>document.title=describe()
        document.title=[container instanceof HTMLPictureElement,choice instanceof HTMLSourceElement,describe()].join()
      </script>`, { headers: { 'Content-Type': 'text/html' } })
    seen.push(url.pathname)
    return new Response(new Uint8Array(png), { headers: { 'Content-Type': 'image/png' } })
  })
  const page = await openURL('https://images.invalid/', 720, 240, new AbortController().signal)
  t.after(page.close)
  assert.equal(page.doc.title, 'true,true,/wide,40,12,40')
  const updated = (title: string) => new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title === title) resolve() }
  })
  const small = updated('/fallback,80,24,80')
  page.resize(370)
  await small
  const next = updated('/next,40,12,40')
  await page.evaluate("choice.media = 'all'; choice.srcset = '/next 160w'; choice.sizes = '80px'")
  await next
  const restored = updated('/fallback,80,24,80')
  await page.evaluate('choice.remove()')
  await restored
  assert.deepEqual(seen, ['/wide', '/fallback', '/next'])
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

test('canvas keeps its bitmap separate from CSS size and repaints without layout', async t => {
  const phases: string[] = []
  const engine = createEngine({ trace(step) { phases.push(step.phase) } })
  const page = await engine.openPage(`<body style="margin:0">
    <canvas id="art" width="10" height="5" style="display:block;width:100px;height:50px">fallback</canvas>
  `, 150, { height: 100 })
  t.after(page.close)
  const pixel = (x: number, scale = 1) =>
    [...rasterize(page.frame, 150, scale).getContext('2d').getImageData(x * scale, 22 * scale, 1, 1).data]
  const evaluate = async (code: string) => {
    await page.evaluate(code)
    assert.deepEqual(page.errors, [])
    return page.messages.at(-1)?.message
  }
  assert.equal(await evaluate(`
    const ctx = art.getContext('2d'), path = new Path2D()
    path.rect(0, 0, 5, 5);
    [art.width, art.offsetWidth, art.getContext('webgl'), ctx === art.getContext('2d'), ctx.isPointInPath(path, 2, 2)].join()
  `), '10,100,,true,true')
  phases.length = 0
  await evaluate('ctx.fillStyle = "red"; ctx.fill(path)')
  assert.deepEqual(pixel(20), [255, 0, 0, 255])
  assert.deepEqual(pixel(80), [255, 255, 255, 255])
  assert.ok(phases.includes('commit'))
  assert.ok(!phases.includes('layout'))
  assert.equal(await evaluate(`
    const pattern = ctx.createPattern(art, 'repeat')
    ctx.fillStyle = pattern
    ctx.save()
    const gradient = ctx.createLinearGradient(0, 0, 10, 0)
    gradient.addColorStop(0, 'blue')
    gradient.addColorStop(1, 'green')
    ctx.fillStyle = gradient
    ctx.fillRect(0, 0, 10, 5)
    ctx.restore()
    ctx.fillStyle === pattern
  `), 'true')
  assert.ok(pixel(20, 2)[2]! > pixel(80, 2)[2]!)
  await evaluate('ctx.fillRect(0, 0, 10, 5)')
  assert.deepEqual(pixel(20, 2), [255, 0, 0, 255])
  assert.equal(await evaluate(`
    const image = ctx.getImageData(1, 1, 1, 1)
    const cloned = structuredClone({image, bytes:image.data})
    art.width = art.width
    ctx.putImageData(cloned.image, 7, 2)
    ;[ctx.fillStyle, cloned.image.data === cloned.bytes, cloned.bytes !== image.data, art.toDataURL().slice(0,14)].join()
  `), '#000000,true,true,data:image/png')
  assert.deepEqual(pixel(20), [255, 255, 255, 255])
  assert.equal(await evaluate('Array.from(ctx.getImageData(7,2,1,1).data).join()'), '255,0,0,255')
})

test('canvas enforces origin checks through patterns, bitmap copies and resize', async t => {
  const gif = Buffer.from('R0lGODlhAQABAIAAAP8AAAAAACH5BAAAAAAALAAAAAABAAEAAAICRAEAOw==', 'base64')
  const page = await openPage(`<canvas id="art"></canvas><canvas id="copy"></canvas>
    <img id="local" src="/logo.gif"><img id="remote" src="https://cdn.example.org/logo.gif">`, 320, {
    loader: {
      address: 'https://site.example.com/', html: '', userAgent: 'Fixture', signal: new AbortController().signal,
      text: async () => '', pictures: async sources => new Map(sources.map(src => [src, gif])), artwork: async () => undefined,
    },
  })
  t.after(page.close)
  await page.evaluate(`
    const ctx = art.getContext('2d'), target = copy.getContext('2d')
    function read(canvas) {
      try { return canvas.getContext('2d').getImageData(0,0,1,1).data[0] }
      catch (e) { return e.name }
    }
    ctx.drawImage(local, 0, 0)
    const results = [read(art)]
    ctx.fillStyle = ctx.createPattern(remote, 'repeat')
    results.push(read(art))
    target.drawImage(art, 0, 0)
    try { copy.toDataURL() } catch (e) { results.push(e.name) }
    ctx.clearRect(0, 0, 1, 1)
    results.push(read(art))
    art.height = 1
    results.push(read(art), read(copy))
    results.join()
  `)
  assert.deepEqual(page.errors, [])
  assert.equal(page.messages.at(-1)?.message, '255,SecurityError,SecurityError,SecurityError,0,SecurityError')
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

test('images skipped during preloading stay pending until layout exposes them and do not retry errors', { timeout: 5000 }, async t => {
  const sample = await openPage('<div style="height:8px;background:red"></div>', 20)
  const png = rasterize(sample.frame, 20).toBuffer('image/png')
  sample.close()
  const seen: string[] = []
  t.mock.method(globalThis, 'fetch', async (url: URL) => {
    if (url.hostname === 'site.example.com') {
      return new Response(`<img src="https://cdn.example.com/denied">
        <div hidden id=cards><img src="https://cdn.example.com/tile" id=tile>
          <img src="https://cdn.example.com/tile" id=duplicate></div>
        <script>tile.onload = () => document.title = tile.naturalWidth</script>`,
        { headers: { 'Content-Type': 'text/html' } })
    }
    seen.push(url.pathname)
    return new Response(new Uint8Array(png), { headers: {
      'Content-Type': 'image/png', 'Access-Control-Allow-Origin': url.pathname === '/denied' ? 'null' : '*',
    } })
  })
  const page = await openURL('https://site.example.com/', 600, 400, new AbortController().signal)
  t.after(page.close)
  await page.evaluate('tile.complete')
  assert.equal(page.messages.at(-1)?.message, 'false')
  assert.deepEqual(seen, ['/denied'])
  const loaded = new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title === '20') resolve() }
  })
  await page.evaluate('cards.hidden=false')
  await loaded
  page.resize(320)
  assert.equal(page.frame.boxes.filter(box => box.image).length, 2)
  assert.deepEqual(seen, ['/denied', '/tile'])
  assert.deepEqual(page.errors, [])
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
