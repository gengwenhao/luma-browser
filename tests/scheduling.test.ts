import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createEngine, openPage, textOf, type Page, type TraceStep } from '@luma/engine'

function click(page: Page, id: string) {
  const box = page.frame.boxes.find(box => box.node.attrs.id === id)!
  page.pointerDown(box.x + 2, box.y + 2)
  return page.pointerUp(box.x + 2, box.y + 2)
}

test('growing WASM memory during a Promise job still lets the page close and other scripts run', async t => {
  const other = await openPage('<script>window.name = "other"</script>', 500)
  t.after(other.close)
  const page = await openPage(`<script>
    Promise.resolve().then(() => {
      const items = []
      for (let i = 0; i < 170000; i++) items.push({ i })
      document.title = String(items.length)
    })
  </script>`, 500)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, '170000')
  page.close()
  await other.evaluate('document.title = name')
  assert.equal(other.doc.title, 'other')
})

test('an external event checkpoints between listeners, a nested click waits for the caller', async t => {
  const trace: TraceStep[] = []
  const engine = createEngine({ trace: step => trace.push(step) })
  const page = await engine.openPage(`
    <div id="tile" role="button" style="width:150px;height:32px">go</div>
    <script>
      const tile = document.getElementById('tile')
      tile.addEventListener('click', () => {
        tile.textContent = 'A'
        Promise.resolve().then(() => tile.textContent += 'M')
      })
      tile.addEventListener('click', () => tile.textContent += 'B')
      tile.click()
    </script>`, 500)
  t.after(page.close)
  const tile = page.doc.getElementById('tile')!
  assert.equal(textOf(tile), 'ABM')
  assert.equal(page.hitTest(2, 2), tile)
  trace.length = 0
  click(page, 'tile')
  assert.equal(textOf(tile), 'AMB')
  assert.deepEqual(trace.map(s => s.phase), [
    'task', 'write', 'callback', 'write', 'microtasks', 'write', 'callback', 'layout', 'commit',
  ])
  assert.equal(trace.find(s => s.phase === 'microtasks')?.count, 1)
  assert.deepEqual(page.errors, [])
})

test('capture, once, cancellation, listener removal and exceptions are isolated', async t => {
  const page = await openPage(`
    <main><a id="link" href="/test" style="display:block;height:40px">Link</a></main>
    <script>
      const link = document.getElementById('link')
      const add = s => document.title += s
      document.addEventListener('click', () => add('C'), true)
      const removed = () => add('X')
      link.addEventListener('click', e => {
        add('A')
        queueMicrotask(() => { link.removeEventListener('click', removed); e.preventDefault(); add('M') })
        throw Error('listener failed')
      }, {once: true})
      link.addEventListener('click', removed)
      link.addEventListener('click', () => add('B'))
      document.addEventListener('click', () => add('D'))
    </script>`, 360)
  t.after(page.close)
  assert.equal(click(page, 'link'), undefined)
  assert.equal(page.doc.title, 'CAMBD')
  assert.match(page.takeErrors()[0]!, /listener failed/)
  assert.equal(click(page, 'link')?.tag, 'a')
  assert.equal(page.doc.title, 'CAMBDCBD')
  assert.deepEqual(page.errors, [])
})

test('script microtasks drain after an exception and recursive jobs stop at the page budget', async t => {
  const page = await openPage(`<p>ok</p><script>
    queueMicrotask(() => document.title = 'completed')
    throw Error('script error')
  </script><script>
    function again() { queueMicrotask(again) }
    again()
  </script>`, 360)
  t.after(page.close)
  assert.equal(page.doc.title, 'completed')
  assert.match(page.errors[0]!, /script error/)
  assert.match(page.errors[1]!, /Microtask limit/)
  assert.equal(page.frameCount, 1)
})

test('synchronous geometry flushes dirty layout but only the final frame is presented', async t => {
  const trace: TraceStep[] = []
  const engine = createEngine({ trace: step => trace.push(step) })
  const page = await engine.openPage(`
    <style>body{margin:0} #box{width:50%;height:60px;transform:translateX(12px);color:red}
    @media(max-width:600px){#box{width:120px}}</style>
    <div id="box">measure</div>
    <script>
      const box = document.getElementById('box')
      const css = getComputedStyle(box)
      box.onclick = () => {
        const old = box.getBoundingClientRect()
        box.style.height = '22px'
        document.title = [old.left,old.width,old.height,box.offsetHeight,css.height,css.color].join(',')
        queueMicrotask(() => box.style.height = '40px')
      }
      window.addEventListener('resize', () => { document.title = [innerWidth,innerHeight,box.clientWidth].join(',') })
    </script>`, 800, { height: 400 })
  t.after(page.close)
  trace.length = 0
  click(page, 'box')
  assert.equal(page.doc.title, '12,400,60,22,22px,red')
  assert.equal(page.frame.boxes.find(b => b.node.attrs.id === 'box')?.height, 40)
  assert.equal(trace.filter(s => s.phase === 'layout').length, 2)
  assert.equal(trace.filter(s => s.phase === 'commit').length, 1)
  assert.equal(page.frameCount, 2)
  page.resize(520, 320)
  assert.equal(page.doc.title, '520,320,120')
  page.resize(800, 400)
  assert.equal(page.doc.title, '800,400,400')
  assert.equal(page.frameCount, 4)
  assert.deepEqual(page.errors, [])
})

