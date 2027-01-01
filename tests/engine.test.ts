import assert from 'node:assert/strict'
import { test } from 'node:test'
import { openPage, rasterize, textOf, type Page } from '@luma/engine'
import { home, loadArticle } from '../apps/desktop/src/library.ts'

function click(page: Page) {
  const { x, y } = page.frame.targets[0]!
  page.pointerDown(x + 3, y + 3)
  page.pointerUp(x + 3, y + 3)
}

for (const address of [home, 'luma://notes/lake']) {
  test(address + ' · two DOM writes produce one frame and two extra lines', async t => {
    const page = await loadArticle(address, 1000)
    t.after(() => page.close())
    const before = page.frame.targets[1]!.y
    const cover = rasterize(page.frame, 1000).toBuffer('image/png')
    assert.ok(page.frame.boxes.some(box => box.image && box.height === 280))
    click(page)
    assert.deepEqual(page.errors, [])
    assert.equal(page.frameCount, 2)
    assert.equal(textOf(page.doc.getElementById('more')!), '收起')
    assert.equal(page.frame.targets[1]!.y - before, 48)
    assert.notDeepEqual(rasterize(page.frame, 1000).toBuffer('image/png'), cover)
    click(page)
    assert.equal(page.frameCount, 3)
    assert.deepEqual(rasterize(page.frame, 1000).toBuffer('image/png'), cover)
  })
}

test('ID beats class, later equal selectors win, text inherits color and wraps', async t => {
  const page = await openPage(`
    <style>#story {color: blue} .intro {color: gray} #story {color: teal}</style>
    <main class="intro" id="story"><p>一段会换行的中文文字</p></main>
    <button>OK</button>`, 400)
  t.after(() => page.close())
  const line = page.frame.drawings.find(item => 'text' in item)
  assert.ok(line && 'color' in line && line.color === 'teal')
  const y = page.frame.targets[0]!.y
  page.resize(100)
  assert.ok(page.frame.targets[0]!.y > y)
  page.resize(100)
  assert.equal(page.frameCount, 2)
})

test('the same JS wrapper sees synchronous writes, then promise jobs run', async t => {
  const page = await openPage(`<button id="b">ready</button>
    <script>
      const b = document.getElementById('b')
      if (window !== globalThis || document.getElementById('none') !== null) throw Error('document')
      if (typeof process !== 'undefined' || typeof require !== 'undefined') throw Error('host leak')
      b.addEventListener('click', function(event) {
        if (event.target !== b || this !== document.getElementById('b')) throw Error('identity')
        b.textContent = 'now'
        Promise.resolve().then(() => b.textContent += ' later')
        b.textContent += ' again'
      })
    </script>`, 500)
  t.after(() => page.close())
  click(page)
  assert.deepEqual(page.errors, [])
  assert.equal(textOf(page.doc.getElementById('b')!), 'now again later')
  assert.equal(page.frameCount, 2)
})

test('event loop: click and Promise share one layout, a timer starts the next', { timeout: 3000 }, async t => {
  const page = await openPage(`<button>ready</button>
    <script>
      const button = document.querySelector('button')
      button.onclick = () => {
        const start = performance.now()
        button.textContent = 'click'
        setTimeout(() => {
          if (performance.now() < start || !Number.isFinite(performance.timeOrigin)) throw Error('clock')
          button.textContent += ' timer'
        }, 0)
        Promise.resolve().then(() => button.textContent += ' promise')
      }
    </script>`, 500)
  t.after(page.close)
  const updated = new Promise<void>(resolve => { page.onUpdate = resolve })
  const label = () => textOf(page.doc.querySelector('button')!)
  assert.equal(page.frameCount, 1)
  click(page)
  assert.equal(label(), 'click promise')
  assert.equal(page.frameCount, 2)
  await updated
  assert.deepEqual(page.errors, [])
  assert.equal(label(), 'click promise timer')
  assert.equal(page.frameCount, 3)
})

