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
  assert.equal(page.doc.title, '12,400,60,22,22px,rgb(255, 0, 0)')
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

test('animation promises and playback events use the document frame clock and honor cancellation', { timeout: 3000 }, async t => {
  const page = await openPage(`<div id="target"></div><script>
    const log = [], a = target.animate({ opacity: [0, 1] }, { duration: 10000, fill: 'both' })
    const ready = a.ready, done = a.finished
    ready.then(() => {
      log.push(a.pending, a.playState)
      requestAnimationFrame(t => {
        log.push(t === document.timeline.currentTime)
        a.currentTime = 6000
        a.effect.updateTiming({ duration: 5000 })
      })
    })
    done.then(() => log.push(a.playState, getComputedStyle(target).opacity))
    a.onfinish = e => {
      log.push(e instanceof AnimationPlaybackEvent)
      a.play()
      a.finished.catch(err => log.push(err.name))
      a.cancel()
    }
    a.oncancel = () => { document.title = [...log, a.playState].join('/') }
  </script>`, 320)
  t.after(page.close)
  if (!page.doc.title) await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title) resolve() }
  })
  assert.equal(page.doc.title, 'false/running/true/finished/1/true/AbortError/idle')
  assert.deepEqual(page.errors, [])
})

test('a retained animation is removed only after later fills cover all properties', { timeout: 3000 }, async t => {
  const page = await openPage(`<div id="box"></div><script>
    const options = { duration: 1, fill: 'both' }, calls = []
    const first = box.animate({ width:['10px','30px'], opacity:[0,.5] }, options)
    const second = box.animate({ opacity:[0,.8] }, options)
    cancelAnimationFrame(0)
    second.persist()
    first.onremove = event => {
      calls.push(first.replaceState, event.currentTime, second.replaceState, box.getAnimations().length)
      first.persist()
      calls.push(first.replaceState, box.getAnimations().length, box.offsetWidth)
      document.title = calls.join('/')
    }
    second.finished.then(() => {
      calls.push(first.replaceState, box.offsetWidth)
      box.animate({ width:['30px','70px'] }, options)
    })
  </script>`, 320)
  t.after(page.close)
  if (!page.doc.title) await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title) resolve() }
  })
  assert.equal(page.doc.title, 'active/30/removed/1/persisted/2/persisted/3/70')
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

test('ResizeObserver gathers one layout before callbacks and honors the requested box', async t => {
  const page = await openPage(`<main><section style="box-sizing:content-box;padding:4px 8px;width:40px;height:20px"></section></main>
    <script>
      const child = document.querySelector('section'), parent = child.parentElement
      const log = []
      new ResizeObserver(() => { child.style.width = '60px' }).observe(parent)
      new ResizeObserver(([e]) => {
        if (!(e instanceof ResizeObserverEntry && e.contentBoxSize[0] instanceof ResizeObserverSize)) throw Error('bad entry')
        log.push('content=' + [e.contentRect.left,e.contentRect.top,e.contentBoxSize[0].inlineSize])
      }).observe(child)
      new ResizeObserver(([e]) => log.push('border=' + e.borderBoxSize[0].inlineSize)).observe(child, {box:'border-box'})
    </script>`, 320)
  t.after(page.close)
  await page.evaluate("child.style.paddingLeft = '10px'; void 0")
  await page.evaluate("log.join('|')")
  assert.equal(page.messages.at(-1)?.message, 'content=8,4,40|border=56|content=8,4,60|border=76|border=78')
  assert.deepEqual(page.errors, [])
})

