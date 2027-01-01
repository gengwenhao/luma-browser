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

test('a renderer without deferred decoding receives lazy images in the initial batch', async t => {
  const loader = fixture('', 'https://images.invalid/', new AbortController().signal)
  const requested: string[] = []
  loader.pictures = async sources => { requested.push(...sources); return new Map() }
  loader.artwork = async () => assert.fail('No deferred image support')
  const engine = createEngine({
    async createRenderer() { return () => ({ drawings: [], targets: [], boxes: [], height: 10 }) },
  })
  const page = await engine.openPage('<img loading="lazy" src="one.png">', 320, { loader })
  t.after(page.close)
  assert.deepEqual(requested, ['one.png'])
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

test('web storage distinguishes profiles, origins and tabs and enforces its per-area quota', async t => {
  const engine = createEngine()
  const tab = {}
  async function read(script: string, session = tab, origin = 'https://test.invalid/', instance = engine) {
    const loader = fixture('', origin, new AbortController().signal)
    const page = await instance.openPage('<script>' + script + `
      document.title = [localStorage.getItem('key'), sessionStorage.item, Object.keys(localStorage)].join('|')
    </script>`, 400, { loader, session })
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    return page.doc.title
  }
  assert.equal(await read(`localStorage.setItem('key', 'shared'); sessionStorage.item = 'tab'`), 'shared|tab|key')
  assert.equal(await read('', {}), 'shared||key')
  assert.equal(await read('', tab, 'https://other.invalid/'), '||')
  assert.equal(await read('', {}, 'https://test.invalid/', createEngine()), '||')
  assert.equal(await read(`try { localStorage.setItem('key', 'x'.repeat(262144)) }
    catch (error) { if (error.name !== 'QuotaExceededError') throw error }`), 'shared|tab|key')
})

test('IndexedDB commits after Promise jobs, rolls back failed writes and isolates profiles and origins', { timeout: 5000 }, async t => {
  let finish: (value: string) => void
  const profile = () => createEngine({ onConsole(_level, text) { finish(text) } })
  const engine = profile()
  async function visit(script: string, origin = 'https://shop.invalid/', instance = engine) {
    const result = new Promise<string>(resolve => { finish = resolve })
    const loader = fixture('', origin, new AbortController().signal)
    const page = await instance.openPage('<script>' + script + '</script>', 400, { loader })
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    const value = await result
    assert.deepEqual(page.errors, [])
    return value
  }
  assert.equal(await visit(`
    const open = indexedDB.open('catalog', 1)
    open.onupgradeneeded = () => {
      const store = open.result.createObjectStore('products', {keyPath:'id',autoIncrement:true})
      store.createIndex('name','name',{unique:true})
    }
    open.onsuccess = () => {
      const tx = open.result.transaction('products','readwrite'), store = tx.objectStore('products')
      const bytes = new Uint8Array([7,8,9]), meta = {updated:new Date(123), bytes, alias:bytes.subarray(1)}
      meta.self = meta
      const item = {name:'apple', meta, file:new File(['abc'],'info.txt'), ['__proto__']:'own', ['\\0']:'value'}
      const request = store.add(item)
      bytes[1] = 0
      request.onsuccess = () => Promise.resolve().then(() => store.add({name:'pear'}))
      tx.oncomplete = () => console.log(request.result + ':' + tx.mode)
    }
  `), '1:readwrite')
  assert.equal(await visit(`
    const open = indexedDB.open('catalog')
    open.onsuccess = () => {
      const tx = open.result.transaction('products','readwrite'), store = tx.objectStore('products')
      const collisions = []
      store.put({id:1,name:'banana'})
      const duplicate = store.add({name:'pear'})
      tx.onerror = e => collisions.push(e.target === duplicate, e.target.error.name)
      tx.onabort = () => console.log(collisions.join())
    }
  `), 'true,ConstraintError')
  assert.equal(await visit(`
    const open = indexedDB.open('catalog')
    open.onsuccess = () => {
      const store = open.result.transaction('products').objectStore('products')
      const cursor = store.index('name').openCursor(IDBKeyRange.bound('apple','pear'))
      const seen = []
      cursor.onsuccess = () => {
        const current = cursor.result
        if (!current) return console.log(seen.join())
        const v = current.value
        seen.push(v.name)
        if (v.meta) seen.push(v.meta.self===v.meta, v.meta.updated.getTime(), v.meta.alias.buffer===v.meta.bytes.buffer,
          v.meta.alias[0], v.file.size, v.file.name, v.__proto__, v['\\0'])
        current.continue()
      }
    }
  `, 'https://shop.invalid/other'), 'apple,true,123,true,8,3,info.txt,own,value,pear')
  const list = 'indexedDB.databases().then(items => console.log(String(items.length)))'
  assert.equal(await visit(list, 'https://shop.invalid:444/'), '0')
  assert.equal(await visit(list, undefined, profile()), '0')
  assert.equal(await visit(list), '1')
})

test('an IndexedDB upgrade blocked by another page resumes on close and commits before a later timer can abort', { timeout: 5000 }, async t => {
  let notify: (value: string) => void
  const next = () => new Promise<string>(resolve => { notify = resolve })
  const engine = createEngine({ onConsole(_, message) { notify(message) } })
  function visit(script: string) {
    const loader = fixture('', 'https://shop.invalid/', new AbortController().signal)
    return engine.openPage('<script>' + script + '</script>', 400, { loader })
  }
  const opened = next()
  const first = await visit('const db = indexedDB.open("db", 1); db.onsuccess = () => console.log("opened")')
  t.after(first.close)
  assert.equal(await opened, 'opened')
  const blocked = next()
  const second = await visit(`
    const db = indexedDB.open('db', 2)
    db.onblocked = () => console.log('blocked')
    db.onupgradeneeded = () => db.result.createObjectStore('items')
    db.onsuccess = () => {
      const tx = db.result.transaction('items', 'readwrite')
      const result = new Promise(resolve => {
        tx.oncomplete = () => resolve('complete')
        tx.onabort = () => resolve('aborted')
      })
      tx.objectStore('items').put(1, 'a').onsuccess = () => setTimeout(async () => {
        let error = ''
        try { tx.abort() } catch (e) { error = e.name }
        console.log(error + '/' + await result)
      })
    }
  `)
  t.after(second.close)
  assert.equal(await blocked, 'blocked')
  const finished = next()
  first.close()
  assert.equal(await finished, 'InvalidStateError/complete')
  assert.deepEqual(second.errors, [])
})

test('module graphs support cycles, imports on demand, sharing, inline URLs and origin checks', { timeout: 5000 }, async t => {
  const address = 'https://app.example.test/app/page?entry=1'
  const requests: string[] = []
  const files = new Map([
    ['/app/main.js', `
      import { read } from './dep.js'
      export const label = 'ready'
      document.title = read()
      const name = '__lumaImport'
      document.querySelector('button').onclick = async () => {
        const part = 'route'
        const [left, right] = await Promise.all([import('./' + part + '.js'), import(/* lazy */ './route.js')])
        const blocked = await Promise.all(['node:fs','https://other.invalid/secret','./missing.js']
          .map(url => import(url).catch(error => error.name)))
        document.title = [left === right, left.value, runs, name, ...blocked].join('|')
      }
    `],
    ['/app/dep.js', `import { label } from './main.js'; export function read() { return label }`],
    ['/app/route.js', `import { read } from './dep.js'; import { suffix } from '../parts/suffix.js'
      globalThis.runs = (globalThis.runs || 0) + 1
      export const value = read() + suffix + new URL(import.meta.url).pathname`],
    ['/parts/suffix.js', "export const suffix = ' import(untouched) '"],
    ['/app/preloaded.js', 'document.title = "preload must not execute"'],
  ])
  const loader = fixture('', address, new AbortController().signal)
  loader.text = async src => {
    const path = new URL(src, address).pathname
    requests.push(path)
    return files.get(path) ?? ''
  }
  const page = await openPage(`<button>Load</button>
    <link rel="modulepreload" href="preloaded.js">
    <script nomodule>throw Error('legacy')</script>
    <script type="module" src="./main.js"></script>
    <script type="module" src="main.js"></script>
    <script type="module">document.title += ' ' + import.meta.url</script>`, 480, { loader })
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'ready ' + address)
  assert.deepEqual(requests, ['/app/main.js', '/app/dep.js', '/app/preloaded.js'])
  const done = new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title.startsWith('true|')) resolve() }
  })
  const box = page.frame.targets[0]!
  page.pointerDown(box.x + 2, box.y + 2)
  page.pointerUp(box.x + 2, box.y + 2)
  await done
  assert.equal(page.doc.title, 'true|ready import(untouched) /app/route.js|1|__lumaImport|TypeError|TypeError|TypeError')
  assert.deepEqual(requests.slice(3), ['/app/route.js', '/parts/suffix.js', '/app/missing.js'])
  assert.deepEqual(page.errors, [])
})

