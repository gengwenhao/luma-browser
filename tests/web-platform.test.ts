import assert from 'node:assert/strict'
import { test } from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { createEngine, createJsdomDocument, openPage, type Page } from '@luma/engine'

async function result(page: Page, command: string) {
  await page.evaluate(command)
  const last = page.messages.at(-1)!
  assert.equal(last.level, 'result', last.message)
  return last.message
}

for (const backend of ['parse5', 'jsdom']) {
  const engine = createEngine(backend === 'jsdom' ? { createDocument: createJsdomDocument } : {})

  test(backend + ' keeps template nodes inert, preserves identity on moves and batches mutation records', async t => {
    const page = await engine.openPage(`<main></main><template><p>one<!--note--><b>two</b></p></template>
      <script>
        const main = document.querySelector('main'), template = document.querySelector('template')
        const copy = template.content.cloneNode(true), item = copy.firstChild, text = item.firstChild
        const same = item.isEqualNode(template.content.firstChild)
        const observer = new MutationObserver(records => {
          document.title += records.map(r => r.type + ':' + r.oldValue).join(',')
        })
        observer.observe(main, {childList:true, subtree:true, characterData:true, characterDataOldValue:true})
        observer.observe(item, {characterData:true, subtree:true})
        main.appendChild(copy)
        text.data = 'first'
        const walker = document.createTreeWalker(main, NodeFilter.SHOW_TEXT)
        const first = walker.nextNode() === text, second = walker.nextNode().data
        const range = document.createRange()
        range.selectNodeContents(item)
        getSelection().addRange(range)
      </script>`, 600)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(page.doc.title, 'childList:null,characterData:one')
    assert.equal(await result(page, `[same, first, second, copy.childNodes.length, item.isConnected,
      template.content.firstChild.isConnected, document.querySelectorAll('p').length, getSelection().toString()].join('|')`),
    'true|true|two|0|true|false|1|firsttwo')
    assert.equal(await result(page, `observer.disconnect(); item.remove(); [item.isConnected, main.childNodes.length,
      item.firstChild === text, text.nextSibling.nodeType, template.content.firstChild.textContent].join('|')`),
    'false|0|true|8|onetwo')
  })

  test(backend + ' walks hydration markers in both directions and keeps the cursor live after removal', async t => {
    const page = await engine.openPage(`<main><!--a--><p><!--b--></p><!--c--></main>
      <script>
        const root = document.querySelector('main')
        const a = root.firstChild, b = root.querySelector('p').firstChild
        const positions = [a.compareDocumentPosition(a), a.compareDocumentPosition(b),
          b.compareDocumentPosition(a), root.compareDocumentPosition(b), b.compareDocumentPosition(root)]
        const iter = document.createNodeIterator(root, NodeFilter.SHOW_COMMENT | NodeFilter.SHOW_ELEMENT, {
          acceptNode(node) { return node.nodeType === 8 ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT }
        })
        const order = [iter.nextNode().data, iter.nextNode().data, iter.previousNode().data]
        root.querySelector('p').remove()
        order.push(iter.referenceNode.data, iter.pointerBeforeReferenceNode, iter.nextNode().data)
        root.lastChild.remove()
        order.push(iter.previousNode().data, iter.previousNode() === null)
        root.innerHTML = '<!--new-->'
        order.push(iter.nextNode().data, iter.nextNode() === null)
        const all = document.createNodeIterator(root)
        order.push(all.nextNode() === root, all.previousNode() === root)
      </script>`, 500)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(await result(page, "positions.join('|')"), '0|4|2|20|10')
    assert.equal(await result(page, "a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_DISCONNECTED"), '1')
    assert.equal(await result(page, "order.join('|')"), 'a|b|b|c|true|c|a|true|new|true|true|true')
  })

  test(backend + ' keeps a live children collection through moves, removals and replacement', async t => {
    const page = await engine.openPage(`<main>hello<a id="first"></a></main><aside></aside>
      <script>
        const root = document.querySelector('main'), list = root.children
        const aside = document.querySelector('aside'), other = aside.children
        const names = [list instanceof HTMLCollection, list === root.children, list.item(0) === list.namedItem('first')]
        aside.append(list[0])
        names.push(list.length, other.length, other.first.id, list.item(0) === null)
        root.innerHTML = '<b></b><!--comment--><span></span>'
        names.push([...list].length, root.lastElementChild.matches('span'), root.firstElementChild.matches('B'))
        root.replaceChildren()
        names.push(list.length, Object.getOwnPropertyDescriptor(Element.prototype, 'children').get.call(root) === list)
      </script>`, 460)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(await result(page, 'names.join("|")'), 'true|true|true|0|1|first|true|2|true|true|0|true')
  })

  test(backend + ' keeps name, class and tag lookups live while selector and mutation results stay fixed', async t => {
    const page = await engine.openPage(`<main><input id="one" name="team" class="a b"></main>
      <div id="team"></div><svg><g name="team"></g></svg>
      <script>
        const root = document.querySelector('main'), nodes = root.childNodes
        const named = document.getElementsByName('team'), initial = root.querySelectorAll('input')
        const tags = root.getElementsByTagName('INPUT'), classes = root.getElementsByClassName('a b')
        const one = named.item(0), two = document.createElement('input')
        const observer = new MutationObserver(() => {})
        observer.observe(root, { childList: true })
        two.name = 'team'
        two.className = 'b a'
        root.prepend(two)
        const seen = []
        named.forEach((n, i, list) => seen.push(i, list === named, n === two))
        const added = observer.takeRecords()[0].addedNodes
      </script>`, 400)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(await result(page, `[named instanceof NodeList, initial instanceof NodeList, nodes === root.childNodes,
      named.length, named[0] === two, tags.length, classes.length, nodes.length, initial.length, initial[0] === one,
      ...seen].join('|')`), 'true|true|true|2|true|2|2|2|1|true|0|true|true|1|true|false')
    assert.equal(await result(page, `two.name = 'Team'; one.classList.remove('b')
      const left = [named.length, named[0] === one, classes.length, named.unknown === undefined]
      root.replaceChildren()
      const removed = observer.takeRecords().flatMap(r => Array.from(r.removedNodes))
      root.append(one)
      left.concat([nodes.length, tags.length, initial[0] === one, added instanceof NodeList, added[0] === two,
        removed.length, removed[0] === two, named.item(2) === null]).join('|')`),
    '1|true|1|true|1|1|true|true|true|2|true|true')
    assert.equal(await result(page, `one.name = 'x"]'
      document.getElementsByName('x"]')[0] === one && document.getElementsByName('team').length === 0`), 'true')
  })

  test(backend + ' inserts every fragment child even if a component overrides childNodes', async t => {
    const page = await engine.openPage(`<main></main>
      <script>
        const root = document.querySelector('main'), fragment = document.createDocumentFragment()
        fragment.append('a', document.createElement('i'), 'b')
        const original = fragment.childNodes
        Object.defineProperty(fragment, 'childNodes', { get: () => [] })
        root.appendChild(fragment)
      </script>`, 400)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(await result(page, `[original.length, root.childNodes.length, root.innerHTML].join('|')`), '0|3|a<i></i>b')
  })

  test(backend + ' upgrades a component, scopes adopted sheets and retargets real clicks', async t => {
    const page = await engine.openPage(`<style>button {width:240px} x-card {--tone:red}</style>
      <x-card label="open"><span>Light</span></x-card><button id="outside">Outside</button>
      <script>
        const host = document.querySelector('x-card')
        const sheet = new CSSStyleSheet()
        sheet.replaceSync('button {width:126px;height:36px;color:var(--tone)}')
        class Card extends HTMLElement {
          static observedAttributes = ['label']
          constructor() {
            super()
            const root = this.attachShadow({mode:'open'})
            root.innerHTML = '<button id="inside">Go</button><slot></slot>'
            root.adoptedStyleSheets = [sheet]
          }
          connectedCallback() { document.title += '+' }
          disconnectedCallback() { document.title += '-' }
          attributeChangedCallback(name, old, value) { document.title += value }
        }
        customElements.define('x-card', Card)
        host.addEventListener('click', e => { document.title += e.target === host ? e.composedPath()[0].id : 'wrong' })
      </script>`, 600)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    const box = (name: string) => page.frame.targets.find(b => b.node.attrs.id === name)!
    assert.equal(page.doc.title, 'open+')
    assert.equal(page.doc.getElementById('inside'), null)
    assert.equal(box('inside').width, 126)
    assert.equal(box('outside').width, 240)
    assert.equal(box('inside').color, 'red')
    assert.ok(page.frame.drawings.some(d => 'text' in d && d.text === 'Light'))
    const { x, y } = box('inside')
    page.pointerDown(x + 3, y + 3)
    page.pointerUp(x + 3, y + 3)
    assert.equal(page.doc.title, 'open+inside')
    assert.equal(await result(page, `sheet.replaceSync('button{width:84px}'); host.shadowRoot.querySelector('slot').assignedElements()[0].localName`), 'span')
    assert.equal(box('inside').width, 84)
    assert.equal(await result(page, `host.remove(); document.title`), 'open+inside-')
    assert.equal(box('inside'), undefined)
  })

  test(backend + ' detached HTML parsing does not execute scripts or attach styles to the active document', async t => {
    const page = await engine.openPage('<main></main>', 390)
    t.after(page.close)
    const value = await result(page, `
      const other = new DOMParser().parseFromString('<title>Other</title><style>main{display:none}</style>' +
        '<p data-id="2">Example &amp; text</p><script>document.title="wrong"</script>', 'text/html')
      const el = other.querySelector('p')
      document.querySelector('main').appendChild(document.importNode(el, true))
      ;[other.title, other.defaultView === null, el.ownerDocument === other, el.isConnected,
        el.dataset.id, document.querySelector('p').ownerDocument === document,
        Object.prototype.toString.call(document.createElement('div')), document.title].join('|')`)
    assert.equal(value, 'Other|true|true|true|2|true|[object HTMLDivElement]|')
    assert.equal(page.doc.styles.length, 0)
    assert.ok(page.frame.drawings.some(item => 'text' in item && item.text === 'Example & text'))
  })

  test(backend + ' checkbox activation is cancelable, grouped radios and FormData use live state', async t => {
    const page = await engine.openPage(`<form action="/search">
      <label for="opt">Choose</label><input type="checkbox" name="flag" id="opt">
      <input type="radio" name="group" value="a" checked><input type="radio" name="group" value="b">
      <input type="checkbox" name="ignore" checked disabled><button name="save" value="ok">Save</button></form>
      <script>
        const [box, first, second] = document.querySelectorAll('input')
        const form = document.forms[0], button = document.querySelector('button'), log = []
        for (const name of ['click', 'input', 'change']) box.addEventListener(name, e => log.push(name + ':' + box.checked))
        box.indeterminate = true
        box.addEventListener('click', e => e.preventDefault(), {once:true})
        box.click()
      </script>`, 520)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(await result(page, '[box.indeterminate, box.checked, ...log].join()'), 'true,false,click:true')
    assert.equal(await result(page, `document.querySelector('label').click()
      second.addEventListener('click', e => e.preventDefault(), {once:true})
      second.click()
      ;[box.indeterminate, box.defaultChecked, first.checked, second.checked, ...log].join()`),
    'false,false,true,false,click:true,click:true,input:true,change:true')
    assert.equal(await result(page, `second.click(); new URLSearchParams(new FormData(form, button)).toString()`),
      'flag=on&group=b&save=ok')
    const submit = page.doc.querySelector('button')!
    assert.equal(page.doc.formURL(submit.nodeId, 'https://test.invalid/')!.search, '?flag=on&group=b&save=ok')
    assert.equal(page.doc.querySelectorAll('input:checked').length, 3)
  })

  test(backend + ' selects by pointer and keyboard and submits the same values as FormData', async t => {
    const page = await engine.openPage(`<form action="/save">
      <select name="region">
        <option disabled>Choose</option><option value="cn">China</option>
        <optgroup disabled><option value="skip">Unavailable</option></optgroup>
        <option value="sg">Singapore</option>
      </select>
      <select name="color" multiple>
        <option selected> red </option><option selected disabled>ignore</option>
        <optgroup disabled><option selected>skip</option></optgroup><option selected>blue</option>
      </select><button>Save</button></form>
      <script>
        const form = document.querySelector('form'), region = form.elements.namedItem('region')
        const log = []
        form.oninput = e => log.push('input:' + e.target.value)
        form.onchange = e => log.push('change:' + e.target.value)
        const body = () => new URLSearchParams(new FormData(form)).toString()
      </script>`, 460, { height: 320 })
    t.after(page.close)
    const click = (tag: string, value?: string) => {
      const box = page.frame.targets.find(b => b.node.tag === tag && (!value || b.node.attrs.value === value))!
      assert.ok(box, tag)
      page.pointerDown(box.x + 4, box.y + 4)
      page.pointerUp(box.x + 4, box.y + 4)
    }
    const before = page.frame.height
    assert.equal(await result(page, 'body()'), 'region=cn&color=red&color=blue')
    click('select')
    assert.equal(page.frame.height, before)
    assert.equal(page.frame.targets.filter(b => b.node.tag === 'option').length, 2)
    click('option', 'sg')
    assert.equal(await result(page, 'body()'), 'region=sg&color=red&color=blue')
    assert.equal(page.doc.formURL(page.doc.querySelector('button')!.nodeId, 'https://example.test/')?.search,
      '?region=sg&color=red&color=blue')
    assert.ok(page.frame.drawings.some(d => 'text' in d && d.text.includes('Singapore')))
    assert.equal(page.key(0, 'keydown', 'ArrowUp'), true)
    assert.equal(await result(page, 'log.join(",")'), 'input:sg,change:sg,input:cn,change:cn')
    assert.equal(await result(page, 'region.selectedIndex = -1; body()'), 'color=red&color=blue')
    assert.equal(await result(page, `region.add(new Option('Japan', 'jp')); region.value = 'jp';
      [region.selectedIndex, region.selectedOptions[0].text, region.querySelector('option:checked').value].join('|')`),
    '4|Japan|jp')
    assert.deepEqual(page.errors, [])
  })

  test(backend + ' updates the cascade after mounting and removing a runtime stylesheet', async t => {
    const page = await engine.openPage(`<button>Go</button><script>
      const button = document.querySelector('button')
      const style = document.createElement('style')
      document.head.append(style)
      style.sheet.insertRule('button {width:120px}')
    </script>`, 400)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(page.frame.targets[0]!.width, 120)
    assert.equal(await result(page, `style.sheet.insertRule('button{width:90px}', 1); getComputedStyle(button).width`), '90px')
    assert.equal(await result(page, `style.sheet.deleteRule(1); button.offsetWidth`), '120')
    assert.equal(await result(page, `style.remove(); style.sheet === null`), 'true')
    assert.notEqual(page.frame.targets[0]!.width, 120)
  })
}

