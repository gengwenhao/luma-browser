import assert from 'node:assert/strict'
import { once } from 'node:events'
import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createEngine, createJsdomDocument, rasterize, textOf, type Page } from '@luma/engine'
import { buildSync } from 'esbuild'
import { Browser } from '../apps/desktop/src/browser.ts'
import { barHeight } from '../apps/desktop/src/toolbar.ts'

// Use the actual production runtimes. The browser never sees a framework-specific adapter.
const react = buildSync({
  stdin: { resolveDir: import.meta.dirname, loader: 'jsx', contents: `
    import React, { useState, useEffect, useLayoutEffect } from 'react'
    import { createPortal } from 'react-dom'
    import { createRoot, hydrateRoot } from 'react-dom/client'
    function Counter() {
      const [count, update] = useState(0)
      return <button id="counter" onClick={() => update(count + 1)}>{count}</button>
    }
    const island = hydrateRoot(document.getElementById('island'), <Counter/>)
    function App() {
      const [items, update] = useState(['red','blue'])
      const [done, setDone] = useState(false)
      const [region, setRegion] = useState('cn')
      const [query, edit] = useState('')
      const [result, show] = useState('')
      const [width, setWidth] = useState(0)
      useLayoutEffect(() => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width))
        observer.observe(document.getElementById('overlay'))
        return () => observer.disconnect()
      }, [])
      useEffect(() => { document.title = 'ready'; return () => { document.title = 'closed' } }, [])
      async function submit(e) {
        e.preventDefault()
        const response = await fetch('/api?q=' + encodeURIComponent(query))
        show((await response.json()).value)
      }
      return <main>
        <button id="swap" onClick={() => update([...items].reverse())}>Swap</button>
        <ul>{items.map(item => <li key={item}>{item}</li>)}</ul>
        <input id="toggle" type="checkbox" checked={done} onChange={e => setDone(e.target.checked)}/>
        <span id="state">{done ? 'done' : 'open'}</span>
        <select id="region" value={region} onChange={e => setRegion(e.target.value)}>
          <option value="cn">China</option><option id="option-sg" value="sg">Singapore</option>
        </select><span id="place">{region}</span>
        <form onSubmit={submit}><input id="query" value={query} onChange={e => edit(e.target.value)}/></form>
        <p id="echo">{query}</p>{result && <strong id="result">{result}</strong>}
        {result && createPortal(<button id="dismiss" data-panel-width={width}
          onClick={() => show('')}>Close</button>, document.getElementById('overlay'))}
      </main>
    }
    const root = createRoot(document.getElementById('app'))
    window.cleanup = () => { root.unmount(); island.unmount() }
    root.render(<App/>)
  ` },
  platform: 'browser', bundle: true, format: 'esm', minify: true, write: false,
  define: { 'process.env.NODE_ENV': '"production"' },
}).outputFiles[0]!.text

const vue = `
  import { createApp, createSSRApp } from './lib/vue.js'
  const island = createSSRApp({
    data: () => ({ count: 0 }),
    template: '<button id="counter" @click="count++">{{count}}</button>'
  })
  island.mount('#island')
  const app = createApp({
    data: () => ({ done: false, region: 'cn', items: ['red','blue'], query: '', result: '', width: 0 }),
    mounted() {
      this.observer = new ResizeObserver(([entry]) => { this.width = entry.contentRect.width })
      this.observer.observe(document.getElementById('overlay'))
      document.title = 'ready'
    },
    unmounted() { this.observer.disconnect(); document.title = 'closed' },
    methods: { async submit() {
      const response = await fetch('/api?q=' + encodeURIComponent(this.query))
      this.result = (await response.json()).value
    } },
    template: '<main><button id="swap" @click="items.reverse()">Swap</button>' +
      '<ul><li v-for="item in items" :key="item">{{item}}</li></ul>' +
      '<input id="toggle" type="checkbox" v-model="done"><span id="state">{{done ? "done" : "open"}}</span>' +
      '<select id="region" v-model="region"><option value="cn">China</option>' +
      '<option id="option-sg" value="sg">Singapore</option></select><span id="place">{{region}}</span>' +
      '<form @submit.prevent="submit"><input id="query" v-model="query"></form>' +
      '<p id="echo">{{query}}</p><strong v-if="result" id="result">{{result}}</strong>' +
      '<teleport to="#overlay"><button v-if="result" id="dismiss" :data-panel-width="width" ' +
      '@click="result=null">Close</button></teleport></main>'
  })
  window.cleanup = () => { app.unmount(); island.unmount() }
  app.mount('#app')
`
const vueRuntime = readFileSync(createRequire(import.meta.url).resolve('vue/dist/vue.esm-browser.prod.js'))

