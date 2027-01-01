import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine, defaultModules, openPage } from '@luma/engine'
import { Browser, addressInput } from '../apps/desktop/src/browser.ts'
import { pageKey, shortcut } from '../apps/desktop/src/commands.ts'
import { Editor } from '../apps/desktop/src/editor.ts'
import { startPage } from '../apps/desktop/src/library.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

function local(html: string) {
  return createEngine({
    async loadDocument(address, signal) {
      return { address, signal, html, userAgent: 'Test', text: async () => '', pictures: async () => new Map() }
    },
  })
}

test('wheel input targets the inner scroller at page zoom, then chains to the viewport', async t => {
  const engine = local('<style>body{margin:0}main{width:120px;height:70px;overflow:auto}' +
    'section{height:160px}a{display:block;height:30px}footer{height:800px}</style>' +
    '<main><section></section><a href="/more">more</a></main><footer></footer>' +
    '<script>document.onwheel=e=>{if(e.deltaY===20 && e.clientY===50 && e instanceof WheelEvent)e.preventDefault()}</script>')
  const tab = await Browser.start(750, 550, 'desktop', engine, startPage)
  t.after(() => tab.close())
  await tab.open('https://example.test')
  tab.changeZoom(1)
  tab.changeZoom(1)
  const y = barHeight + 50 * tab.scale
  const link = () => tab.page.frame.targets.find(item => item.node.tag === 'a')!
  tab.wheel(10, y, 0, 25)
  assert.equal(link().y, 160)
  tab.wheel(10, y, 0, 150)
  assert.equal(tab.scroll, 0)
  assert.equal(link().y, 40)
  assert.equal(tab.linkAt(10, y), 'https://example.test/more')
  tab.wheel(10, y, 0, 50)
  assert.equal(tab.scroll, 40)
  assert.equal(tab.linkAt(10, y), undefined)
})

test('zoom and live resize share the CSS viewport, pointer coordinates and scroll limits', async t => {
  const engine = local(`<style>body {margin:0} button { position:absolute; left:80px; top:60px; width:130px; height:40px }
    @media(max-width:640px){button {left:220px}}</style>
    <div style="height:1200px"></div><button>click</button>
    <script>document.querySelector('button').addEventListener('click', () => {document.title = 'clicked'})</script>`)
  const tab = await Browser.start(750, 550, 'desktop', engine, startPage)
  t.after(() => tab.close())
  await tab.open('https://example.test')
  const page = tab.page
  assert.equal(page.frame.targets[0]?.x, 80)
  tab.changeZoom(1)
  tab.changeZoom(1)
  assert.equal(tab.zoom, 125)
  assert.equal(tab.viewportWidth, 600)
  assert.equal(tab.viewportHeight, 400)
  assert.equal(page.frame.targets[0]?.x, 220)
  tab.resize(850, 550)
  assert.equal(page.frame.targets[0]?.x, 80)
  tab.resize(775, 550)
  assert.equal(page.frame.targets[0]?.x, 220)
  tab.scrollBy(30)
  const x = 232 * 1.25, y = barHeight + (70 - 30) * 1.25
  assert.equal(tab.point(x, y).cursor, 'hand')
  tab.down(x, y)
  await tab.up(x, y)
  assert.equal(tab.title, 'clicked')
  assert.equal(tab.page, page)
  tab.scrollBy(Infinity)
  assert.equal(tab.scroll, page.frame.height - 400)
  tab.changeZoom(0)
  assert.equal(tab.scroll, page.frame.height - 500)
  assert.equal(tab.viewportWidth, 775)
})

test('find in page wraps, scrolls, updates on resize and discards matches on navigation', async t => {
  const engine = local('<p>Luma</p><div style="height:1100px"></div><p>luma</p><input type="hidden" value="Luma">')
  const tab = await Browser.start(800, 450, 'desktop', engine, startPage)
  t.after(() => tab.close())
  await tab.open('https://example.test')
  tab.search('luma')
  assert.equal(tab.find?.count, 2)
  tab.search('luma', -1)
  assert.equal(tab.find?.index, 1)
  assert.ok(tab.scroll > 600)
  tab.resize(360, 500)
  tab.draw()
  assert.equal(tab.find?.index, 1)
  tab.search('luma', 1)
  assert.equal(tab.find?.index, 0)
  assert.equal(tab.scroll, 0)
  tab.search('.*')
  assert.equal(tab.find?.count, 0)
  await tab.go('home')
  assert.equal(tab.find, undefined)
})