test('a page Promise polyfill cannot recursively intercept host microtask delivery', async t => {
  const page = await openPage(`<script>
    const then = Promise.prototype.then
    Promise.prototype.then = function(...args) {
      queueMicrotask(() => { document.title += 'wrapped' })
      return then.apply(this, args)
    }
    queueMicrotask(() => { document.title += 'task' })
  </script>`, 420)
  t.after(page.close)
  assert.equal(page.doc.title, 'task')
  assert.deepEqual(page.errors, [])
})

test('late application data sees a live document collection and a responsive flex item', async t => {
  const page = await openPage(`<style>
      main {display:flex;justify-content:center}
      .item {flex:1;flex-basis:0;min-width:0}
      main .item {flex:none;width:100%}
      button {display:block;width:100%;height:32px;color:var(--missing)}
    </style><main><section class="item"><button hidden id="go">Result</button></section></main>
    <script>const list=document.all, count=list.length</script>
    ${'<script>void 0</script>'.repeat(32)}
    <script>
      const button=list.namedItem('go')
      button.hidden = document.all === undefined
      button.onclick = () => document.title = 'click'
      document.body.appendChild(document.createElement('p'))
      document.title = [list('go') === button, list.length - count].join()
    </script>`, 900)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'true,1')
  for (const width of [900, 420]) {
    page.resize(width)
    assert.equal(page.frame.targets[0]!.width, width)
    assert.equal(page.hitTest(width - 2, 10)?.attrs.id, 'go')
  }
  page.pointerDown(410, 12)
  page.pointerUp(410, 12)
  assert.equal(page.doc.title, 'click')
})

