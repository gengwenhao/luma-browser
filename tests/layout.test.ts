import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openPage, rasterize, type Page } from '@luma/engine'

function box(page: Page, id: string) {
  const found = page.frame.boxes.find(item => item.node.attrs.id === id)
  assert.ok(found, 'missing box for ' + id)
  return found
}

function click(page: Page, id: string) {
  const { x, y, width, height } = box(page, id)
  page.pointerDown(x + width / 2, y + height / 2)
  page.pointerUp(x + width / 2, y + height / 2)
}

test('flex flow, basis and gaps honor shorthand variables, overrides and script edits', async t => {
  const page = await openPage(`<style>
    main{display:flex;width:145px;height:68px;--flow:wrap column;--size:0 0 30px;--gap:8px 15px;
      flex-flow:var(--flow);gap:var(--gap);column-gap:5px;align-content:start}
    main>div{width:65px;height:30px;flex:var(--size)}
    #c{flex-basis:20px}
    </style><main id="list"><div id="a"></div><div id="b"></div><div id="c"></div></main>`, 320)
  t.after(page.close)
  const rects = () => ['a', 'b', 'c'].map(id => {
    const { x, y, width, height } = box(page, id)
    return [x - box(page, 'list').x, y - box(page, 'list').y, width, height]
  })
  assert.deepEqual(rects(), [[0,0,65,30], [0,38,65,30], [70,0,65,20]])
  await page.evaluate("list.style.flexDirection = 'row-reverse'; list.style.flexWrap = 'nowrap'")
  assert.deepEqual(rects(), [[115,0,30,30], [80,0,30,30], [55,0,20,30]])
  assert.deepEqual(page.errors, [])
})

test('nested CSS math sizes flex items against the main axis and reflows their click targets', async t => {
  const page = await openPage(`<style>
    body{margin:0}main{display:flex;flex-wrap:wrap;gap:16px;--gap:16px;--span:4;--unit:calc((100% - (11 * var(--gap))) / 12)}
    a{height:20px;width:100%;--basis:var(--override, calc(var(--unit) * var(--span) + (var(--gap) * (var(--span) - 1))));
      flex:0 0 var(--basis)}
    aside{height:100px;display:flex;flex-direction:column}i{flex:0 0 calc(50% - 2px)}
    </style><main><a id="a">A</a><a id="b">B</a><a id="c">C</a></main><aside><i id="side"></i></aside>
    <script>b.onclick=()=>document.title+='B'</script>`, 320)
  t.after(page.close)
  for (const width of [320, 620, 320]) {
    page.resize(width)
    const w = (width - 32) / 3
    assert.deepEqual(['a', 'b', 'c'].map(id => [box(page, id).x, box(page, id).y, box(page, id).width]),
      [[0, 0, w], [w + 16, 0, w], [2 * w + 32, 0, w]])
    click(page, 'b')
  }
  assert.equal(page.doc.title, 'BBB')
  assert.equal(box(page, 'side').height, 48)
  await page.evaluate('getComputedStyle(b).flex')
  assert.equal(page.messages.at(-1)?.message, '0 0 calc(33.3333% - 10.6667px)')
  await page.evaluate("b.style.setProperty('--override', '24px')")
  assert.equal(box(page, 'b').width, 24)
  assert.deepEqual(page.errors, [])
})

test('slotted percentage heights use the actual parent and remain intrinsic when its height is auto', async t => {
  const page = await openPage(`<style>section{height:calc(100% - 8px)}b{display:block;height:39px}</style>
    <div id="host"><section id="content"><b></b></section></div>
    <script>host.attachShadow({mode:'open'}).innerHTML='<main><slot></slot></main>'</script>`, 320, { height: 800 })
  t.after(page.close)
  assert.equal(box(page, 'content').height, 39)
  await page.evaluate("host.shadowRoot.querySelector('main').style.height='96px'")
  assert.equal(box(page, 'content').height, 88)
  await page.evaluate("host.shadowRoot.querySelector('main').style.height='auto'")
  page.resize(540, 360)
  assert.equal(box(page, 'content').height, 39)
  assert.deepEqual(page.errors, [])
})

test('nested variable fallbacks resolve CSS-wide keywords before measurement and paint', async t => {
  const page = await openPage(`<style>
    main{color:#606060;width:144px;font-size:24px;--x:1px}
    span{color:var(--ink,var(--unknown,inherit));font-weight:500}
    strong{color:currentColor} i{color:var(--other,unset)}
    div{width:var(--unknown,inherit);--x:inherit;margin-left:var(--x);font-size:var(--unknown,initial)}
  </style><main id="main"><span>bold</span><strong>current</strong><i>unset</i><div id="item">body</div></main>`, 400)
  t.after(page.close)
  const ink = (text: string) => page.frame.drawings.flatMap(d => 'text' in d && d.text === text ? [d.color] : [])[0]
  for (const text of ['bold', 'current', 'unset']) assert.equal(ink(text), '#606060')
  assert.equal(box(page, 'item').width, 144)
  assert.equal(box(page, 'item').x - box(page, 'main').x, 1)
  assert.equal(page.frame.computedStyle!(page.doc.getElementById('item')!)['font-size'], '16px')
  await page.evaluate("main.style.setProperty('--ink','#359159')")
  assert.equal(ink('bold'), '#359159')
})

test('a variable cycle invalidates every member before using the outer fallback', async t => {
  const page = await openPage('<style>main{--a:var(--b, 3px);--b:var(--a);--c:var(--a, 100px)}' +
    '#first{width:var(--a, 70px)}#second{width:var(--c)}</style>' +
    '<main><div id="first"></div><div id="second"></div></main>', 320)
  t.after(page.close)
  assert.deepEqual([box(page, 'first').width, box(page, 'second').width], [70, 100])
  await page.evaluate("document.querySelector('main').style.setProperty('--b', '25px')")
  assert.deepEqual([box(page, 'first').width, box(page, 'second').width], [25, 25])
})

test('nowrap preserves atomic widths, whitespace and the horizontal scroll range', async t => {
  const page = await openPage(`<style>body{margin:0}main{white-space:nowrap;overflow-x:auto;font:16px/20px Arial}
    a{display:inline-block;width:300px;height:40px}</style>
    <main id="row"><a id="first">A</a> <a id="second">B</a> <a id="last">C</a></main>`, 250, { height: 100 })
  t.after(page.close)
  const row = box(page, 'row')
  assert.equal(row.height, 40)
  assert.ok(row.metrics!.scrollWidth! > 900)
  assert.equal(box(page, 'first').width, 300)
  assert.ok(box(page, 'second').x > 300)
  await page.evaluate('row.scrollLeft = 9999')
  assert.equal(page.hitTest(30, 20)?.attrs.id, 'last')
  await page.evaluate("row.style.whiteSpace = 'normal'")
  assert.equal(box(page, 'row').height, 120)
})

test('font variables set line metrics after cascading, preserving later longhands', async t => {
  const page = await openPage('<style>' +
    ':root{--title:italic 600 1.25rem / 130% sans-serif} main{font:var(--title)}' +
    'small{font-size:12px} #sub{font:var(--title);font-weight:400;line-height:2}' +
    '@media(max-width:400px){:root{--title:normal 16px/24px serif}}' +
    '</style><main id="title">title<small id="note">note</small></main><div id="sub">subtitle</div>', 600)
  t.after(page.close)
  // A shared line-height can still need a taller line to align both baselines.
  const lineHeight = (id: string) => page.frame.computedStyle!(box(page, id).node)['line-height']
  assert.equal(lineHeight('title'), '26px')
  assert.equal(lineHeight('note'), '26px')
  assert.ok(box(page, 'title').height >= 26)
  assert.ok(box(page, 'note').height < 26)
  assert.equal(box(page, 'sub').height, 40)
  const font = (text: string) => page.frame.drawings.flatMap(d => 'text' in d && d.text === text ? [d.font] : [])[0]
  assert.match(font('title')!, /^italic 600 20px /)
  assert.match(font('subtitle')!, /^italic 400 20px /)
  page.resize(360)
  assert.equal(lineHeight('title'), '24px')
  assert.ok(box(page, 'title').height >= 24 && box(page, 'title').height < 28)
  assert.equal(box(page, 'sub').height, 32)
})