test('address bar distinguishes searches, internal pages, host names and unsafe schemes', () => {
  assert.equal(addressInput(' google.com '), 'google.com')
  assert.equal(addressInput('localhost:8080/a'), 'localhost:8080/a')
  assert.equal(addressInput('luma://lab'), 'luma://lab')
  assert.equal(addressInput('javascript:bad()'), 'javascript:bad()')
  assert.equal(new URL(addressInput('C++ & 浏览器')).searchParams.get('wd'), 'C++ & 浏览器')
  assert.equal(new URL(addressInput('node.js', true)).searchParams.get('wd'), 'node.js')
})

test('console runs in the page VM, drains jobs, and preserves the unmodified response source', async t => {
  const html = '<p>Original</p>'
  const page = await openPage(html, 400)
  t.after(page.close)
  await page.evaluate('typeof process + ":" + typeof require')
  assert.equal(page.messages.at(-1)?.message, 'undefined:undefined')
  await page.evaluate('Promise.resolve().then(() => { document.title = "changed" }); 6 * 7')
  assert.equal(page.messages.at(-1)?.message, '42')
  assert.equal(page.doc.title, 'changed')
  assert.equal(page.source, html)
  await page.evaluate('console.log("ready"); throw Error("expected")')
  assert.equal(page.messages.at(-2)?.message, 'ready')
  assert.equal(page.messages.at(-1)?.level, 'error')
  await page.evaluate('null')
  assert.equal(page.messages.at(-1)?.message, 'null')
})

test('an overlapping box intercepts hover and click together, including after a breakpoint', async t => {
  const page = await openPage('<style>button, aside { position:absolute; top:0; left:0; width:100px; height:80px }' +
    '@media (max-width:500px) { aside {pointer-events:none} }</style><button>OK</button><aside></aside>', 600)
  t.after(page.close)
  for (const [width, expected] of [[600, undefined], [400, 'button'], [580, undefined]] as const) {
    page.resize(width)
    assert.equal(page.hitTest(36, 32)?.tag, expected)
    page.pointerDown(36, 32)
    assert.equal(page.pointerUp(36, 32)?.tag, expected)
  }
})

test('resizing matches a fresh layout across media, nested percentages, viewport units and DOM writes', async t => {
  const styles = [
    'body { width:100% } main { width:80% } button { width:calc(100% - 20px) }',
    'body { --gap:2vw } main { margin-left: var(--gap) } button { width:55vw; height:10dvh }',
    'button { width:clamp(42px, 15%, 280px) }',
    'main { width:70% } button { width:60% } @media(max-height:500px) { main { width:45% } }',
    'main {display:flex; flex-wrap:wrap} button { width:110px }',
  ]
  for (const css of styles) {
    const html = '<style>' + css + '</style><main><button>Alpha</button>Some inline content <button>Beta</button></main>'
    const page = await openPage(html, 800, { height: 600 })
    const bounds = (p: typeof page) => p.frame.boxes.map(({ x, y, width, height }) => [x, y, width, height])
    try {
      for (const [w, h] of [[560, 440], [320, 720], [970, 480], [800, 600]] as const) {
        page.resize(w, h)
        const fresh = await openPage(html, w, { height: h })
        try { assert.deepEqual(bounds(page), bounds(fresh), css) } finally { fresh.close() }
      }
      await page.evaluate('document.querySelector("button").style.width = "127px"')
      assert.equal(page.frame.targets[0]!.width, 127)
    } finally { page.close() }
  }
})

test('zooming out covers the far corner at both pixel ratios', async t => {
  const engine = local('<style>html{background:#254975}</style><p>Hello</p>')
  const tab = await Browser.start(800, 550, 'desktop', engine, startPage)
  t.after(() => tab.close())
  await tab.open('https://example.test')
  for (const scale of [1, 2]) {
    tab.changeZoom(-1)
    tab.changeZoom(-1)
    const ctx = tab.draw(800 * scale, 550 * scale).getContext('2d')
    assert.deepEqual([...ctx.getImageData(798 * scale, 548 * scale, 1, 1).data], [37, 73, 117, 255])
  }
})

test('restoring a tab keeps the active entry, forward history, zoom and scroll, but not a failed URL', async t => {
  const engine = local('<div style="height:1500px"></div>')
  const tab = await Browser.start(800, 500, 'desktop', engine, startPage)
  const copy = await Browser.start(800, 500, 'desktop', engine, startPage)
  const failed = await Browser.start(800, 500, 'desktop', createEngine({
    async loadDocument() { throw new Error('offline') },
  }), startPage)
  t.after(() => { tab.close(); copy.close(); failed.close() })
  await tab.open('https://one.test')
  await tab.open('https://two.test')
  await tab.go('back')
  tab.changeZoom(1)
  tab.scrollBy(300)
  const state = tab.snapshot()
  await copy.restore(state)
  assert.deepEqual(copy.snapshot(), state)
  await copy.go('forward')
  assert.equal(copy.address, 'https://two.test/')
  await failed.restore(state)
  assert.ok(failed.status)
  assert.equal(failed.address, startPage)
  assert.equal(failed.can('back'), false)
})

