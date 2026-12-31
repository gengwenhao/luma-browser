import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine, createJsdomDocument } from '@luma/engine'
import { Browser } from '../apps/desktop/src/browser.ts'
import { home, lab, startPage } from '../apps/desktop/src/library.ts'
import { tabStrip } from '../apps/desktop/src/tabs.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

for (const createDocument of [undefined, createJsdomDocument]) {
  test((createDocument ? 'jsdom' : 'parse5') + ' · new tab only submits an intentional search or address', async t => {
    const urls: string[] = []
    const engine = createEngine({
      createDocument,
      async loadDocument(address, signal) {
        urls.push(address)
        return { address, signal, html: '<title>Result</title>', userAgent: 'Test',
          text: async () => '', pictures: async () => new Map() }
      },
    })
    const app = await Browser.start(1000, 720, 'desktop', engine, startPage)
    t.after(() => app.close())
    async function click(target: string) {
      const box = app.page.frame.targets.find(({ node }) => node.tag === target)
      assert.ok(box, 'missing target ' + target)
      const x = box.x + box.width / 2, y = box.y + box.height / 2 + barHeight - app.scroll
      assert.ok(x > 0 && x < app.width && y > barHeight && y < app.height)
      app.down(x, y)
      await app.up(x, y)
    }

    assert.equal(app.page.doc.querySelectorAll('a').length, 0)
    await click('input')
    await app.enter()
    app.edit('insert', 'javascript:alert(1)')
    await app.enter()
    assert.ok(app.status)
    app.edit('selectAll')
    app.edit('insert', 'Node.js 与浏览器 & DOM')
    assert.deepEqual(urls, [])
    await app.enter()
    assert.equal(urls.length, 1)
    const result = new URL(urls[0]!)
    assert.equal(result.origin, 'https://www.baidu.com')
    assert.deepEqual([...result.searchParams], [['wd', 'Node.js 与浏览器 & DOM']])

    await app.go('back')
    app.resize(360, 560)
    const sky = app.page.frame.boxes.find(b => b.node.attrs.src === 'aurora.svg')!
    assert.ok(sky.image && sky.width >= app.width && sky.height >= app.viewportHeight)
    await click('input')
    app.edit('insert', 'unit.invalid:8080/path')
    await click('button')
    assert.equal(urls[1], 'https://unit.invalid:8080/path')
    await app.go('home')
    assert.equal(app.address, startPage)
    assert.equal(urls.length, 2)
  })
}

test('overflow arrows stay separate from the active tab and the add button', async t => {
  const tabs = await Promise.all([home, lab, startPage].map(url => Browser.start(320, 500, 'desktop', undefined, url)))
  t.after(() => tabs.forEach(tab => tab.close()))
  const strip = tabStrip(tabs, tabs[1]!)
  assert.equal(strip.hit(60, 22)?.tab, tabs[1])
  assert.equal(strip.hit(186, 22)?.action, 'close')
  assert.equal(strip.hit(223, 22)?.action, 'new')
  assert.equal(strip.hit(265, 22)?.action, 'previous')
  assert.equal(strip.hit(297, 22)?.action, 'next')
  assert.equal(strip.hit(297, 45), undefined)
})