test('nested inline padding expands the link hit area only at the start and end of wrapped text', async t => {
  const page = await openPage('<a id="tag" href="#" style="display:inline;padding:0 12px 0 8px;border:1px solid red;opacity:.5">' +
    '<span id="inner" style="padding:0 4px;margin:0 2px;opacity:.5">alpha beta</span></a><span id="next">x</span>', 220)
  t.after(page.close)
  const start = box(page, 'tag')
  assert.equal(start.x, 0)
  assert.equal(box(page, 'inner').x, 11)
  assert.equal(box(page, 'inner').opacity, 0.25)
  assert.equal(start.width, box(page, 'next').x)
  assert.equal(page.hitTest(4, 9)?.attrs.id, 'tag')
  assert.equal(page.hitTest(start.width - 4, 9)?.attrs.id, 'tag')
  page.resize(70)
  const lines = page.frame.boxes.filter(item => item.node.attrs.id === 'tag')
  assert.equal(lines.length, 2)
  assert.equal(lines[0]!.borders?.[1], undefined)
  assert.equal(lines[1]!.borders?.[3], undefined)
  assert.equal(page.frame.drawings.find(item => 'text' in item && item.text === 'beta')?.x, 0)
  assert.equal(lines[1]!.width, box(page, 'next').x)
  assert.equal(page.hitTest(lines[1]!.width - 4, 35)?.attrs.id, 'tag')
  page.resize(220)
  assert.equal(box(page, 'tag').width, start.width)
})

test('an atomic inline link wraps with individual words, including margins and hit regions', async t => {
  const page = await openPage('<style>body{margin:0}main{font:16px/20px sans-serif}' +
    'a{display:inline-block;width:52px;height:16px;margin-left:5px}</style>' +
    '<main>first<br>two<a id="tag" href="#details"></a>three</main>', 180)
  t.after(page.close)
  const start = box(page, 'tag')
  assert.equal(start.y, 20)
  const next = page.frame.drawings.find(d => 'text' in d && d.text === 'three')
  assert.ok(next && Math.abs(next.x - start.x - start.width) < 1)
  page.resize(68)
  assert.equal(box(page, 'tag').x, 5)
  assert.equal(box(page, 'tag').y, 40)
  assert.equal(page.hitTest(start.x + 1, start.y + 1), undefined)
  assert.equal(page.hitTest(6, 41)?.attrs.id, 'tag')
  page.resize(180)
  assert.equal(box(page, 'tag').x, start.x)
  assert.equal(page.hitTest(start.x + 1, start.y + 1)?.attrs.id, 'tag')
})

test('list markers follow the cascade and ordered list values without becoming DOM text', async t => {
  const page = await openPage('<ol reversed><li>a<li value=8>b<li>c</ol>' +
    '<ul><li>d<li style="list-style:none">e<li style="display:block">f</ul>', 260)
  t.after(page.close)
  assert.deepEqual(page.frame.drawings.flatMap(d => 'text' in d ? [d.text] : []),
    ['3.', 'a', '8.', 'b', '7.', 'c', '•', 'd', 'e', 'f'])
  assert.deepEqual(page.doc.querySelectorAll('li')[0]?.children, ['a'])
})

test('fixed boxes keep their static position and invalid declarations do not discard valid sizing', async t => {
  const page = await openPage('<!doctype html><style>body{margin:0}main{position:relative;margin:12px 18px}' +
    'header{height:35px}aside{position:absolute;position:fixed;_position:absolute;*top:500px;height:30px}' +
    'section{bad;position:relative;width:100%;height:90px}img{display:inline-block;height:100%;width:100%}' +
    'footer{height:1200px}</style><main><header></header><aside id="bar" style="width:50%; invalid">' +
    '<a href="#details" id="action">link</a></aside><section><img id="poster"></section><footer></footer></main>',
  600, { height: 450 })
  t.after(page.close)
  assert.equal(box(page, 'poster').height, 90)
  const bar = box(page, 'bar')
  assert.deepEqual([bar.fixed, bar.x, bar.y, bar.width], [true, 18, 47, 300])
  page.setScroll?.(310)
  assert.equal(page.hitTest(20, 360)?.attrs.id, 'action')
  page.resize(460, 450)
  assert.equal(box(page, 'bar').width, 230)
  assert.equal(box(page, 'bar').y, 47)
})

test('a fit-content flex child keeps its content height and auto SVGs use their container width', async t => {
  const page = await openPage('<style>main{display:flex;height:1px}section{height:fit-content;padding:18px}' +
    'article{height:108px}aside{position:absolute;top:0;width:14px;height:14px}</style>' +
    '<main><section id="panel"><article></article><aside><svg id="close" viewBox="0 0 100 100"></svg></aside></section></main>', 600)
  t.after(page.close)
  assert.equal(box(page, 'panel').height, 144)
  assert.deepEqual([box(page, 'close').width, box(page, 'close').height], [14, 14])
})

test('a cover image fills a definite slot and uses its natural ratio when height is auto', async t => {
  const page = await openPage('<style>body{margin:0}section{height:180px}img{display:inline-block;object-fit:cover;' +
    'width:100%;height:100%}@media(max-width:400px){section{height:auto}}</style>' +
    '<section><img id="picture" width="120" height="90"></section>', 500)
  t.after(page.close)
  assert.equal(box(page, 'picture').height, 180)
  page.resize(300)
  assert.equal(box(page, 'picture').height, 225)
  page.resize(500)
  assert.equal(box(page, 'picture').height, 180)
})

test('positioned descendants share their nearest stacking context for paint and clicks', async t => {
  const page = await openPage(`<style>
    main{position:relative;z-index:1;width:240px;height:48px}
    button,aside{position:absolute;top:0;left:0;width:240px;height:48px}
    button{z-index:4;background:#336699}
    aside{z-index:3;background:#ffffff}
    @media(max-width:400px){section{position:relative;z-index:2}}
  </style><main><section><button id="action"></button></section><aside></aside></main>
  <script>document.querySelector('button').onclick = () => document.title += 'hit'</script>`, 540)
  t.after(page.close)
  for (const width of [540, 360, 540]) {
    page.resize(width, 260)
    const pixel = rasterize(page.frame, width).getContext('2d').getImageData(6, 6, 1, 1)
    assert.deepEqual([...pixel.data], width === 360 ? [255, 255, 255, 255] : [51, 102, 153, 255])
    click(page, 'action')
  }
  assert.equal(page.doc.title, 'hithit')
})

test('rounding a flex box never moves its last glyph to an unmeasured second line', async t => {
  const page = await openPage(`<style>
    button {display:flex;align-items:center;justify-content:center;width:108px;height:44px;
      font-size:17px;line-height:26px;font-weight:500;margin-left:0.5px}
  </style><button>搜索内容</button>`, 320)
  t.after(page.close)
  const lines = page.frame.drawings.filter(d => 'text' in d)
  assert.equal(lines.length, 1)
  assert.equal(lines[0]!.text, '搜索内容')
  assert.equal(lines[0]!.y, 22)
})

test('a scrollable axis allows flex content to shrink and body overflow propagates to the viewport', async t => {
  const page = await openPage(`<style>
    body{height:0;overflow-y:scroll} main{display:flex}
    section{display:flex;flex:1;overflow-y:hidden} article{width:640px;min-width:640px;height:800px}
  </style><main><section id="box"><article></article></section></main>`, 720, { height: 550 })
  t.after(page.close)
  for (const width of [720, 340, 720]) {
    page.resize(width, 550)
    const panel = box(page, 'box')
    assert.equal(panel.width, width)
    assert.equal(panel.metrics?.scrollWidth, Math.max(640, width))
    assert.equal(page.frame.height, 800)
    assert.equal(page.frame.computedStyle?.(panel.node)['overflow-x'], 'auto')
  }
})

test('clipped skip links keep geometry and become visible and clickable on focus', async t => {
  const page = await openPage(`<style>
    body { margin: 0 }
    a { position: absolute; left: 0; top: 0; width: 90px; height: 40px; background: #336699 }
    #skip:not(:focus) { clip: rect(1px, 1px, 1px, 1px) }
    #side { left: 100px; clip: rect(0 auto 20px 10px) }
    #under { background: #eeeeee }
  </style><a id="under" href="/"></a><a id="skip" href="#main"><span>Skip</span></a>
  <a id="side" href="/next"></a><script>const skip = document.getElementById('skip')</script>`, 300)
  t.after(page.close)
  const pixel = () => [...rasterize(page.frame, 300).getContext('2d').getImageData(75, 25, 1, 1).data]
  assert.equal(box(page, 'skip').width, 90)
  assert.equal(page.hitTest(5, 5)?.attrs.id, 'under')
  assert.deepEqual(pixel(), [238, 238, 238, 255])
  assert.equal(page.hitTest(105, 5), undefined)
  assert.equal(page.hitTest(115, 5)?.attrs.id, 'side')
  assert.equal(page.hitTest(115, 25), undefined)
  await page.evaluate("skip.focus(); document.title = document.querySelector(':focus').id")
  assert.equal(page.doc.title, 'skip')
  assert.equal(page.hitTest(75, 25)?.attrs.id, 'skip')
  assert.deepEqual(pixel(), [51, 102, 153, 255])
  await page.evaluate('skip.blur()')
  assert.equal(page.hitTest(75, 25)?.attrs.id, 'under')
})