test('frame callbacks share a timestamp, can cancel siblings, and defer nested requests', { timeout: 3000 }, async t => {
  const page = await openPage(`<button>go</button><script>
    let skip, time
    requestAnimationFrame(t => {
      time = t
      document.title += 'A'
      cancelAnimationFrame(skip)
      queueMicrotask(() => document.title += 'M')
      requestAnimationFrame(t => document.title += (t >= time ? 'C' : 'X'))
    })
    skip = requestAnimationFrame(() => document.title += 'X')
    requestAnimationFrame(t => document.title += (t === time ? 'B' : 'X'))
  </script>`, 300)
  t.after(page.close)
  const updates: string[] = []
  await new Promise<void>(resolve => {
    page.onUpdate = () => { updates.push(page.doc.title); if (updates.length === 2) resolve() }
  })
  assert.deepEqual(updates, ['AMB', 'AMBC'])
  assert.deepEqual(page.errors, [])
})

test('self-contained modules are deferred and isolated from classic scripts', async t => {
  const page = await openPage(`<script type="module">const marker = 'M'; document.title += marker; export {marker}</script>
    <script>const marker = 'A'; document.title = marker; document.addEventListener('DOMContentLoaded', () => document.title += 'D')</script>`, 400)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'AMD')
})

test('ResizeObserver reports the content box after layout and stops after disconnect', async t => {
  const page = await openPage(`
    <div id="area" style="box-sizing:border-box;width:50%;padding:4px;border:1px solid red;height:60px">text</div>
    <script>
      const area = document.getElementById('area')
      const observer = new ResizeObserver(([entry]) => {
        document.title += [entry.contentRect.width, area.clientWidth, area.offsetWidth].join('/') + ','
        if (area.offsetWidth < 240) observer.disconnect()
      })
      observer.observe(area)
    </script>`, 600, { height: 420 })
  t.after(page.close)
  assert.equal(page.doc.title, '290/298/300,')
  page.resize(600, 400)
  page.resize(400, 400)
  page.resize(800, 400)
  assert.equal(page.doc.title, '290/298/300,190/198/200,')
  assert.deepEqual(page.errors, [])
})

test('URL parsing and search parameters use Node semantics without exporting host objects', async t => {
  const page = await openPage(`<script>
    const url = new URL('../item?q=a&q=b', 'https://example.com/list/index')
    const params = url.searchParams
    params.set('q', '海 风')
    params.append('x', 'a+b')
    url.hash = 'details'
    const first = url.href
    url.search = '?q=updated'
    document.title = [first, params.get('q'), new URLSearchParams('x=a+b').get('x'), typeof process].join('|')
  </script>`, 500)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'https://example.com/item?q=%E6%B5%B7+%E9%A3%8E&x=a%2Bb#details|updated|a b|undefined')
})

test('console messages stay separate from trace data and are bounded', async t => {
  const trace: TraceStep[] = []
  const logs: string[][] = []
  const engine = createEngine({ trace: step => trace.push(step), onConsole: (level, text) => logs.push([level, text]) })
  const page = await engine.openPage(`<script>
    console.log('example', 42, { toString(){ throw Error('unexpected') } })
    console.assert(true, 'skip')
    console.warn('never\\nprint')
    console.info('x'.repeat(2048))
  </script>`, 320)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.deepEqual(logs, [['log', 'example 42 [object]'], ['warn', 'never print'], ['info', 'x'.repeat(1024)]])
  assert.equal(trace.filter(step => step.phase === 'console').length, 3)
  assert.doesNotMatch(JSON.stringify(trace), /example|never/)
})

test('interval callbacks run as separate tasks and can cancel themselves', { timeout: 3000 }, async t => {
  const page = await openPage(`<script>
    let count = 0
    const id = setInterval(letter => {
      document.title += letter
      queueMicrotask(() => document.title += 'M')
      if (++count === 2) {
        clearInterval(id)
        setTimeout(() => document.title += 'T', 12)
      }
    }, 2, 'A')
  </script>`, 320)
  t.after(page.close)
  const updates: string[] = []
  await new Promise<void>(resolve => {
    page.onUpdate = () => { updates.push(page.doc.title); if (page.doc.title.endsWith('T')) resolve() }
  })
  assert.deepEqual(updates, ['AM', 'AMAM', 'AMAMT'])
  assert.deepEqual(page.errors, [])
})

test('closing a page retires animation callbacks and outstanding timers', async () => {
  const page = await openPage(`<script>
    setTimeout(() => document.title = 'timer', 1)
    setInterval(() => document.title = 'interval', 1)
    requestAnimationFrame(() => document.title = 'frame')
  </script>`, 300)
  page.close()
  await new Promise(resolve => setTimeout(resolve, 32))
  assert.equal(page.doc.title, '')
  assert.deepEqual(page.errors, [])
})
