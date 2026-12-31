import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine, createJsdomDocument, openPage, textOf, type Page } from '@luma/engine'
import { loadArticle } from '../apps/desktop/src/library.ts'

function click(page: Page, id: string) {
  const box = page.frame.targets.find(b => b.node.attrs.id === id)!
  assert.ok(box)
  page.pointerDown(box.x + 6, box.y + 6)
  page.pointerUp(box.x + 6, box.y + 6)
}

for (const [name, createDocument] of [['parse5', undefined], ['jsdom', createJsdomDocument]] as const) {
  test(name + ' · lab uses real click order and line clamping at multiple widths', async t => {
    const page = await loadArticle('luma://lab', 1000, createEngine({ createDocument }))
    t.after(page.close)
    const value = (id: string) => textOf(page.doc.getElementById(id)!)
    const order = () => page.doc.querySelectorAll('.slot').map(node => textOf(node)[0]).join('')
    assert.match(value('size'), /66px/)
    assert.equal(page.frameCount, 1)
    click(page, 'direct')
    assert.equal(order(), 'AMB')
    click(page, 'nested')
    assert.equal(order(), 'ABM')
    click(page, 'toggle')
    assert.ok(page.frame.boxes.find(b => b.node.attrs.id === 'copy')!.height > 66)
    page.resize(450)
    click(page, 'toggle')
    assert.match(value('size'), /66px/)
    page.resize(1000)
    assert.deepEqual(page.errors, [])
  })
}

test('clipping stops measurement and removes invisible inline hit targets', async t => {
  const page = await openPage(`<style>
    #summary {display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden;line-height:22px}
    #summary.plain {display:block} a {display:inline}
  </style><div id="summary">一段<br>两段<br>三段<br><a href="/more">四段</a></div>
  <button id="after">After</button>`, 452)
  t.after(page.close)
  assert.equal(page.frame.boxes.find(box => box.node.attrs.id === 'after')!.y, 66)
  assert.equal(page.frame.targets.some(box => box.node.tag === 'a'), false)
  assert.ok(page.frame.drawings.some(d => 'text' in d && d.text.endsWith('…')))
  page.doc.change(page.doc.getElementById('summary')!.nodeId, 'class', 'plain')
  page.resize(451)
  assert.equal(page.frame.boxes.find(box => box.node.attrs.id === 'after')!.y, 88)
  assert.ok(page.frame.targets.some(box => box.node.tag === 'a'))
})

test('jsdom backs live complex queries, form ownership and isolated QuickJS state', async t => {
  const engine = createEngine({ createDocument: createJsdomDocument })
  const page = await engine.openPage(`<form action="/send"><input name="key" value="a"><button>Send</button></form>
    <script>
      const field = document.querySelector('form > input:first-of-type')
      const copy = field.cloneNode(true)
      copy.value = 'new'
      field.before(copy)
      if (document.querySelector('input:nth-of-type(2)') !== field) throw Error('identity')
      if (typeof require !== 'undefined' || typeof process !== 'undefined') throw Error('host leak')
      document.title += 'once'
    </script>`, 640)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'once')
  assert.equal(page.doc.formURL(page.doc.querySelector('button')!.nodeId, 'https://test.invalid/')?.search, '?key=new&key=a')
})

test('late asynchronous paint is discarded on resize and only the latest image is committed', async t => {
  const release: Array<() => void> = []
  const widths: number[] = []
  const engine = createEngine({
    async createRenderer() {
      return Object.assign(() => { throw Error('unexpected synchronous render') }, {
        async present(width: number) {
          widths.push(width)
          if (width === 400) await new Promise<void>(resolve => release.push(resolve))
          return { boxes: [], targets: [], drawings: [], height: width }
        },
      })
    },
  })
  const page = await engine.openPage('<p>test</p>', 500)
  t.after(page.close)
  page.resize(400)
  page.resize(300)
  page.resize(200)
  assert.equal(page.frame.height, 500)
  release[0]!()
  await page.whenPainted()
  assert.equal(page.frame.height, 200)
  assert.deepEqual(widths, [500, 400, 200])
  assert.equal(page.frameCount, 2)
})