test('a responsive search field keeps its hit area below icons and hidden controls', async t => {
  const page = await openPage(`<style>
      main { display: grid; width: 100%; grid-template-columns: 48px 1fr }
      svg { width: auto; height: 24px; fill: currentColor; color: #336699 }
      section { display: contents }
      textarea, button { grid-area: 1 / 2 / 2 / 3; margin-inline-start: 12px;
        width: calc(100% - 64px); height: 42px; border: none; padding: 0 }
      #overlay { pointer-events: none }
      #hidden { visibility: hidden }
      @media only screen and (max-height: 420px) { #overlay { display: none } }
    </style>
    <main>
      <svg id="icon" viewBox="0 0 48 24"><path d="M0 0H48V24H0Z"/></svg>
      <section><textarea id="query" name="q" rows="1"></textarea></section>
      <button id="hidden">Invisible</button>
      <button id="overlay">Icon</button>
    </main>`, 720, { height: 600 })
  t.after(page.close)
  const icon = box(page, 'icon')
  assert.deepEqual([icon.width, icon.height], [48, 24])
  const pixel = rasterize(page.frame, 720).getContext('2d').getImageData(12, 12, 1, 1)
  assert.deepEqual([...pixel.data], [51, 102, 153, 255])
  assert.equal(box(page, 'overlay').x, box(page, 'query').x)
  assert.ok(!page.frame.drawings.some(item => 'text' in item && item.text === 'Invisible'))
  for (const [w, h] of [[720, 600], [380, 400]] as const) {
    page.resize(w, h)
    const q = box(page, 'query')
    assert.equal(q.x, 60)
    assert.equal(page.hitTest(q.x + 12, q.y + 10)?.attrs.id, 'query')
    assert.equal(page.frame.targets.length, 1)
    assert.equal(page.frame.boxes.some(item => item.node.attrs.id === 'overlay'), h > 420)
  }
})

test('missing images wrap fallback text within the reserved content box', async t => {
  const page = await openPage('<img src="missing.png" width="240" height="135" style="width:100%;height:100%" ' +
    'alt="A picture with missing data">', 390, { height: 150 })
  t.after(page.close)
  const lines = () => page.frame.drawings.filter(d => 'text' in d)
  assert.deepEqual(lines().map(d => d.text), ['A picture with missing data'])
  page.resize(110, 150)
  assert.ok(lines().length > 1)
  assert.equal(lines().map(d => d.text).join(' '), 'A picture with missing data')
  assert.ok(lines().every(d => d.clip?.width === 110 && d.clip.height < 63))
  page.resize(390, 150)
  assert.equal(lines().length, 1)
})

test('implicit grid tracks resolve after mixed percentage padding and retain horizontal scrolling', async t => {
  const page = await openPage(`<style>
    main{display:grid;grid-template-rows:1fr;grid-auto-flow:column;overflow:auto;
      grid-auto-columns:calc(100% / (3 + 0) - 10px);gap:10px;
      padding:8px calc((100% - 240px) / 2 + 10px) 8px calc((100% - 240px) / 2 + 20px)}
    a{height:48px}</style><main id="rail"><a href="#" id="a"></a><a href="#"></a><a href="#"></a><a href="#" id="b"></a></main>`, 320)
  t.after(page.close)
  const positions = () => [box(page, 'a').x, box(page, 'a').width, box(page, 'b').x, box(page, 'rail').metrics?.scrollWidth]
  assert.deepEqual(positions(), [60, 60, 270, 380])
  await page.evaluate('rail.scrollLeft = 150')
  assert.deepEqual(positions(), [0, 60, 210, 380])
  assert.equal(page.hitTest(220, 18)?.attrs.id, 'b')
  await page.evaluate('rail.scrollLeft = 0')
  page.resize(400)
  assert.deepEqual(positions(), [100, 60, 310, 460])
  page.resize(320)
  assert.deepEqual(positions(), [60, 60, 270, 380])
})

test('compact media queries, grid spans and sibling filters reflow together', async t => {
  const page = await openPage('<style>' +
    'main,nav {display:grid;grid-gap:10px;grid-template-columns:repeat(2,1fr)}' +
    'nav {grid-template-rows:repeat(2,20px);grid-auto-flow:column}' +
    'nav a:nth-of-type(n+5) {display:none} article {height:50px}' +
    'aside {grid-column:span 2; grid-row:1 / 3}' +
    '@media(min-width:500px)and (max-width:900px){main {grid-template-columns:repeat(4,1fr)}}' +
    '</style><nav><a href="/a">One</a> <a href="/b" id="b">Two</a><a href="/c" id="c">Three</a>' +
    '<a href="/d">Four</a><a href="/e" id="e">Extra</a></nav>' +
    '<main><aside id="hero"></aside><article id="card"></article><article></article></main>', 630)
  t.after(page.close)
  assert.equal(box(page, 'b').y, 30)
  assert.equal(box(page, 'c').x, 320)
  assert.equal(page.frame.targets.length, 4)
  assert.equal(page.doc.querySelector('a:nth-last-child(2n + 1)')?.attrs.href, '/a')
  assert.equal(page.doc.querySelectorAll('a:nth-child(-n+2)').length, 2)
  for (const width of [630, 410, 630]) {
    page.resize(width)
    assert.equal(box(page, 'hero').width, width === 630 ? 310 : 410)
    assert.equal(box(page, 'card').x, width === 630 ? 320 : 0)
  }
})

test('media em and rem use the browser default in both CSS and matchMedia', async t => {
  const page = await openPage(`<style>
    html {font-size:10px} main {display:grid;grid-template-columns:1fr}
    @media all and (min-width:37.5rem) and (min-height:20em) {main {grid-template-columns:repeat(2,1fr)}}
  </style><main><article></article><article id="next"></article></main>`, 600, { height: 320 })
  t.after(page.close)
  for (const [width, height, x] of [[600, 320, 300], [599, 320, 0], [600, 319, 0], [640, 320, 320]] as const) {
    page.resize(width, height)
    assert.equal(box(page, 'next').x, x)
    await page.evaluate("matchMedia('(min-width:37.5em) and (min-height:20rem)').matches")
    assert.equal(page.messages.at(-1)?.message, String(!!x))
  }
})

test('attribute selectors match resource paths and space-separated tokens in CSS and scripts', async t => {
  const page = await openPage(`<style>
    [data-file*="/icons/"][data-name="a > b"] {width:42px}
  </style><div id="file" data-file="/icons/Bird.SVG" data-name="a > b" class="x y" lang="en-GB"></div>`, 300)
  t.after(page.close)
  assert.equal(box(page, 'file').width, 42)
  assert.equal(page.doc.querySelector('[data-file^="/icons/"][data-file$=".svg" i][class~=y][lang|=en]')?.attrs.id, 'file')
  assert.equal(page.doc.querySelector('[data-file*=""]'), null)
  assert.equal(page.doc.querySelector('[class~="x y"]'), null)
  assert.equal(page.doc.querySelector('[data-file$=".svg"]'), null)
})

test('repeated minmax tracks and named grid areas place a lead card across rows and columns', async t => {
  const page = await openPage(`<style>
    main {display:grid;grid-template-columns:repeat(3, minmax(0, 1fr));gap:10px;grid-auto-rows:40px;
      grid-template-areas:"lead lead side" "lead lead ."}
    a {grid-area:lead} article {grid-area:side}
    @media(max-width:400px) {main {grid-template-columns:1fr; grid-template-areas:"side" "lead"}}
  </style><main><a id="lead" href="/lead"></a><article id="side"></article></main>`, 620)
  t.after(page.close)
  for (const width of [620, 320, 620]) {
    page.resize(width)
    const lead = box(page, 'lead'), side = box(page, 'side')
    assert.deepEqual([lead.width, lead.height, lead.y, side.x], width === 620 ? [410, 90, 0, 420] : [320, 40, 50, 0])
    assert.equal(page.hitTest(10, 85)?.attrs.id, 'lead')
  }
})