test('media and intersection observers follow the same layout through resize and scroll', async t => {
  const page = await openPage(`<div style="height:120px"></div><button style="width:80px;height:30px">target</button>
    <script>
      const log = [], media = matchMedia('(max-width:500px)')
      media.addEventListener('change', e => log.push('narrow=' + e.matches))
      const observer = new IntersectionObserver(([entry]) => log.push('visible=' + entry.isIntersecting))
      observer.observe(document.querySelector('button'))
    </script>`, 600, { height: 100 })
  t.after(page.close)
  await delay(15)
  page.resize(400, 100)
  page.setScroll!(60)
  await delay(25)
  assert.deepEqual(page.errors, [])
  assert.equal(await result(page, "log.join(',')"), 'visible=false,narrow=true,visible=true')
})

test('text and base64 round-trip NUL, multibyte boundaries and offset views without leaking adjacent bytes', async t => {
  const page = await openPage(`<script>
    const raw = new TextEncoder().encode('_中\\0A_')
    const decoder = new TextDecoder()
    const first = decoder.decode(raw.subarray(1, 3), { stream: true })
    const last = decoder.decode(raw.subarray(3, -1))
    let invalid
    try { new TextDecoder('utf8', { fatal: true }).decode(new Uint8Array([255])) } catch (e) { invalid = e.name }
    document.title = [raw.length, first.length, last === '中\\0A', atob(btoa('x\\0ÿ')) === 'x\\0ÿ', invalid].join()
  </script>`, 420)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, '7,0,true,true,TypeError')
})