test('closing a page aborts module loads and prevents late evaluation', { timeout: 5000 }, async t => {
  const loader = fixture('', 'https://app.example.test/', new AbortController().signal)
  let notify!: (signal: AbortSignal) => void
  const started = new Promise<AbortSignal>(resolve => { notify = resolve })
  loader.text = (_src, _kind, stop) => new Promise(resolve => {
    notify(stop!)
    stop!.addEventListener('abort', () => resolve('document.title="stale"'))
  })
  const page = await openPage(`<script type="module">import('./delayed.js')</script>`, 480, { loader })
  t.after(page.close)
  const signal = await started
  page.close()
  assert.equal(signal.aborted, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(page.doc.title, '')
})

test('classic import and appended module scripts share a cached graph with the right URL base', { timeout: 5000 }, async t => {
  const loader = fixture('', 'https://app.example.test/site/page', new AbortController().signal)
  const requests: string[] = []
  loader.text = async src => {
    const path = new URL(src, loader.address).pathname
    requests.push(path)
    if (path === '/assets/init.js') return `
      const load = src => new Promise((resolve, reject) => {
        const script = document.createElement('script')
        script.type = 'module'
        script.onload = resolve
        script.onerror = reject
        if (src) script.src = src
        else script.textContent = 'import { value } from "../assets/part.js"; document.title += value'
        document.head.appendChild(script)
      })
      Promise.all([import('./part.js'), load('/assets/route.js')])
        .then(([part]) => { document.title = part.value + '-' + window.route; return load() })
        .then(() => { document.title += '-' + window.count })
        .catch(() => document.title = 'failed')
    `
    if (path === '/assets/route.js') return 'import { value } from "./part.js"; window.route = value'
    if (path === '/assets/part.js') return 'window.count = (window.count || 0) + 1; export const value = "ok"'
    return ''
  }
  const page = await openPage('<script src="/assets/init.js"></script>', 460, { loader })
  t.after(page.close)
  await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.errors.length || page.doc.title.endsWith('-1') || page.doc.title === 'failed') resolve() }
    page.onUpdate()
  })
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'ok-okok-1')
  assert.deepEqual(requests.sort(), ['/assets/init.js', '/assets/part.js', '/assets/route.js'])
})