test('an author display rule can reveal a hidden menu only at the active breakpoint', async t => {
  const page = await openPage(`<style>@media (min-width:40em) {nav {display:flex}}</style>
    <nav hidden><a href="/menu" style="width:80px;height:20px">Menu</a></nav><button hidden>Extra</button>`, 800)
  t.after(page.close)
  for (const width of [800, 420, 800]) {
    page.resize(width)
    assert.equal(page.hitTest(5, 5)?.attrs.href, width === 800 ? '/menu' : undefined)
    assert.equal(page.frame.targets.length, width === 800 ? 1 : 0)
    assert.ok(page.doc.querySelector('nav[hidden]'))
  }
})

test('order changes flex and grid placement and hit testing without changing document order', async t => {
  const page = await openPage(`<style>
    main {display:flex;flex-direction:column} a {height:24px}
    #title {order:2} #cover {order:-1}
    @media(max-width:400px) {main {display:grid;grid-template-columns:1fr 1fr}}
  </style><main><a id="title" href="/title">Title</a><a id="cover" href="/cover">Cover</a></main>`, 600)
  t.after(page.close)
  for (const width of [600, 320, 600]) {
    page.resize(width)
    assert.equal(page.doc.querySelector('main > a:first-child')?.attrs.id, 'title')
    assert.equal(page.hitTest(10, 10)?.attrs.id, 'cover')
    assert.equal(page.hitTest(width - 10, width === 600 ? 30 : 10)?.attrs.id, 'title')
  }
})

test('intrinsic block widths include padding and clamp fit-content between the two line sizes', async t => {
  const page = await openPage(`<style>section {padding:0 10px;box-sizing:content-box;margin-inline:auto}
    a {display:inline-block;width:80px;height:16px}</style>
    <section id="fit" style="width:fit-content"><a href="/1" id="first"></a><a href="/2" id="next"></a></section>
    <section id="min" style="width:min-content"><a></a><a></a></section>
    <section id="max" style="width:max-content"><a></a><a></a></section>`, 320)
  t.after(page.close)
  for (const width of [320, 140, 90, 320]) {
    page.resize(width)
    const fit = box(page, 'fit'), next = box(page, 'next')
    assert.equal(box(page, 'min').width, 100)
    assert.equal(box(page, 'max').width, 180)
    assert.equal(fit.width, Math.max(100, Math.min(width, 180)))
    assert.equal(fit.x, Math.max(0, (width - fit.width) / 2))
    assert.equal(next.y, width < 180 ? 16 : 0)
    assert.equal(page.hitTest(next.x + 1, next.y + 1)?.attrs.id, 'next')
  }
})

test('mixed percentage arithmetic follows the measured content box when resizing a flex row', async t => {
  const page = await openPage('<style>main { padding:0 12px; display:flex; gap:3px }' +
    'section { flex:none; width:calc((100% - 6px) / 3) }' +
    'section:last-child { width:calc(100% / 3 - 2px) }' +
    'a { display:block; width:100%; aspect-ratio:1 }' +
    '</style><main><section><a href="/item" id="cover"></a></section><section></section><section id="last"></section></main>', 630)
  t.after(page.close)
  for (const width of [630, 330, 630]) {
    page.resize(width)
    const item = box(page, 'cover'), size = (width - 30) / 3
    assert.deepEqual([item.width, item.height, box(page, 'last').x], [size, size, 12 + 2 * (size + 3)])
    assert.equal(page.hitTest(11 + size, 1)?.attrs.id, 'cover')
    assert.equal(page.hitTest(13 + size, 1)?.attrs.id, undefined)
  }
})

test('selector lists size icons inside stretched buttons and keep the input on its line', async t => {
  const page = await openPage('<style>' +
    'main { display:flex; height:40px } div { display:flex; align-items:center }' +
    'input { box-sizing:content-box; line-height:22px; padding:1px 0; border:0 }' +
    'button { width:64px; border:1px solid; padding:0 } .icon { display:inline-flex; width:24px }' +
    ':where(.icon, .other) { width:32px; height:24px } :is(button, #missing) .icon { height:24px }' +
    'button .icon { height:8px } .icon i { display:block; width:100%; height:100% }' +
    '</style><main><div><input id="q"></div><button><span class="icon"><i id="icon"></i></span></button></main>' +
    '<p><mark><strong id="label">Name</strong></mark><span id="text">: example</span></p>', 560)
  t.after(page.close)
  const input = box(page, 'q'), icon = box(page, 'icon')
  assert.deepEqual([input.height, input.y, icon.width, icon.height, icon.y], [24, 8, 24, 24, 8])
  const label = box(page, 'label'), text = box(page, 'text')
  assert.ok(Math.abs(label.y + label.height - text.y - text.height) <= 1)
})

test('generated boxes reserve responsive space and keep the covering link clickable', async t => {
  const page = await openPage(`<style>
    article { display:flex }
    .media { position:relative; flex:1; max-width:480px }
    .media:before { display:block; content:""; padding-top:56.25%; background:#396 }
    .media a { position:absolute; inset:0 }
    aside { width:160px }
    aside::after { content:" more" }
    @media(max-width:500px) { .media::before { padding-top:75% } aside::after { content:none } }
    section::before { height:20px; display:block }
  </style><article><div class="media" id="card"><a id="open" href="/detail"></a></div><aside>Read</aside></article>
  <section id="tail"></section>`, 800)
  t.after(page.close)
  for (const [w, width, height] of [[800, 480, 270], [400, 240, 180], [800, 480, 270]] as const) {
    page.resize(w)
    const card = box(page, 'card')
    assert.deepEqual([card.width, card.height, box(page, 'tail').y, box(page, 'tail').height], [width, height, height, 0])
    assert.equal(page.hitTest(width - 1, height - 1)?.attrs.id, 'open')
    assert.equal(page.hitTest(width - 1, height + 1), undefined)
    assert.equal(page.frame.drawings.some(d => 'text' in d && d.text.includes('more')), w === 800)
    assert.equal(page.doc.getElementById('card')!.children.length, 1)
    assert.deepEqual([...rasterize(page.frame, w).getContext('2d').getImageData(20, 30, 1, 1).data], [51, 153, 102, 255])
  }
})

test('wide and narrow layouts use the same document, recomputing media, grid and flex sizes', async t => {
  const page = await openPage(`
    <style>
      :root { --page: min(80%, 960px); --accent: #a47414 }
      header, main { width: var(--page); margin-inline: auto }
      header { display: flex; justify-content: space-between; height: 64px; align-items: center }
      button { width: 80px; height: 32px }
      main { display: grid; grid-template-columns: 40% 60%; align-items: center }
      #copy { font-size: clamp(18px, 3vw, 42px); line-height: 1 }
      em { color: var(--accent) }
      #media { aspect-ratio: 2; width: 100% }
      @media (max-width: 600px) {
        :root { --page: 90% }
        main { grid-template-columns: 1fr; gap: 16px }
        header button:last-child { display: none }
      }
    </style>
    <header><button id="first">A</button><button id="last">B</button></header>
    <main><div id="copy">甲<em>乙</em><br>丙</div><div id="media"></div></main>
  `, 1000)
  t.after(page.close)
  const wide = () => {
    assert.deepEqual([box(page, 'first').x, box(page, 'first').y, box(page, 'last').x], [100, 16, 820])
    assert.equal(box(page, 'copy').width, 320)
    assert.equal(box(page, 'copy').height, 60)
    assert.equal(box(page, 'media').x, 420)
    assert.equal(box(page, 'media').width, 480)
    assert.equal(box(page, 'media').height, 240)
    assert.equal(page.hitTest(840, 32)?.attrs.id, 'last')
  }
  wide()
  const line = page.frame.drawings.filter(item => 'text' in item)
  const a = line.find(item => item.text === '甲')!
  const b = line.find(item => item.text === '乙')!
  assert.equal(a.y, b.y)
  assert.ok(b.x > a.x)
  assert.equal(b.color, '#a47414')
  page.resize(600)
  assert.equal(page.frame.targets.length, 1)
  assert.equal(box(page, 'copy').width, 540)
  assert.equal(box(page, 'copy').height, 36)
  assert.equal(box(page, 'media').x, 30)
  assert.equal(box(page, 'media').y, box(page, 'copy').y + 36 + 16)
  page.resize(1000)
  wide()
})