test('random values respect view offsets, integer types, quotas and secure contexts', async t => {
  const engine = createEngine({
    loadDocument: async (address, signal) => ({
      address, signal, userAgent: 'test', html: '<p>test</p>',
      async text() { return '' }, async pictures() { return new Map() },
    }),
  })
  for (const protocol of ['http:', 'https:']) {
    const page = await engine.openURL(protocol + '//example.test/', 420, 300, new AbortController().signal)
    t.after(page.close)
    assert.equal(await result(page, `(() => {
      const bytes = new Uint8Array(34).fill(1), view = bytes.subarray(1, 33)
      const same = crypto.getRandomValues(view) === view
      const rejected = value => { try { crypto.getRandomValues(value) } catch(e) { return e.name } }
      return [same, bytes[0], bytes[33], rejected(new Float32Array(2)), rejected(new Uint8Array(65537)),
        isSecureContext, crypto.randomUUID?.().length].join('|')
    })()`), 'true|1|1|TypeMismatchError|QuotaExceededError|' + (protocol === 'https:' ? 'true|36' : 'false|'))
  }
})

test('style-only reads avoid layout until geometry is actually needed', async t => {
  let layouts = 0
  const engine = createEngine({ trace(step) { if (step.phase === 'layout') layouts++ } })
  const page = await engine.openPage(`<main><button>go</button></main><script>
    const main = document.querySelector('main'), button = main.firstChild, css = getComputedStyle(button)
    for (const color of ['red', 'green', 'blue']) {
      main.style.setProperty('--tone', color)
      if (css.getPropertyValue('--tone') !== color) throw new Error('stale custom property')
    }
    main.style.width = '250px'
    document.title = main.getBoundingClientRect().width
  </script>`, 500)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, '250')
  assert.equal(layouts, 1)
})

