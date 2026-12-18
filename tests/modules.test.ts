import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  createEngine, defaultModules, openPage, rasterize, textOf, type Box, type NetworkDocument,
} from '@luma/engine'
import { Browser } from '../apps/desktop/src/browser.ts'

const button = `<button>ready</button><script>
  const button = document.querySelector('button')
  button.addEventListener('click', () => { button.textContent = 'clicked' })
</script>`

function fixture(html: string, address: string, signal: AbortSignal): NetworkDocument {
  return { html, address, signal, userAgent: 'Fixture', text: async () => '', pictures: async () => new Map() }
}

test('an in-memory loader serves redirects, CSS and JS to the default engine', async t => {
  const requests: string[] = []
  const controller = new AbortController()
  const engine = createEngine({
    async loadDocument(address, signal, mode) {
      assert.equal(signal, controller.signal)
      assert.equal(mode, 'basic')
      requests.push(address)
      if (address.endsWith('/start')) return fixture('<script>location.href = "/end"</script>', address, signal)
      const html = '<link rel="stylesheet" href="app.css"><button>ready</button><script src="app.js"></script>'
      return {
        ...fixture(html, address, signal),
        async text(src, kind) {
          requests.push(kind + ' ' + src)
          if (kind === 'style') return 'button { width: 117px }'
          return 'document.querySelector("button").textContent = navigator.userAgent'
        },
      }
    },
  })
  const page = await engine.openURL('https://test.invalid/start', 320, 200, controller.signal, 'basic')
  t.after(page.close)
  assert.deepEqual(requests, ['https://test.invalid/start', 'https://test.invalid/end', 'style app.css', 'script app.js'])
  assert.deepEqual(page.errors, [])
  assert.equal(page.frame.targets[0]?.width, 117)
  assert.equal(textOf(page.frame.targets[0]!.node), 'Fixture')
})

test('a different runtime updates a real DOM and layout without affecting another engine', async t => {
  const events: string[] = []
  const engine = createEngine({
    async createRuntime(doc) {
      return {
        stopped: false,
        evaluate(source) { events.push(source.trim()) },
        dispatch(id, type) {
          events.push(type)
          if (type === 'click') doc.setText(id, 'custom')
          return type === 'click'
        },
        dispose() { events.push('disposed') },
      }
    },
  })
  const custom = await engine.openPage(button, 320)
  t.after(custom.close)
  const normal = await openPage(button, 320)
  t.after(normal.close)
  for (const page of [custom, normal]) {
    const { x, y } = page.frame.targets[0]!
    page.pointerDown(x + 1, y + 1)
    const action = page.pointerUp(x + 1, y + 1)
    assert.equal(action?.tag, page === custom ? undefined : 'button')
    assert.equal(page.frameCount, 2)
    assert.deepEqual(page.errors, [])
  }
  assert.equal(textOf(custom.frame.targets[0]!.node), 'custom')
  assert.equal(textOf(normal.frame.targets[0]!.node), 'clicked')
  custom.close()
  custom.close()
  assert.match(events[0]!, /button.addEventListener/)
  assert.deepEqual(events.slice(1), ['DOMContentLoaded', 'load', 'click', 'disposed'])
})

test('a replacement layout drives Skia, hit testing, QuickJS and resize with the same boxes', async t => {
  const engine = createEngine({
    async createRenderer(doc) {
      const node = doc.body.children[0]!
      assert.ok(typeof node !== 'string' && node.tag === 'button')
      return width => {
        const box: Box = {
          node, x: width - 40, y: 8, width: 32, height: 20, radius: 0,
          background: textOf(node) === 'clicked' ? '#00ff00' : '#ff0000',
        }
        return { drawings: [box], targets: [box], boxes: [box], height: 40 }
      }
    },
  })
  const page = await engine.openPage(button, 100)
  t.after(page.close)
  const pixel = () => [...rasterize(page.frame, 100).getContext('2d').getImageData(66, 12, 1, 1).data]
  assert.deepEqual(pixel(), [255, 0, 0, 255])
  page.pointerDown(66, 12)
  page.pointerUp(66, 12)
  assert.deepEqual(pixel(), [0, 255, 0, 255])
  page.resize(200)
  assert.equal(page.hitTest(66, 12), undefined)
  assert.equal(page.hitTest(166, 12)?.tag, 'button')
})

test('page and document factories are local to the engine and do not start a runtime for static HTML', async t => {
  const engine = createEngine({
    createDocument(html) { return defaultModules.createDocument('<main>' + html + '</main>') },
    createPage(services, html, width, options) {
      return defaultModules.createPage(services, html, width / 2, options)
    },
    async createRuntime() { throw new Error('Unexpected runtime') },
  })
  const page = await engine.openPage('<button style="width:100%">Hi</button>', 300)
  t.after(page.close)
  assert.equal(page.frame.targets[0]!.node.parent?.tag, 'main')
  assert.equal(page.frame.targets[0]!.width, 150)
})

test('cancellation during runtime initialization disposes the runtime before the first script', async () => {
  const controller = new AbortController()
  const events: string[] = []
  const engine = createEngine({
    async loadDocument(url, signal) { return fixture(button, url, signal) },
    async createRuntime() {
      controller.abort()
      return {
        stopped: false,
        evaluate() { events.push('evaluate') },
        dispatch() { events.push('dispatch'); return false },
        dispose() { events.push('dispose') },
      }
    },
  })
  await assert.rejects(engine.openURL('https://test.invalid', 320, 200, controller.signal), { name: 'AbortError' })
  assert.deepEqual(events, ['dispose'])
})

test('one desktop controller uses the selected engine for home, network and redirect pages', async t => {
  const seen: string[] = []
  const engine = createEngine({
    createDocument(html) {
      const doc = defaultModules.createDocument(html)
      seen.push(doc.title)
      return doc
    },
    async loadDocument(url, signal) {
      return fixture('<title>Web</title><script>location.href = "http://test.invalid/"</script>', url, signal)
    },
  })
  const app = await Browser.start(600, 420, 'desktop', engine)
  t.after(() => app.close())
  const title = app.title
  await app.open('https://test.invalid/')
  assert.equal(app.title, '连接未加密')
  assert.deepEqual(seen, [title, 'Web', '连接未加密'])
})
