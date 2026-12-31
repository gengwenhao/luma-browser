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