test('absolute offsets skip intermediate static margins and clips', async t => {
  for (const style of ['position:relative', 'transform:translateX(3px);left:45px']) {
    const page = await openPage(`<section style="${style};width:200px;height:90px;margin:10px">
      <div style="height:60px"></div><article style="margin-left:45px;overflow:hidden">
        <button id="badge" style="position:absolute;width:45px;height:20px;right:0;bottom:0">time</button>
      </article></section>`, 320)
    t.after(page.close)
    const { x, y, clip } = box(page, 'badge')
    assert.deepEqual([x, y, clip], [style.startsWith('transform') ? 168 : 165, 80, undefined])
    assert.equal(page.hitTest(175, 87)?.attrs.id, 'badge')
    assert.equal(page.hitTest(220, 150), undefined)
  }
})

test('transforms share the same paint, clip and hit coordinates without scaling layout metrics', async t => {
  const page = await openPage(`<style>
    body{margin:0;height:170px}
    #panel{position:absolute;left:80px;top:100px;width:80px;height:20px;overflow:hidden;
      transform:rotate(-90deg);transform-origin:left bottom}
    #link{display:block;width:60px;height:10px;translate:10px;scale:2;transform-origin:0 0;background:red}
  </style><div id="panel"><a id="link" href="/next"></a></div>`, 240)
  t.after(page.close)
  await page.evaluate(`
    const rect = panel.getBoundingClientRect(), style = getComputedStyle(panel)
    ;[panel.offsetLeft, panel.offsetTop, panel.offsetWidth, panel.offsetHeight, style.width, style.transform,
      rect.x, rect.y, rect.width, rect.height, link.offsetWidth, link.getClientRects()[0].height].join('|')
  `)
  assert.equal(page.messages.at(-1)?.message, '80|100|80|20|80px|matrix(0, -1, 1, 0, 0, 0)|60|40|20|80|60|120')
  const ctx = rasterize(page.frame, 240, 2).getContext('2d')
  for (const [x, y, inside] of [[71, 49, true], [71, 30, false], [71, 115, false], [90, 105, false]] as const) {
    assert.equal(page.hitTest(x, y)?.attrs.id, inside ? 'link' : undefined)
    const pixel = ctx.getImageData(x * 2, y * 2, 1, 1).data
    assert.deepEqual([...pixel], inside ? [255, 0, 0, 255] : [255, 255, 255, 255])
  }
  await page.evaluate("panel.style.transform = 'scale(0)'")
  assert.equal(page.hitTest(71, 49), undefined)
  assert.equal(box(page, 'panel').width, 0)
  await page.evaluate("panel.style.transform = 'none'")
  assert.equal(page.hitTest(100, 105)?.attrs.id, 'link')
})

test('hit testing a rotated rectangle excludes the corners of its axis-aligned bounds', async t => {
  const page = await openPage(`<style>
    a{display:block;position:absolute;left:50px;top:50px;width:100px;height:50px;
      transform:translate(30px) rotate(20deg)}
    #small{width:10px;height:10px;transform:none;scale:.2}
    </style><a href="/" id="turn"></a><a href="/" id="small"></a>`, 250)
  t.after(page.close)
  assert.equal(page.hitTest(94, 40)?.attrs.id, 'turn')
  assert.equal(page.hitTest(80, 55), undefined)
  assert.equal(page.hitTest(54, 54)?.attrs.id, 'small')
  assert.equal(page.hitTest(56, 56), undefined)
})

test('absolute children are clipped for both pixels and pointer hits', async t => {
  const page = await openPage(`
    <style>
      main { display: grid; grid-template-columns: minmax(0, 1fr) 100px; gap: 20px }
      section { margin-left: 30px; height: 60px; position: relative; overflow: hidden; border-radius: 5px }
      a { position: absolute; width: 150%; height: 80px; left: -25%; top: -10px; background: #118833 }
    </style>
    <main><section id="clip"><a id="child"></a></section><aside id="other"></aside></main>
  `, 350)
  t.after(page.close)
  assert.equal(box(page, 'clip').width, 200)
  assert.equal(box(page, 'child').width, 300)
  assert.equal(box(page, 'other').x, 250)
  assert.equal(page.frame.height, 60)
  assert.equal(page.hitTest(10, 20), undefined)
  assert.equal(page.hitTest(50, 20)?.attrs.id, 'child')
  const ctx = rasterize(page.frame, 350).getContext('2d')
  const pixel = (x: number) => Array.from(ctx.getImageData(x, 20, 1, 1).data)
  assert.deepEqual(pixel(10), [255, 255, 255, 255])
  assert.deepEqual(pixel(50), [17, 136, 51, 255])
  assert.deepEqual(pixel(240), [255, 255, 255, 255])
})

test('a page script builds controls, changes the cascade and reflows once after microtasks', async t => {
  const page = await openPage(`
    <style>
      section { display: grid; gap: 10px }
      [aria-pressed=true] { background: #125e5c }
      [data-state=on] p:not(.fixed) { display: block }
      [data-state=off] p:not(.fixed) { display: none }
      p { height: 64px }
    </style>
    <p class="fixed">Outside</p>
    <section id="card" data-state="off"><strong>Title</strong><p id="extra">Content</p></section>
    <button id="next">Next</button>
    <script>
      const card = document.querySelector('#card')
      if (card.querySelectorAll('p').length !== 1) throw Error('scope')
      if (new TextEncoder().encode('文').length !== 3) throw Error('encoding')
      const control = document.createElement('button')
      control.id = 'show'
      control.append(card.querySelector('strong').cloneNode(true), document.createTextNode('!'))
      card.querySelector('p').before(control)
      control.addEventListener('click', () => {
        control.setAttribute('aria-pressed', 'true')
        Promise.resolve().then(() => { card.dataset.state = 'on' })
      })
    </script>
  `, 440)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.querySelectorAll('button')[0]?.attrs.id, 'show')
  const y = box(page, 'next').y
  click(page, 'show')
  assert.deepEqual(page.errors, [])
  assert.equal(box(page, 'show').background, '#125e5c')
  assert.equal(box(page, 'next').y - y, 74)
  assert.equal(page.frameCount, 2)
  page.resize(360)
  assert.equal(box(page, 'show').background, '#125e5c')
})

test('details toggles move following elements and hide closed links from hit tests', async t => {
  const page = await openPage(`<details><summary id="toggle">More</summary><a>Hidden</a></details>
    <div id="end">End</div>`, 380)
  t.after(page.close)
  const y = box(page, 'end').y
  assert.equal(page.frame.targets.length, 1)
  click(page, 'toggle')
  assert.ok(box(page, 'end').y > y)
  assert.equal(page.frame.targets.length, 2)
  click(page, 'toggle')
  assert.equal(box(page, 'end').y, y)
})

test('late styles keep specificity and source order across selector groups, media and edits', async t => {
  const unrelated = Array.from({ length: 2300 }, (_, i) => `.item${i}{width:1px}`).join('')
  const page = await openPage(`<style>
    #search { height: 48px } .last { width: 40px }
    ${unrelated}
    .first { width: 240px; height: 20px }
    form > .first.last { background: #336699 }
    [data-field] { width: 260px }
    @media(max-width:600px) { textarea.first { width: 180px } }
    .changed { width: 125px }
    </style>
    <form><textarea id="search" data-field class="first last"></textarea></form>
    <button id="modify">Change</button>
    <script>document.querySelector('button').onclick = () => {
      document.querySelector('textarea').className = 'changed'
    }</script>`, 800)
  t.after(page.close)
  assert.equal(box(page, 'search').height, 48)
  assert.equal(box(page, 'search').width, 260)
  assert.equal(box(page, 'search').background, '#336699')
  page.resize(540)
  assert.equal(box(page, 'search').width, 180)
  click(page, 'modify')
  assert.equal(box(page, 'search').width, 125)
})

test('a trailing float shares the current line without squeezing the following row', async t => {
  const page = await openPage(`<style>
    header i, nav span { display:inline-block; width:80px; height:28px }
    header a { float:right; width:56px; line-height:22px }
    nav span:not(:first-child) { margin-left:8px }
    nav span::before { content:"\\2713\\20 " }
  </style><header><i>Lists</i><a href="/more" id="more">More</a></header>
  <nav><span id="first">A</span><span>B</span><span>C</span><span id="last">D</span></nav>`, 348)
  t.after(page.close)
  assert.equal(box(page, 'more').y, 0)
  assert.equal(page.hitTest(320, 10)?.attrs.id, 'more')
  assert.deepEqual([box(page, 'first').y, box(page, 'last').y], [28, 28])
  const text = page.frame.drawings.filter(d => 'text' in d).map(d => d.text).join('')
  assert.ok(text.includes('✓ A'), text)
  page.resize(300)
  assert.equal(box(page, 'last').y, 56)
})