test('a stable stylesheet survives a resize burst and invalidates on a breakpoint or DOM update', async t => {
  let reads = 0
  const engine = createEngine({
    createDocument(html) {
      const doc = defaultModules.createDocument(html)
      const box = doc.getElementById('watched')!
      Object.defineProperty(box.attrs, 'style', { get() { reads++; return 'width:50%' } })
      return doc
    },
  })
  const page = await engine.openPage('<style>@media (max-width:600px){div{height:60px}}</style><div id="watched">OK</div>', 960)
  t.after(page.close)
  const before = reads
  assert.ok(before > 0)
  for (let width = 940; width > 600; width -= 10) {
    page.resize(width)
    assert.equal(page.frame.boxes.find(box => box.node.attrs.id === 'watched')?.width, width / 2)
  }
  assert.equal(reads, before)
  page.resize(600)
  assert.ok(reads > before)
  const after = reads
  await page.evaluate('document.getElementById("watched").textContent = "new"')
  assert.ok(reads > after)
})

test('editing selections and undo work in Unicode code points', () => {
  const editor = new Editor('before')
  editor.insert('中文😀')
  editor.key('left', true)
  assert.equal(editor.selection, '😀')
  editor.insert('!')
  assert.equal(editor.text, '中文!')
  editor.key('undo')
  assert.equal(editor.selection, '😀')
  editor.key('redo')
  assert.equal(editor.text, '中文!')
  editor.key('backspace')
  editor.key('undo')
  assert.equal(editor.selected, false)
  editor.key('home')
  editor.key('delete')
  assert.equal(editor.text, '文!')
})

test('browser commands distinguish editor navigation, Mac and Windows shortcuts', () => {
  for (const [key, windows, mac, expected] of [
    ['t', { shift: 1 }, { shift: 1 }, 'restore'], ['n', { shift: 1 }, { shift: 1 }, 'private'],
    ['w', {}, {}, 'close'], ['w', { shift: 1 }, { shift: 1 }, 'closeWindow'],
    ['f', {}, {}, 'find'], ['9', {}, {}, 9], ['=', {}, {}, 'larger'], ['-', {}, {}, 'smaller'],
    ['u', {}, { alt: 1 }, 'source'], ['j', { shift: 1 }, { alt: 1 }, 'console'],
    ['j', {}, { shift: 1 }, 'downloads'], ['l', {}, {}, 'address'], ['g', { shift: 1 }, { shift: 1 }, 'findPrevious'],
  ] as const) {
    assert.equal(shortcut({ key, ctrl: 1, ...windows }, true), expected)
    assert.equal(shortcut({ key, super: 1, ...mac }, true), expected)
  }
  assert.equal(shortcut({ key: 'q', super: 1 }, true), 'quit')
  assert.equal(shortcut({ key: 'left', super: 1 }, true), undefined)
  assert.equal(shortcut({ key: 'left', super: 1 }, false), 'back')
  assert.equal(shortcut({ key: 'left', super: 1, alt: 1 }, true), 'previous')
  assert.equal(shortcut({ key: 'f', super: 1, ctrl: 1 }, false), 'fullscreen')
  assert.equal(shortcut({ key: 'j', ctrl: 1, altgr: 1 }, true), undefined)
})

test('ordinary keys reach the focused component with modifiers, shortcuts stay with the shell', async t => {
  const page = await openPage(`<button>Open</button><script>
    const button = document.querySelector('button')
    button.focus()
    button.onkeydown = e => { document.title = [e.key, e.code, e.shiftKey, e.repeat].join('/'); e.preventDefault() }
    button.onkeyup = e => document.title += '/' + e.type
  </script>`, 420)
  t.after(page.close)
  const input = pageKey({ key: 'down', shift: 1, repeat: 1 })!
  assert.equal(page.key(0, 'keydown', input.key, input), true)
  assert.equal(page.key(0, 'keyup', input.key), false)
  assert.equal(page.doc.title, 'ArrowDown/ArrowDown/true/true/keyup')
  assert.equal(pageKey({ key: 'g', capslock: 1 })?.key, 'G')
  assert.equal(pageKey({ key: 'w', super: 1 }), undefined)
  assert.equal(pageKey({ key: 'v', ctrl: 1 }), undefined)
})
