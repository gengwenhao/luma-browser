import assert from 'node:assert/strict'
import { test } from 'node:test'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'
import { home } from '../apps/desktop/src/library.ts'

test('scroll, hit-test, follow a link, go back, forward and reload', async t => {
  const app = await Browser.start(420, 310)
  t.after(() => app.close())
  const press = async (x: number, y: number) => {
    app.down(x, y)
    await app.up(x, y)
  }
  const target = async (index: number) => {
    app.scrollBy(Infinity)
    const box = app.page.frame.targets[index]!
    const y = box.y - app.scroll + barHeight + 4
    assert.ok(y > barHeight && y < app.height)
    await press(box.x + 8, y)
  }
  assert.equal(app.can('back'), false)
  await target(0)
  assert.equal(app.page.frameCount, 2)
  await target(1)
  assert.equal(app.address, 'luma://notes/lake')
  assert.equal(app.scroll, 0)
  await press(22, 20)
  assert.equal(app.address, home)
  await press(60, 20)
  assert.equal(app.address, 'luma://notes/lake')
  app.resize(1000, 760)
  const resized = app.page.frameCount
  assert.equal(resized, 2)
  await target(0)
  assert.equal(app.page.frameCount, resized + 1)
  await press(97, 20)
  assert.equal(app.page.frameCount, 1)
  assert.equal(app.draw(2000, 1520).data().length, 2000 * 1520 * 4)
  await app.go('home')
  assert.equal(app.address, home)
  assert.equal(app.can('forward'), false)
})

test('a pending navigation cannot reopen a closed page', async () => {
  const app = await Browser.start(800, 650)
  const old = app.page
  const reload = app.go('reload')
  app.close()
  await reload
  assert.equal(app.page, old)
})