test('stream transforms preserve split UTF-8 sequences, surrogate pairs and partial destinations', async t => {
  const page = await openPage(`<script>
    const text = new TextEncoder()
    const dest = new Uint8Array(5)
    const partial = text.encodeInto("你😀", dest)
    const input = new ReadableStream({
      start(c) { c.enqueue('你\\ud83d'); c.enqueue('\\ude00'); c.close() }
    })
    const chunks = new ReadableStream({
      start(c) { c.enqueue(new Uint8Array([228, 189])); c.enqueue(new Uint8Array([160])); c.close() }
    })
    Promise.all([new Response(input.pipeThrough(new TextEncoderStream())).text(),
      chunks.pipeThrough(new TextDecoderStream()).getReader().read()])
      .then(([a,b]) => document.title = [partial.read, partial.written, ...dest, a, b.value].join('/'))
      .catch(e => document.title = e.message)
  </script>`, 390)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, '1/3/228/189/160/0/0/你😀/你')
})

test('FileReader abort cancels the previous task and a second read returns the copied data', { timeout: 4000 }, async t => {
  const page = await openPage(`<script>
    const file = new File([new Uint8Array([0, 255, 42])], 'sample', { type: 'IMAGE/PNG', lastModified: 12 })
    const copy = structuredClone(file)
    const reader = new FileReader(), seen = []
    for (const name of ['abort','loadstart','progress','load','loadend']) {
      reader.addEventListener(name, e => {
        seen.push(e.type)
        if (e.type === 'load') document.title = [copy.name, copy.lastModified, reader.result, e.loaded, ...seen].join('|')
      })
    }
    reader.readAsText(file)
    reader.abort()
    reader.readAsDataURL(copy)
  </script>`, 360)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  if (!page.doc.title) await new Promise<void>(resolve => { page.onUpdate = resolve })
  assert.equal(page.doc.title, 'sample|12|data:image/png;base64,AP8q|3|abort|loadend|loadstart|progress|load')
  assert.equal(await result(page, 'seen.at(-1)'), 'loadend')
})