async function until(page: Page, ready: () => boolean) {
  const deadline = Date.now() + 4000
  while (!ready() && !page.errors.length && Date.now() < deadline) await delay(10)
  assert.deepEqual(page.errors, [])
  assert.ok(ready(), 'missing application update, title=' + page.doc.title)
  await page.whenPainted()
}

for (const framework of ['React', 'Vue']) for (const backend of ['parse5', 'jsdom']) {
  test(framework + ' on ' + backend + ' hydrates, mounts, reorders keyed nodes, edits, submits through a redirect and unmounts', async t => {
    const requests: string[] = []
    const server = createServer((req, res) => {
      const path = req.url!
      requests.push(path)
      if (path === '/') return res.writeHead(200, { 'Content-Type': 'text/html' })
        .end(`<style>#overlay{position:fixed;right:0;top:0;width:50%} #dismiss{width:100%}</style>
          <div id="island"><button id="counter">0</button></div><div id="app"></div><div id="overlay"></div>
          <script>window.originalButton = document.getElementById('counter')</script>
          <script type="module" src="/assets/main.js"></script>`)
      if (path === '/assets/main.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' })
        .end(framework === 'React' ? react : vue)
      if (path === '/assets/lib/vue.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(vueRuntime)
      if (path.startsWith('/api?')) return res.writeHead(302, { Location: '/answer' }).end()
      if (path === '/answer') return res.writeHead(200, { 'Content-Type': 'application/json' }).end('{"value":"received"}')
      res.writeHead(404).end()
    })
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    t.after(() => { server.close(); server.closeAllConnections() })
    const address = server.address()
    assert.ok(address && typeof address === 'object')
    const engine = createEngine(backend === 'jsdom' ? { createDocument: createJsdomDocument } : {})
    const tab = await Browser.start(640, 480, 'desktop', engine)
    t.after(() => tab.close())
    await tab.open('http://127.0.0.1:' + address.port + '/')
    const page = tab.page
    const { doc } = page
    const click = async (id: string) => {
      const target = page.frame.targets.find(box => box.node.attrs.id === id)
      assert.ok(target, id)
      const x = target.x + target.width / 2, y = barHeight + target.y + target.height / 2
      tab.down(x, y)
      await tab.up(x, y)
    }
    await until(page, () => doc.title === 'ready')
    await click('counter')
    await until(page, () => textOf(doc.getElementById('counter')!) === '1')
    await page.evaluate("originalButton === document.getElementById('counter')")
    assert.equal(page.messages.at(-1)?.message, 'true', 'hydration must not replace the server node')
    const before = rasterize(page.frame, 640).toBuffer('image/png')
    const initial = doc.querySelectorAll('li')
    assert.deepEqual(initial.map(textOf), ['red', 'blue'])
    await click('swap')
    await until(page, () => doc.querySelector('li') === initial[1])
    assert.equal(doc.querySelectorAll('li')[1], initial[0])
    assert.ok(!rasterize(page.frame, 640).toBuffer('image/png').equals(before))
    await click('toggle')
    await until(page, () => textOf(doc.getElementById('state')!) === 'done')
    assert.equal(doc.querySelector('input:checked'), doc.getElementById('toggle'))
    await click('toggle')
    await until(page, () => textOf(doc.getElementById('state')!) === 'open')
    assert.equal(doc.querySelector('input:checked'), null)
    assert.equal(textOf(doc.getElementById('place')!), 'cn')
    await click('region')
    await click('option-sg')
    await until(page, () => textOf(doc.getElementById('place')!) === 'sg')
    await click('query')
    tab.edit('insert', '中文 & JS')
    await until(page, () => textOf(doc.getElementById('echo')!) === '中文 & JS')
    await tab.enter()
    await until(page, () => !!doc.getElementById('result'))
    assert.equal(tab.page, page)
    assert.deepEqual(requests.slice(-2), ['/api?q=' + encodeURIComponent('中文 & JS'), '/answer'])
    assert.ok(page.frame.drawings.some(d => 'text' in d && d.text === 'received'))
    await until(page, () => doc.querySelector('#overlay > #dismiss')?.attrs['data-panel-width'] === '320')
    const dismiss = doc.getElementById('dismiss')!
    tab.resize(400, 480)
    await until(page, () => dismiss.attrs['data-panel-width'] === '200')
    assert.equal(doc.getElementById('dismiss'), dismiss)
    await page.evaluate('document.querySelector("#dismiss").dataset.panelWidth')
    assert.equal(page.messages.at(-1)?.message, '200')
    await click('dismiss')
    await until(page, () => !doc.getElementById('result') && !doc.getElementById('dismiss'))
    await page.evaluate('cleanup()')
    await until(page, () => doc.title === 'closed')
    assert.equal(doc.getElementById('app')!.children.length, 0)
    assert.equal(page.frame.targets.length, 0)
  })
}