test('a drag, a removed listener and a closed page cannot dispatch a click', async () => {
  const page = await openPage(`<button id="b">test</button>
    <script>
      const b = document.getElementById('b')
      const fail = () => { throw Error('removed listener') }
      b.addEventListener('click', fail)
      b.removeEventListener('click', fail)
    </script>`, 300)
  page.pointerDown(1, 1)
  page.pointerUp(300, 1)
  click(page)
  page.close()
  assert.equal(page.hitTest(1, 1), undefined)
  assert.deepEqual(page.errors, [])
  assert.equal(page.frameCount, 1)
})

test('a thrown script leaves prior DOM writes intact and reports the error', async t => {
  const page = await openPage(`<button id="b">ready</button>
    <script>
      const b = document.getElementById('b')
      b.addEventListener('click', () => { b.textContent = 'saved'; throw Error('boom') })
    </script>`, 400)
  t.after(() => page.close())
  click(page)
  assert.match(page.errors[0]!, /boom/)
  assert.match(page.takeErrors()[0]!, /boom/)
  assert.deepEqual(page.takeErrors(), [])
  assert.equal(page.frameCount, 2)
  assert.equal(textOf(page.doc.getElementById('b')!), 'saved')
})

test('non-decimal literals support property access without modifying strings, patterns or comments', async t => {
  const page = await openPage(`<script>
    // 0b1.toString() is not executable here
    const text = "0xAB.toString()"
    const re = /0o77.toFixed/
    document.title = [0xAB.toString(16), 0b110.toFixed(1), 0o71.toString(), 0x1_0.toString(),
      text, re.source, \`0x1.toString() \${0xf.toFixed()}\`].join('|')
  </script>`, 320)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'ab|6.0|57|16|0xAB.toString()|0o77.toFixed|0x1.toString() 15')
})

test('inserted classic scripts run synchronously in the global scope and restore currentScript', async t => {
  const page = await openPage(`<script id="outer">
    "use strict"
    var state = ['start']
    const script = document.createElement('script')
    script.id = 'inner'
    script.text = '"use strict"; state.push(document.currentScript.id); var state; var installed = 1; ' +
      'Promise.resolve().then(() => state.push("promise"))'
    document.head.append(script)
    state.push(document.currentScript.id, window.installed)
    script.remove()
    document.head.append(script)
    const div = document.createElement('div')
    div.innerHTML = '<script>state.push("inert")<\\/script>'
    document.body.append(div)
  </script><script>document.title = state.join('/')</script>`, 320)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'start/inner/outer/1/promise')
})

test('interrupt an infinite script without hanging the host', { timeout: 3000 }, async t => {
  const page = await openPage('<p>ok</p><script>while (true) {}</script>', 300)
  t.after(() => page.close())
  assert.match(page.errors[0]!, /interrupted/)
  assert.ok(page.frame.height > 0)
})

test('delegated clicks retain target, cancel navigation and honor once and stopPropagation', async t => {
  const page = await openPage(`<main><a href="/next">Next</a></main><script>
    const link = document.querySelector('a')
    const parent = link.parentElement
    parent.addEventListener('click', function(e) {
      if (e.target === link && e.currentTarget === parent && this === parent) document.title += 'parent'
      e.preventDefault()
      e.stopPropagation()
    }, {once: true})
    document.addEventListener('click', () => document.title += 'doc')
    window.addEventListener('click', () => document.title += 'window')
  </script>`, 420)
  t.after(page.close)
  page.pointerDown(3, 3)
  assert.equal(page.pointerUp(3, 3), undefined)
  assert.equal(page.doc.title, 'parent')
  page.pointerDown(3, 3)
  assert.equal(page.pointerUp(3, 3)?.tag, 'a')
  assert.equal(page.doc.title, 'parentdocwindow')
  assert.deepEqual(page.errors, [])
})