test('ICU formatters use the requested language and time zone and return page-local values', async t => {
  const page = await openPage(`<script>
    const num = new Intl.NumberFormat('en-US', { minimumFractionDigits: 2 })
    const date = Intl.DateTimeFormat('en-US', { year: 'numeric', timeZone: 'UTC' }).format
    const lang = new Intl.Locale('zh-hans-cn')
    const parts = new Intl.Segmenter('en', { granularity: 'grapheme' }).segment('a👋🏽b')
    const pieces = num.formatToParts(25)
    const info = [num.format(1234), pieces.map(p => p.value).join(''), pieces instanceof Array,
      date(new Date(0)), new Intl.PluralRules('en').select(1), new Intl.PluralRules('en').select(2),
      lang.baseName, lang.language, Intl.getCanonicalLocales(['EN-us', 'en-US']).length,
      Intl.NumberFormat.supportedLocalesOf(['de', 'ja']).length, Math.sign(Intl.Collator('en').compare('a', 'b')),
      [...parts].length, parts.containing(2).segment, parts.containing(2).index,
      new Intl.RelativeTimeFormat('en').format(-2, 'day'), new Intl.ListFormat('en').format(['a', 'b'])]
    try { new Intl.DateTimeFormat('en', { timeZone: 'nowhere/invalid' }) } catch (error) { info.push(error.name) }
  </script>`, 520)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(await result(page, 'info.join("|")'),
    '1,234.00|25.00|true|1970|one|other|zh-Hans-CN|zh|1|2|-1|3|👋🏽|1|2 days ago|a and b|RangeError')
})

