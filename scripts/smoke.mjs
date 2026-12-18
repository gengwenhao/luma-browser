import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { textOf } from '@luma/engine'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'
import { home } from '../apps/desktop/src/library.ts'
import '../apps/desktop/src/render.ts'

// Exercise the export command itself. A successful exit alone can hide identical or empty frames.
const [cover, expanded] = ['coast', 'expanded'].map(name => {
  const png = readFileSync('out/' + name + '.png')
  assert.equal(png.subarray(0, 8).toString('hex'), '89504e470d0a1a0a')
  assert.equal(png.readUInt32BE(16), 1000)
  return png
})
assert.ok(expanded.readUInt32BE(20) > cover.readUInt32BE(20))
console.log('PASS exported article grows after expansion')

const browser = await Browser.start(1000, 850)
function pagePixels() {
  // The Forward button becomes enabled on return. Only the page should match.
  const ctx = browser.draw().getContext('2d')
  return Buffer.from(ctx.getImageData(0, barHeight, browser.width, browser.height - barHeight).data)
}
async function click(tag) {
  const box = browser.page.frame.targets.find(target => target.node.tag === tag)
  assert.ok(box, 'missing ' + tag)
  browser.scrollBy(box.y - browser.scroll - 100)
  const x = box.x + box.width / 2
  const y = barHeight + box.y + box.height / 2 - browser.scroll
  browser.down(x, y)
  await browser.up(x, y)
  assert.equal(browser.status, '')
  assert.deepEqual(browser.page.errors, [])
}
try {
  const before = pagePixels()
  await click('button')
  assert.equal(textOf(browser.page.doc.getElementById('more')), '收起')
  assert.ok(!pagePixels().equals(before))
  browser.resize(560, 540)
  await click('a')
  assert.equal(browser.title, '山湖的早晨')
  assert.equal(browser.scroll, 0)
  await browser.go('back')
  browser.resize(1000, 850)
  assert.equal(browser.address, home)
  assert.ok(browser.can('forward'))
  assert.ok(pagePixels().equals(before), 'first frame changed after returning')
  console.log('PASS click, narrow viewport, next article and exact first frame on return')
} finally {
  browser.close()
}