test('a same-depth resize loop reports a cancelable error and delivers the last change next frame', async t => {
  const page = await openPage(`<main style="width:30px"></main>
    <script>
      const main = document.querySelector('main')
      onerror = message => { if (message.startsWith('ResizeObserver loop')) { document.title += 'loop,'; return true } }
      new ResizeObserver(([entry]) => {
        document.title += entry.contentRect.width + ','
        if (entry.contentRect.width === 30) main.style.width = '40px'
      }).observe(main)
    </script>`, 320)
  t.after(page.close)
  assert.equal(page.doc.title, '30,loop,')
  await new Promise<void>(resolve => { page.onUpdate = resolve })
  assert.equal(page.doc.title, '30,loop,40,')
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

test('string timers coerce once and run classic scripts in the page global scope', { timeout: 3000 }, async t => {
  const page = await openPage(`<script>
    const log = []
    function schedule() {
      const hidden = 'local'
      const command = {
        toString() {
          log.push('convert')
          return "var fromTimer = [typeof hidden, typeof process, typeof require, document.currentScript === null].join('/'); log.push('run')"
        }
      }
      setTimeout(command, 1)
      command.toString = () => 'throw 1'
      clearTimeout(setTimeout("log.push('removed')", 1))
      log.push('return')
    }
    schedule()
    const handle = setInterval("clearInterval(handle); document.title = log.join('/') + '/' + fromTimer", 10)
  </script>`, 320)
  t.after(page.close)
  if (!page.doc.title) await new Promise<void>(resolve => {
    page.onUpdate = () => { if (page.doc.title) resolve() }
  })
  assert.equal(page.doc.title, 'convert/return/run/undefined/undefined/undefined/true')
  assert.deepEqual(page.errors, [])
})

test('cleared timers release capacity and a long-lived document can still schedule work', { timeout: 3000 }, async t => {
  const page = await openPage(`<script>
    for (let i = 0; i < 550; i++) clearTimeout(setTimeout(() => document.title = 'stale', 60000))
    const ids = Array.from({ length: 80 }, () => setTimeout(() => {}, 60000))
    setTimeout(() => {
      ids.forEach(clearTimeout)
      document.title = 'ready'
    }, 0)
  </script>`, 320)
  t.after(page.close)
  await new Promise<void>(resolve => { page.onUpdate = resolve })
  assert.equal(page.doc.title, 'ready')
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

test('performance observers deliver buffered entries in time order after microtasks', { timeout: 4000 }, async t => {
  let resolve!: (value: string) => void
  const received = new Promise<string>(done => { resolve = done })
  const engine = createEngine({ onConsole(_level, value) { resolve(value) } })
  const page = await engine.openPage(`<p>Ready</p><script>
    const order = [], info = { tags: ['start'] }
    const mark = performance.mark('clicked', { startTime: 2, detail: info })
    info.tags[0] = 'changed'
    const observer = new PerformanceObserver((list, obs, options) => {
      order.push(...list.getEntries().map(e => e.name))
      obs.disconnect()
      performance.mark('later')
      console.log([order, options.droppedEntriesCount, obs.takeRecords().length, mark.detail.tags[0]].join('|'))
    })
    observer.observe({type:'mark', buffered:true})
    observer.observe({type:'measure'})
    performance.measure('elapsed', { end: 'clicked', duration: 2 })
    performance.clearMarks()
    Promise.resolve().then(() => order.push('microtask'))
  </script>`, 320)
  t.after(page.close)
  assert.equal(await received, 'microtask,elapsed,clicked|0|0|start')
  await page.evaluate(`
    const [navigation] = performance.getEntriesByType('navigation')
    const paints = performance.getEntriesByType('paint')
    ;[navigation instanceof PerformanceNavigationTiming, navigation.loadEventEnd >= navigation.responseEnd,
      paints.map(e => e.name), paints[1].startTime >= paints[0].startTime].join('|')
  `)
  assert.equal(page.messages.at(-1)?.message, 'true|true|first-paint,first-contentful-paint|true')
  assert.deepEqual(page.errors, [])
})

test('inline fragments have empty client and observer boxes, but keep their clickable lines', async t => {
  const page = await openPage(`<style>
    body{margin:0} a{display:inline;padding:2px;border:3px solid;line-height:32px}
    section{width:80px;height:24px;writing-mode:vertical-rl}
  </style><a id=link href="/text">alpha beta gamma delta</a><section id=item></section>
  <script>
    const observer = new ResizeObserver(entries => {
      for (const {target, contentRect, borderBoxSize: [size]} of entries)
        document.title += [target.id, contentRect.width, size.inlineSize, size.blockSize].join('/') + ','
    })
    observer.observe(link)
    observer.observe(item)
  </script>`, 110, {height: 180})
  t.after(page.close)
  assert.equal(page.doc.title, 'link/0/0/0,item/80/24/80,')
  await page.evaluate(`[link.clientTop,link.clientWidth,link.scrollWidth,link.offsetWidth>0,link.getClientRects().length>1].join()`)
  assert.equal(page.messages.at(-1)?.message, '0,0,0,true,true')
  const last = page.frame.targets.at(-1)!
  assert.equal(page.hitTest(last.x + 1, last.y + 1)?.attrs.id, 'link')
  page.resize(480, 180)
  assert.equal(page.doc.title, 'link/0/0/0,item/80/24/80,')
  await page.evaluate("item.style.writingMode='horizontal-tb'; link.style.display='inline-block'; link.style.width='210.5px'")
  assert.equal(page.doc.title, 'link/0/0/0,item/80/24/80,link/200.5/210.5/42,item/80/80/24,')
})

test('abort steps remove exactly their listener and mark dependent signals before dispatch', async t => {
  const page = await openPage(`<button id="run">run</button><script>
    const old = new AbortController(), current = new AbortController()
    const pair = AbortSignal.any([current.signal, old.signal])
    const last = AbortSignal.any([pair, old.signal])
    const events = []
    const handler = () => events.push('click')
    run.addEventListener('click', handler, {signal: old.signal})
    run.removeEventListener('click', handler)
    run.addEventListener('click', handler, {signal: current.signal})
    old.signal.onabort = () => {
      events.push(last.aborted, last.reason)
      current.abort('later')
    }
    pair.onabort = () => events.push('pair')
    last.onabort = () => events.push('last')
    current.signal.addEventListener('abort', () => run.click())
    old.abort('first')
    run.click()
    const next = new AbortController()
    run.addEventListener('click', handler, {once:true, signal:next.signal})
    run.click()
    run.addEventListener('click', handler)
    next.abort()
    document.title = events.join('/')
    run.onclick = () => document.title = events.join('/')
  </script>`, 300)
  t.after(page.close)
  assert.equal(page.doc.title, 'true/first/pair/last/click')
  click(page, 'run')
  assert.equal(page.doc.title, 'true/first/pair/last/click/click')
  assert.deepEqual(page.errors, [])
})