test('floated links keep an inline marker next to the title with a nested viewport margin', async t => {
  const page = await openPage(`<style>
    main { margin-top: min(100px, max(calc(20vh - 20px), 32px)); width: 320px }
    a { float: left; display: inline; width: 100%; line-height: 36px; white-space: nowrap }
    #rank { display: inline-block; width: 22px; margin-right: 4px; line-height: 18px }
    #title { display: inline }
    </style><header style="height:10px"></header><main id="news"><a href="/post" id="link">
      <span id="rank" style="display: ;">3</span><span id="title">Sample headline</span>
    </a></main>`, 700, { height: 400 })
  t.after(page.close)
  for (const [height, expected] of [[400, 70], [150, 42], [900, 110]] as const) {
    page.resize(700, height)
    const link = box(page, 'link'), rank = box(page, 'rank')
    const title = page.frame.drawings.find(item => 'text' in item && item.text === 'Sample headline')
    assert.ok(title)
    assert.equal(link.y, expected)
    assert.equal(rank.y + rank.height / 2, title.y)
    assert.ok(title.x >= rank.x + rank.width + 4)
    assert.equal(page.hitTest(title.x + 1, title.y)?.attrs.id, 'link')
  }
})

test('linear gradients paint a rounded border, padding box and multicolor surface', async t => {
  const page = await openPage(`<style>
    div { width: 100px; height: 40px; border-radius: 8px }
    #panel { border: 4px solid transparent; background: linear-gradient(white, white) padding-box,
      linear-gradient(90deg, red, blue) border-box }
    #button { background: linear-gradient(90deg, #ff0000 0%, rgb(0, 255, 0), #0000ff 100%) }
    </style><div id="panel"></div><div id="button"></div>`, 120)
  t.after(page.close)
  const ctx = rasterize(page.frame, 120).getContext('2d')
  const rgb = (x: number, y: number) => [...ctx.getImageData(x, y, 1, 1).data].slice(0, 3)
  assert.deepEqual(rgb(0, 0), [255, 255, 255])
  assert.deepEqual(rgb(50, 20), [255, 255, 255])
  assert.ok(rgb(1, 20)[0]! > 240)
  assert.ok(rgb(1, 20)[2]! < 16)
  assert.ok(rgb(98, 20)[0]! < 16)
  assert.ok(rgb(98, 20)[2]! > 240)
  assert.ok(rgb(50, 60)[1]! > 240)
  assert.ok(rgb(50, 60)[0]! < 16)
})

test('block table rows keep adjacent links in two columns with grouped CSS lengths', async t => {
  const page = await openPage(`<style>
    :root { --container: 608px; --gap: 16px }
    body { margin: 8px }
    tr { display: block; height: 40px; margin-bottom: 9px }
    td { flex: 1; padding: 0 }
    td:first-child { padding-right: calc(var(--gap) / 2); padding-left: 0 }
    td:last-child { padding-left: 8px }
    a { display: inline-flex; box-sizing: content-box; padding: 13px 12px; height: 14px;
        width: calc(((var(--container) - var(--gap)) / 2) - 24px); margin-bottom: -10px }
    </style><table><tr><td><a>Alpha</a></td><td><a>Beta</a></td></tr>
    <tr><td><a>Gamma</a></td><td><a>Delta</a></td></tr></table>`, 1000)
  t.after(page.close)
  const bounds = () => page.frame.targets.map(({ x, y, width, height }) => [x, y, width, height])
  const expected = [[8, 8, 296, 40], [320, 8, 296, 40], [8, 57, 296, 40], [320, 57, 296, 40]]
  assert.deepEqual(bounds(), expected)
  page.resize(800)
  assert.deepEqual(bounds(), expected)
  assert.equal(page.hitTest(330, 65), page.frame.targets[3]!.node)
  assert.equal(page.hitTest(330, 50), undefined)
})

test('a percentage-height textarea contributes its rows to an auto-sized grid track', async t => {
  const page = await openPage(`<style>
    form { display: flex; width: 100% }
    div { display: grid; padding-top: 14px; width: 100% }
    textarea { width: 100%; height: 100%; max-height: 22px; line-height: 22px; padding: 0 }
  </style><form><div><textarea rows="1" id="q" name="q"></textarea></div></form>`, 900)
  t.after(page.close)
  for (const width of [900, 320, 1200]) {
    page.resize(width, 320)
    const field = box(page, 'q')
    assert.equal(field.height, 22)
    assert.equal(page.hitTest(field.x + field.width / 2, field.y + 11), field.node)
    assert.ok(field.width > width * .8)
  }
})

test('incremental layout matches a fresh tree after sibling, ancestor, text and viewport changes', async t => {
  const style = `<style>
    html {font-size:12px} section {display:flex} article {width:25%;height:36px}
    article:empty {display:none} a {display:block;width:calc(100% - 8px);height:2rem;color:white;background:#123}
    article:nth-last-child(2) a {background:#246} article:first-child a {height:30px}
    article.on + article a {background:#147} .on ~ article {padding-left:5px}
    .small article {width:20%} #pin {position:fixed;bottom:0;right:0}
    @media(max-width:400px){section{flex-direction:column}article{width:100%}}
  </style>`
  const html = '<section><article><a href="/a">A</a></article><article><a href="/b">B</a></article><article></article></section>'
  const page = await openPage(style + html, 640, { height: 180 })
  t.after(page.close)
  const targets = (p: Page) => p.frame.targets.map(({ x, y, width, height }) =>
    [x, y, width, height, p.hitTest(x + width / 2, y + height / 2)?.attrs.href])
  for (const [command, width] of [
    ["const list = document.querySelector('section'); list.append(list.firstChild.cloneNode(true))", 640],
    ["list.firstChild.classList.add('on')", 640],
    ["list.firstChild.firstChild.textContent = 'Edit'", 640],
    ["list.firstChild.classList.remove('on')", 640],
    ["list.lastChild.firstChild.textContent = 'New'; list.className = 'small'", 640],
    ["list.prepend(list.lastChild); list.lastChild.innerHTML = '<a href=/d>D</a>'", 320],
    ["list.firstChild.firstChild.id = 'pin'; list.className = ''", 320],
    ["list.lastChild.remove(); list.firstChild.firstChild.removeAttribute('id')", 640],
  ] as const) {
    await page.evaluate(command + '; document.body.innerHTML')
    const markup = page.messages.at(-1)!
    assert.equal(markup.level, 'result', markup.message)
    page.resize(width, 180)
    const fresh = await openPage(style + markup.message, width, { height: 180 })
    try {
      assert.deepEqual(targets(page), targets(fresh))
      assert.ok(rasterize(page.frame, width).toBuffer('image/png').equals(rasterize(fresh.frame, width).toBuffer('image/png')), command)
    } finally { fresh.close() }
  }
})

test('a fixed search bar stays aligned with its hit area above later content after scroll and resize', async t => {
  const page = await openPage(`<style>
    body{margin:0}
    main{padding-top:56px}
    header{position:fixed;top:0;left:0;width:100%;height:56px;z-index:5;background:#0f0}
    input{width:50%;height:40px}
    section{height:1200px;background:#f00}
  </style><main><header><input id="search"></header><section></section></main>
  <script>const field = document.querySelector('input')
    field.onclick = () => document.title = 'clicked ' + field.getBoundingClientRect().top
  </script>`, 640, { height: 400 })
  t.after(page.close)
  assert.equal(box(page, 'search').y, 0)
  assert.equal(box(page, 'search').width, 320)
  assert.equal(page.frame.height, 1256)
  const ctx = rasterize(page.frame, 640).getContext('2d')
  assert.deepEqual([...ctx.getImageData(580, 20, 1, 1).data], [0, 255, 0, 255])
  page.setScroll!(300)
  page.resize(480, 300)
  assert.equal(box(page, 'search').width, 240)
  assert.equal(page.hitTest(50, 320)?.attrs.id, 'search')
  assert.equal(page.hitTest(50, 380), undefined)
  page.pointerDown(50, 320)
  page.pointerUp(50, 320)
  assert.equal(page.doc.title, 'clicked 0')
  assert.deepEqual(page.errors, [])
})