test('media reports unsupported sources asynchronously and ignores superseded loads', { timeout: 3000 }, async t => {
  const page = await openPage(`<script>
    const audio = new Audio()
    audio.addEventListener('loadstart', () => document.title += 'start')
    audio.onerror = () => document.title += ':' + audio.error.code
    audio.src = '/sound'
    audio.load()
    audio.load()
    audio.play().catch(error => document.title += error.name + ':')
  </script>`, 500)
  t.after(page.close)
  const deadline = Date.now() + 1500
  while (!page.doc.title.includes('start') && !page.errors.length && Date.now() < deadline) await delay(5)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'NotSupportedError:start:4')
})

test('text ranges follow the painted lines, character offsets and scroll position after reflow', async t => {
  const page = await openPage(`<style>body{margin:0}div{font-size:18px;line-height:28px}footer{height:900px}</style>
    <div>one two three four five six seven eight nine ten</div><footer></footer>
    <script>
      const node = document.querySelector('div')
      const range = document.createRange()
      range.selectNodeContents(node)
      const bounds = () => range.getBoundingClientRect()
    </script>`, 740, { height: 350 })
  t.after(page.close)
  assert.equal(await result(page, 'range.getClientRects().length'), '1')
  page.resize(156, 350)
  assert.equal(await result(page, 'range.getClientRects().length > 1 && bounds().height === node.offsetHeight'), 'true')
  assert.equal(await result(page, `const width = bounds().width
    range.setStart(node.firstChild, 4); range.setEnd(node.firstChild, 7)
    range.toString() === 'two' && bounds().left > node.getBoundingClientRect().left && bounds().width < width`), 'true')
  assert.equal(await result(page, 'const y = bounds().y; scrollTo(0, 80); y - bounds().y'), '80')
})

test('a real press dispatches pointer and mouse events in hit-test order, honoring cancellation', async t => {
  const page = await openPage(`<style>
    body { margin:0 }
    #overlay { position:absolute; top:0; left:0; width:80px; height:36px; opacity:0 }
    button { display:block; width:80px; height:36px }
    </style><button>Under</button><button id="overlay">Over</button>
    <script>
      const overlay = document.getElementById('overlay')
      const events = []
      for (const type of ['pointerdown','mousedown','pointerup','mouseup','click']) {
        document.addEventListener(type, e => {
          if (e.target !== overlay || !e.isTrusted || e.clientX !== 20 || e.clientY !== 10) throw Error(type)
          events.push(e.type + '/' + e.buttons)
        })
      }
    </script>`, 400, { height: 300 })
  t.after(page.close)
  assert.equal(await result(page, `document.elementFromPoint(20, 10) === overlay &&
    document.elementsFromPoint(20, 10)[1] === document.querySelector('button') &&
    document.elementFromPoint(-1, 10) === null`), 'true')
  page.pointerDown(20, 10)
  page.pointerUp(20, 10)
  assert.equal(await result(page, "events.join(',')"), 'pointerdown/1,mousedown/1,pointerup/0,mouseup/0,click/0')
  await page.evaluate('events.length = 0; overlay.onpointerdown = e => e.preventDefault()')
  page.pointerDown(20, 10)
  page.pointerUp(20, 10)
  assert.equal(await result(page, "events.join(',')"), 'pointerdown/1,pointerup/0,click/0')
  assert.deepEqual(page.errors, [])
})