test('generated counters follow visible tree order, nested resets and sibling edits', async t => {
  const page = await openPage(`<style>
    main,section{counter-reset:row} p::before{counter-increment:row;content:attr(title) counters(row,".") "."}
    b::after{counter-set:row 27;content:counter(row,lower-alpha)}
    </style><main><p id="first" title="#">x</p><div><section><p></p><p></p></section></div><p></p><b></b><p></p></main>`, 220)
  t.after(page.close)
  const texts = () => page.frame.drawings.flatMap(d => 'text' in d ? [d.text] : [])
  assert.deepEqual(texts(), ['#1.x', '1.1.', '1.2.', '2.', 'aa', '28.'])
  await page.evaluate("first.hidden=true")
  assert.deepEqual(texts(), ['0.1.', '0.2.', '1.', 'aa', '28.'])
  await page.evaluate("first.hidden=false; first.before(document.createElement('p'))")
  assert.deepEqual(texts(), ['1.', '#2.x', '2.1.', '2.2.', '3.', 'aa', '28.'])
  assert.deepEqual(page.doc.getElementById('first')!.children, ['x'])
})

test('case conversion and preformatted lines are measured before drawing and hit testing', async t => {
  const page = await openPage(`<style>body{margin:0;font:16px/20px sans-serif;font-weight:300}
    a{display:inline;text-transform:uppercase}div{text-transform:capitalize}pre{margin:0;line-height:20px}
    </style><a lang=tr id=word href="/page">iyi</a><div>he<span>llo</span> world</div><pre>  one
  <b>two</b></pre>`, 210)
  t.after(page.close)
  const lines = page.frame.drawings.flatMap(d => 'text' in d ? [d] : [])
  assert.deepEqual(lines.map(d => d.text), ['İYİ', 'He', 'llo', 'World', '  one', '  ', 'two'])
  const end = lines[0]!
  assert.equal(page.hitTest(end.x + end.width! - 1, end.y)?.attrs.id, 'word')
  assert.equal(lines.at(-1)!.y - lines[4]!.y, 20)
  assert.match(lines.at(-1)!.font, /^400 /)
  assert.deepEqual(page.doc.getElementById('word')!.children, ['iyi'])
})

test('logical sizes and edges compete with physical declarations in each writing mode', async t => {
  const page = await openPage(`<style>
    *{box-sizing:content-box}
    main{width:42px;inline-size:96px;block-size:48px;padding-inline:4px 6px;padding-block:10px 12px;
      margin-inline-start:2px;border-block:2px solid red}
    #a{width:74px}#b{writing-mode:vertical-rl}#c{direction:rtl;padding-left:9px}
    #d{padding:2px;writing-mode:vertical-lr;direction:rtl}
  </style><main id=a></main><main id=b></main><main id=c></main><main id=d></main>`, 320)
  t.after(page.close)
  await page.evaluate(`JSON.stringify([a,b,c,d].map(n => {
    const c = getComputedStyle(n)
    return [n.offsetWidth, n.offsetHeight, c.inlineSize, c.blockSize, c.paddingInlineStart,
      c.marginInlineStart, c.paddingLeft, c.borderTopWidth]
  }))`)
  assert.deepEqual(JSON.parse(page.messages.at(-1)!.message), [
    [84, 74, '74px', '48px', '4px', '2px', '4px', '2px'],
    [74, 106, '96px', '48px', '4px', '2px', '12px', '0px'],
    [109, 74, '96px', '48px', '4px', '2px', '9px', '2px'],
    [56, 100, '96px', '48px', '2px', '2px', '2px', '0px'],
  ])
})

test('phantom lines collapse unless an inline edge or visible content keeps them open', async t => {
  const page = await openPage(`<style>body{margin:0;font:16px/24px sans-serif}
    #ghost{padding-top:3px}#edge{padding-left:2px}#item{display:inline list-item}
    pre{margin:0;tab-size:32px}</style><div><span id=ghost><i> </i></span></div>
    <div><span id=edge></span></div><div><span id=item>Item</span></div><pre>\ttext</pre>`, 320)
  t.after(page.close)
  assert.equal(box(page, 'ghost').height, 0)
  assert.equal(box(page, 'edge').width, 2)
  const item = box(page, 'item')
  assert.equal(page.frame.boxes.find(box => box.node === item.node.parent)?.y, 24)
  assert.equal(item.y - box(page, 'edge').y, 24)
  await page.evaluate('item.clientWidth')
  assert.equal(page.messages.at(-1)?.message, '0')
  const text = page.frame.drawings.find(d => 'text' in d && d.text === 'text')
  assert.equal(text?.x, 32)
})

test('only the animated sibling observes sampled keyframes in an otherwise identical cascade', async t => {
  const page = await openPage(`<style>div{width:20px;height:12px}</style><div id=a></div><div id=b></div>
    <div id=c></div><script>
      const effect = b.animate({ width:['20px', '80px'] }, 10000)
      effect.pause()
      effect.currentTime = 5000
    </script>`, 320)
  t.after(page.close)
  assert.deepEqual(['a', 'b', 'c'].map(id => box(page, id).width), [20, 50, 20])
  await page.evaluate('effect.cancel()')
  assert.equal(box(page, 'b').width, 20)
})

test('text inputs clip along the inline axis while disabled controls still participate in layout', async t => {
  const page = await openPage(`<style>
    input,textarea{display:block;width:100px;height:50px;padding:2px 3px 4px 6px;border:5px solid;box-sizing:content-box}
    #v{writing-mode:vertical-rl}
  </style><input id=h value=ready disabled><input id=v type=search><textarea id=area></textarea>`, 400)
  t.after(page.close)
  assert.equal(box(page, 'h').node.value, 'ready')
  assert.equal(page.hitTest(box(page, 'h').x + 10, box(page, 'h').y + 10), undefined)
  await page.evaluate(`JSON.stringify([h,v,area].map(n => [n.clientLeft, n.clientWidth, n.clientTop, n.clientHeight,
    n.scrollWidth, n.scrollHeight, getComputedStyle(n).paddingRight]))`)
  assert.deepEqual(JSON.parse(page.messages.at(-1)!.message), [
    [11, 100, 5, 56, 100, 56, '3px'], [5, 109, 7, 50, 109, 50, '3px'], [5, 109, 5, 56, 109, 56, '3px'],
  ])
  await page.evaluate('h.disabled = false')
  assert.equal(page.hitTest(box(page, 'h').x + 10, box(page, 'h').y + 10)?.attrs.id, 'h')
})

test('hidden beats default submit styling while an author display still wins', async t => {
  const page = await openPage(`<style>form{display:grid;grid-template-columns:1fr}</style>
    <form><input id=go type=submit hidden><input id=field></form>`, 300)
  t.after(page.close)
  const y = box(page, 'field').y
  assert.ok(!page.frame.boxes.some(b => b.node.attrs.id === 'go'))
  await page.evaluate("go.style.display='block'")
  assert.ok(box(page, 'field').y > y)
  await page.evaluate("go.style.display=''")
  assert.equal(box(page, 'field').y, y)
  await page.evaluate("go.hidden=false")
  assert.ok(box(page, 'field').y > y)
})

test('vertical flow shares its physical axes with element scrolling and flex gaps', async t => {
  const page = await openPage(`<style>
    section { writing-mode:vertical-rl; width:150px; height:100px; overflow:scroll }
    section div { width:300px; height:400px }
    main { display:flex; writing-mode:vertical-rl; direction:rtl; gap:10px 15px; width:120px; height:100px }
    main div { width:18px; height:24px }
  </style><section id=port dir=rtl><div id=child></div></section>
  <main id=rail><div id=one></div><div id=two></div></main>`, 440)
  t.after(page.close)
  await page.evaluate(`const pos = () => {
    const a = child.getBoundingClientRect(), b = port.getBoundingClientRect()
    return [a.x - b.x, a.y - b.y, port.scrollLeft, port.scrollTop].join()
  }
  const start = pos()
  port.scrollTo(-500, -500)
  start + '/' + pos()`)
  assert.equal(page.messages.at(-1)?.message, '-150,-300,0,0/0,0,-150,-300')
  await page.evaluate("port.style.writingMode='vertical-lr'; port.scrollTo(500,500); pos()")
  assert.equal(page.messages.at(-1)?.message, '-150,-300,150,0')
  assert.equal(box(page, 'two').y, box(page, 'one').y - 39)
  await page.evaluate("rail.style.flexDirection='column'")
  assert.equal(box(page, 'two').x, box(page, 'one').x - 28)
  assert.equal(box(page, 'two').y, box(page, 'rail').y + 76)
})

test('vertical block flow keeps a positioned inline as the offset parent at its border edge', async t => {
  const page = await openPage(`<section style="writing-mode:vertical-rl;width:100px;height:300px">
    XX <span id="outer" style="position:relative;border:10px solid;padding:5px">XX<i id="inner"
      style="position:absolute;left:0;top:0;width:5px;height:5px"></i>XX</span> ZZ
  </section>`, 360)
  t.after(page.close)
  await page.evaluate(`const rect = inner.getBoundingClientRect(), first = outer.getClientRects()[0]
    inner.offsetParent === outer && inner.offsetLeft === Math.round(rect.x - first.x) &&
    inner.offsetTop === Math.round(rect.y - first.y) && outer.clientWidth === 0`)
  assert.equal(page.messages.at(-1)?.message, 'true')
})

test('nested grids get the flexed width before resolving ratios and percentage children', async t => {
  const page = await openPage(`<style>
    section { display:flex }
    #card { flex:1 1 0px; min-width:120px; max-width:250px; display:grid; aspect-ratio:2; justify-content:center }
    #link, #media { width:100%; height:100% }
    #media { display:flex; aspect-ratio:2; align-items:center; justify-content:center; background:#008000 }
    #media b { width:90px; height:47px }
    #copy { flex:1; margin-left:10px }
  </style><section><aside id="card"><a id="link" href="/watch"><div id="media"><b></b></div></a></aside>
    <article id="copy">Caption</article></section>`, 600)
  t.after(page.close)
  for (const width of [600, 330, 600]) {
    page.resize(width)
    const expected = width === 600 ? 250 : 160
    for (const id of ['card', 'link', 'media']) {
      const b = box(page, id)
      assert.deepEqual([b.width, b.height], [expected, expected / 2])
    }
    assert.equal(page.hitTest(5, expected / 2 - 1)?.attrs.href, '/watch')
    assert.equal(page.hitTest(5, expected / 2 + 1)?.attrs.href, undefined)
  }
  await page.evaluate("copy.style.height = '195px'")
  assert.equal(box(page, 'card').height, 195)
  assert.equal(box(page, 'media').height, 195)
})

test('ratios transfer definite dimensions without erasing a larger content minimum', async t => {
  const page = await openPage(`<style>
    section { display:flex; width:0; height:100px }
    aside { aspect-ratio:1/2; height:100% }
    aside div { width:95px }
    main { display:flex; width:100px; height:100% }
    article { flex:1; height:100%; aspect-ratio:1 }
    article div { height:100% }
    footer { display:flex; flex-direction:column; flex-wrap:wrap; width:100px; aspect-ratio:1 }
    footer div { width:50px; height:100px }
  </style>
  <section><aside id="item"><div></div></aside></section>
  <main><article><div id="auto"></div></article></main>
  <div style="height:52px"><main><article><div id="known"></div></article></main></div>
  <footer id="wrap"><div></div><div id="second"></div></footer>`, 320)
  t.after(page.close)
  assert.equal(box(page, 'item').width, 95)
  assert.equal(box(page, 'auto').height, 100)
  assert.equal(box(page, 'known').height, 52)
  assert.equal(box(page, 'wrap').height, 100)
  assert.equal(box(page, 'second').x, box(page, 'wrap').x + 50)
  await page.evaluate("item.style.minWidth = '0px'")
  assert.equal(box(page, 'item').width, 0)
})

test('all resets old longhands without discarding custom properties, direction or later declarations', async t => {
  const page = await openPage(`<style>
    main { display:flex; color:#123456 }
    section { width:160px }
    header { height:50px }
    button { width:220px; background:red; padding:30px; color:blue }
  </style><main><section><header></header><button id="target"
    style="--n:50px; direction:rtl; padding:20px; all:unset; display:block; height:90%; line-height:0;
      aspect-ratio:1; min-height:var(--n)"></button></section></main>`, 300)
  t.after(page.close)
  await page.evaluate(`const s = getComputedStyle(target);
    [s.direction, s.paddingTop, s.color, s.backgroundColor, target.offsetWidth].join('/')`)
  assert.equal(page.messages.at(-1)?.message, 'rtl/0px/rgb(18, 52, 86)/rgba(0, 0, 0, 0)/90')
  await page.evaluate("target.style.height='100%'")
  assert.deepEqual([box(page, 'target').width, box(page, 'target').height], [100, 100])
})

test('bidirectional overrides paint fragments in visual order without rewriting the DOM or hit targets', async t => {
  const page = await openPage(`<p><bdo dir="rtl"><a style="display:inline;color:black" href="/first"
    id="first">C</a><a style="display:inline;color:black" href="/last" id="last">BA</a></bdo></p>`, 240)
  const reference = await openPage('<p style="color:black">ABC</p>', 240)
  t.after(page.close)
  t.after(reference.close)
  await page.evaluate('document.querySelector("p").textContent')
  assert.equal(page.messages.at(-1)?.message, 'CBA')
  assert.ok(box(page, 'last').x < box(page, 'first').x)
  assert.equal(page.hitTest(box(page, 'last').x + 2, box(page, 'last').y + 2)?.attrs.href, '/last')
  const paint = (p: Page) => rasterize(p.frame, 240).toBuffer('image/png')
  assert.ok(paint(page).equals(paint(reference)))
  await page.evaluate("document.querySelector('bdo').dir = 'ltr'")
  assert.ok(box(page, 'first').x < box(page, 'last').x)
})

test('vertical-align uses one line baseline for text, empty inlines and atomic links', async t => {
  const page = await openPage(`<style>
    body{margin:0;font:16px/20px sans-serif} i,a,b{display:inline-block;width:30px;height:10px}
    i{height:64px} #up{vertical-align:25%} #first{vertical-align:top} #last{vertical-align:bottom}
    #label{line-height:48px}
    </style><div id="row"><span id="empty"></span><i id="big"></i><b id="ref"></b><a href="#up" id="up"></a><b id="first"></b><b id="last"></b></div>
    <div><span id="label">Text</span></div>`, 260)
  t.after(page.close)
  const row = box(page, 'row'), big = box(page, 'big')
  assert.equal(big.y + big.height, box(page, 'ref').y + 10)
  assert.equal(box(page, 'up').y, box(page, 'ref').y - 5)
  assert.equal(box(page, 'first').y, row.y)
  assert.equal(box(page, 'last').y + 10, row.y + row.height)
  assert.ok(box(page, 'empty').y > big.y + 32)
  assert.ok(box(page, 'label').height < 48)
  const { x, y } = box(page, 'up')
  assert.equal(page.hitTest(x + 1, y + 1)?.attrs.id, 'up')
  await page.evaluate("up.style.verticalAlign='top'")
  assert.equal(box(page, 'up').y, row.y)
  assert.equal(page.hitTest(x + 1, y + 1), undefined)
  assert.equal(page.hitTest(x + 1, row.y + 1)?.attrs.id, 'up')
})

test('vertical text keeps links, mixed glyphs and selection aligned when the column height changes', async t => {
  const page = await openPage(`<style>
    body{margin:0} main{position:relative;writing-mode:vertical-rl;width:120px;height:160px;font:16px/24px Arial}
    a{display:inline;padding-block:2px;padding-inline:3px} @media(max-width:320px){main{height:70px}}
    </style><main><a id="link" href="#ok">介绍 Luma 浏览器</a><br><span id="title">标题</span></main>`, 400)
  t.after(page.close)
  await page.evaluate('const range = document.createRange(); range.selectNodeContents(link)')
  for (const width of [400, 300, 400]) {
    page.resize(width)
    const columns = page.frame.boxes.filter(b => b.node.attrs.id === 'link')
    assert.equal(columns.length, width === 300 ? 3 : 1)
    for (const {x, y, width, height} of columns) {
      assert.equal(page.hitTest(x + width / 2, y + height / 2)?.attrs.id, 'link')
    }
    assert.ok(page.frame.drawings.some(d => 'text' in d && d.text === 'Luma' && d.placement?.matrix[1] === 1))
    assert.ok(page.frame.drawings.some(d => 'text' in d && d.text === '介' && !d.placement))
    assert.ok(box(page, 'title').x < columns.at(-1)!.x)
    await page.evaluate(`Array.from(range.getClientRects()).every((rect, i) => {
      const box = link.getClientRects()[i]
      return rect.left === box.left + 2 && rect.right === box.right - 2 &&
        rect.top >= box.top && rect.bottom <= box.bottom
    }) && range.getClientRects().length === link.getClientRects().length`)
    assert.equal(page.messages.at(-1)?.message, 'true')
  }
})
