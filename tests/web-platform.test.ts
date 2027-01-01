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

test('CSS declarations are live, iterable, priority-aware and update the DOM only on a valid write', async t => {
  const page = await openPage('<div id="item"></div>', 420)
  t.after(page.close)
  assert.equal(await result(page, `
    const style = item.style, computed = getComputedStyle(item)
    const changes = new MutationObserver(() => {})
    changes.observe(item, {attributes:true})
    style.setProperty('doesntexist', '1')
    style.width = '-10px'
    const before = changes.takeRecords().length
    style.cssText = 'padding:10px!important; padding-left:3px; width:80px'
    const keys = Array.from(style)
    ;[before, changes.takeRecords().length, style instanceof CSSStyleDeclaration, style === item.style,
      style.length, style[0], keys.at(-1), style.getPropertyPriority('padding-left'), computed.paddingLeft].join()
  `), '0,1,true,true,5,padding-top,width,important,10px')
  assert.equal(await result(page, `
    item.setAttribute('style', 'width:50%; invalid')
    const width = style.getPropertyValue('width')
    style.setProperty('height', '20px', 'IMPORTANT')
    let error
    try { computed.height = '25px' } catch (e) { error = e.name }
    ;[width, style.removeProperty('width'), style.cssText, item.offsetHeight, error].join()
  `), '50%,50%,height: 20px !important;,20,NoModificationAllowedError')
})

test('computed styles report used sizes, default padding and serialized colors without changing declarations', async t => {
  const page = await openPage(`<style>
      *{box-sizing:content-box}body{margin:0}
      main{width:200px;max-width:160px;border:2px solid;padding:3px;margin-left:auto}
      article{height:24px;width:80%;padding:5% 10%;border:2px solid;line-height:1.5;color:#ff0000}
    </style><main id="list"><article id="child"></article><span id="label">x</span></main>`, 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const s = getComputedStyle(list), c = getComputedStyle(child), inline = getComputedStyle(label)
    ;[s.width, s.marginLeft, c.getPropertyValue('WIDTH'), c.height, c.padding, c.borderLeftWidth,
      c.lineHeight, c.color, c.backgroundColor, inline.width, parseFloat(inline.paddingLeft), label.style.paddingLeft].join('/')
  `), '160px/150px/128px/24px/8px 16px/2px/24px/rgb(255, 0, 0)/rgba(0, 0, 0, 0)/auto/0/')
  assert.equal(await result(page, `
    list.style.width = '100px'
    child.style.backgroundColor = 'currentColor'
    const values = [c.width, c.paddingTop, c.backgroundColor]
    child.remove()
    ;[...values, c.width, c.length].join('/')
  `), '80px/5px/rgb(255, 0, 0)//0')
})

test('fixed descendants use a transformed padding box and move with it through resize and scroll', async t => {
  const page = await openPage(`<style>
      body{margin:0;height:900px}main{transform:translateX(10px);margin:10px;border:2px solid;padding:8px 16px;height:120px}
      section{position:relative;width:40px}
      a{position:fixed;width:40px;height:12px;left:calc(50% - 15px);top:25%}
    </style><main id="panel"><section><a id="link" href="/">go</a></section></main>`, 320, { height: 180 })
  t.after(page.close)
  assert.equal(await result(page, `
    const css = getComputedStyle(link)
    const position = () => {
      const r = link.getBoundingClientRect()
      return [link.offsetParent === panel, r.x, r.y, css.top, css.left, css.bottom, css.right].join()
    }
    position()
  `), 'true,155,41,29px,133px,75px,123px')
  assert.equal(page.hitTest(158, 45)?.attrs.id, 'link')
  page.resize(480, 180)
  assert.equal(await result(page, 'scrollTo(0,30); position()'), 'true,235,11,29px,213px,75px,203px')
  assert.equal(page.hitTest(158, 45), undefined)
  assert.equal(page.hitTest(238, 45)?.attrs.id, 'link')
  assert.equal(await result(page, "panel.style.transform='none'; position()"), 'false,225,45,45px,225px,123px,215px')
})

test('adjacent and general sibling selectors invalidate descendants and keep inherited variables resolved', async t => {
  const page = await openPage('<style>main{--gap:9px;--space:var(--gap)}.on + div{height:25px}' +
    '.on ~ div span{color:red}div{--gap:18px;margin-left:var(--space)}</style>' +
    '<main><b id="flag"></b> text <div id="item"><span id="label">x</span></div></main>', 420)
  t.after(page.close)
  assert.equal(await result(page, `
    const css = getComputedStyle(item)
    flag.className = 'on'
    ;[document.querySelector('.on+div') === item, item.offsetHeight, css.marginLeft, getComputedStyle(label).color].join()
  `), 'true,25,9px,rgb(255, 0, 0)')
  assert.equal(await result(page, `
    item.style.setProperty('--space','var(--undefined)')
    flag.after(document.createElement('hr'))
    ;[item.matches('.on + div'),item.matches('.on ~ div'), Array.from(css).includes('--space'),item.offsetLeft].join()
  `), 'false,true,false,0')
})

test('sticky links follow the nearest scrollport and stop at the parent content edge', async t => {
  const page = await openPage('<!doctype html><style>body{margin:0}section{padding:5px 0}' +
    'a{display:block;position:sticky;top:10px;left:5px;width:50px;height:25px;margin-bottom:2px}' +
    'article{box-sizing:content-box;height:100px;overflow:auto;border:3px solid;overscroll-behavior:auto contain}</style>' +
    '<div style="height:50px"></div><section><a id="one" href="/">1</a><div style="height:175px"></div></section>' +
    '<article id="wrap"><a id="two" href="/">2</a><div style="height:245px"></div></article><div style="height:250px"></div>',
  320, { height: 180 })
  t.after(page.close)
  assert.equal(await result(page, `
    const bounds = el => [el.getBoundingClientRect().y,el.offsetTop].join()
    ;[CSS.supports('position','sticky'),bounds(one),bounds(two)].join()
  `), 'true,55,55,275,275')
  page.setScroll!(74)
  assert.equal(page.hitTest(6, 74 + 11)?.attrs.id, 'one')
  assert.equal(await result(page, 'bounds(one)'), '10,84')
  assert.equal(await result(page, 'scrollTo(0,221); wrap.scrollTop=70; [bounds(one),bounds(two)].join()'), '9,230,54,345')
  assert.equal(await result(page, 'scrollTo(0,262); wrap.scrollTop=250; [bounds(one),bounds(two)].join()'), '-32,230,13,447')
  assert.equal(page.hitTest(9, 262 + 14)?.attrs.id, 'two')
  assert.equal(page.wheel!(9, 262 + 14, 0, 20), true)
  await result(page, "wrap.style.overscrollBehavior='auto'; wrap.scrollTop")
  assert.equal(page.wheel!(9, 262 + 14, 0, 20), false)
})

test('sticky axes can track different scrollers through anonymous inline rows', async t => {
  const page = await openPage('<style>div{box-sizing:content-box;width:100px}#outer{overflow:clip auto;height:100px}' +
    '#inner{overflow:auto clip;height:200px;padding:0 6px}#row{width:350px;height:200px}' +
    'span{display:inline-block;width:10px;height:15px}#item{position:sticky;top:10px;left:20px}</style>' +
    '<div id="outer"><div id="inner"><div id="row"><span></span><span id="item"></span></div></div></div>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    outer.scrollTop=60;inner.scrollLeft=50
    const r=item.getBoundingClientRect()
    ;[r.x,r.y,getComputedStyle(inner).overflowY].join()
  `), '26,10,clip')
})

test('keyframes paint, hit and measure at the same time without mutating inline style', async t => {
  const page = await openPage(`<button id="chip" style="display:block;width:32px;height:24px;opacity:0.3">Aa</button>
    <button id="other" style="display:block;width:32px;height:24px;opacity:1!important">Bb</button>`, 300)
  t.after(page.close)
  const initial = page.hitTest(12, 10)
  assert.equal(initial?.attrs.id, 'chip')
  assert.equal(await result(page, `
    const observer = new MutationObserver(() => {})
    observer.observe(chip,{attributes:true})
    const effect = new KeyframeEffect(chip,[{opacity:0,transform:'translateX(0px)'},
      {opacity:1,transform:'translateX(80px)'}],{duration:200, fill:'both'})
    const player = new Animation(effect, document.timeline)
    player.pause()
    player.currentTime = 100
    ;[chip.getBoundingClientRect().x, getComputedStyle(chip).opacity, chip.style.opacity, observer.takeRecords().length,
      player.playState, effect.getComputedTiming().progress, chip.getAnimations()[0] === player].join()
  `), '40,0.5,0.3,0,paused,0.5,true')
  assert.equal(page.hitTest(12, 10), undefined)
  assert.equal(page.hitTest(52, 10), initial)
  assert.equal(page.frame.boxes.find(box => box.node === initial)?.opacity, 0.5)
  assert.equal(await result(page, `
    effect.target = other
    ;[getComputedStyle(chip).opacity, getComputedStyle(other).opacity, other.getBoundingClientRect().x,
      chip.getAnimations().length, document.getAnimations().length].join()
  `), '0.3,1,40,0,1')
  assert.equal(await result(page, `
    player.cancel()
    ;[other.getBoundingClientRect().x,player.currentTime,player.playState,other.getAnimations().length].join()
  `), '0,,idle,0')
})

test('animation seeks use typed times and apply pending rates without changing the playhead', async t => {
  const page = await openPage('<div id="box"></div>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const a = box.animate({ width:[CSS.px(10),CSS.px(50)] }, 5000)
    a.pause()
    a.updatePlaybackRate(2)
    const rate = a.playbackRate
    a.currentTime = CSSNumericValue.parse('2.5s')
    let error
    try { a.currentTime = CSS.deg(90) } catch (e) { error = e.name }
    ;[rate, a.playbackRate, a.currentTime, a.pending, box.offsetWidth, String(CSS.in(1).to('px')), error].join()
  `), '1,2,2500,false,30,96px,TypeError')
  assert.equal(await result(page, `
    a.effect.updateTiming({easing:'cubic-bezier(.2,-2,.7,2)'})
    a.currentTime = 100
    const low = a.effect.getComputedTiming().progress
    a.currentTime = 4900
    ;[low<0,a.effect.getComputedTiming().progress>1,box.offsetWidth>50].join()
  `), 'true,true,true')
})

test('property-indexed keyframes handle iteration, direction, timing updates and invalid input', async t => {
  const page = await openPage('<div id="target"></div>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const a = target.animate({marginLeft:['0px','10px']}, {duration:1000, iterations:3, iterationComposite:'accumulate'})
    a.pause()
    a.currentTime = 2500
    const style = getComputedStyle(target), third = style.marginLeft
    a.effect.iterationComposite = 'replace'
    a.effect.updateTiming({direction:'alternate'})
    a.currentTime = 1250
    ;[third, style.marginLeft, a.effect.getComputedTiming().currentIteration].join()
  `), '25px,7.5px,1')
  assert.equal(await result(page, `
    const invalid = fn => { try {fn()} catch(e) { return e.name } }
    ;[invalid(() => a.effect.setKeyframes([{offset:0.8},{offset:0.4}])),
      invalid(() => a.effect.updateTiming({duration:-1})), invalid(() => target.animate([], {easing:'invalid'})),
      a.effect.getTiming().duration, style.marginLeft].join()
  `), 'TypeError,TypeError,TypeError,1000,7.5px')
})

test('spacing shorthands keep functions intact and expand variables before applying later side overrides', async t => {
  const page = await openPage(`<style>
    main{--start:150px;--edges:1px 2px 3px 4px;--inline:8px 9px;
      padding:0 calc(var(--start) - 135px);margin:var(--edges);margin-inline:var(--inline);
      margin-left:11px;width:107px;box-sizing:content-box}
    section{margin:var(--m,1px 2px 3px);padding:var(--a,5px 7px);padding-left:6px}
    div{padding:0 min(7px,calc(2px + 4px));border:solid 2px red;border-width:var(--b,1px 2px 3px 4px)}
    </style><main id="row"><section id="item"><div id="icon"></div></section></main>`, 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const style = getComputedStyle(row), nested = getComputedStyle(icon)
    ;[row.offsetWidth, row.offsetLeft, item.getBoundingClientRect().left, icon.getBoundingClientRect().left,
      style.marginRight, style.marginBottom, nested.paddingRight, nested.borderLeftWidth].join()
  `), '137,11,28,34,9px,3px,6px,4px')
  assert.equal(await result(page, `row.style.setProperty('--start','160px');[style.paddingLeft,row.offsetWidth].join()`), '25px,157')
})

test('root grid positions body siblings and viewport scrolling shifts all fragments just once', async t => {
  const page = await openPage('<style>html{display:grid;grid-template-columns:1fr 90px;width:300px;padding:4px;' +
    'border:2px solid;position:relative;box-sizing:content-box}body{margin:3px}</style><div style="height:60px"></div>', 240, { height: 150 })
  t.after(page.close)
  assert.equal(await result(page, `
    const root = document.documentElement, extra = document.createElement('aside')
    root.append(extra)
    const sizes = () => [root,document.body,extra].map(n => n.getBoundingClientRect().width)
    ;[...sizes(),extra.offsetParent === root,extra.offsetLeft,extra.offsetTop,root.clientWidth,root.scrollWidth].join()
  `), '312,204,90,true,214,4,240,312')
  assert.equal(await result(page, `
    scrollTo(40,0)
    ;[scrollX,root.getClientRects()[0].left,extra.getBoundingClientRect().left,extra.offsetLeft].join()
  `), '40,-40,176,214')
  assert.equal(await result(page, `
    root.style.display = 'none'
    ;[root.getClientRects().length,...sizes()].join()
  `), '0,0,0,0')
})

test('absolute children use the first inline fragment for offsets, even when a later line starts further left', async t => {
  const page = await openPage('<div style="padding:10px">text ' +
    '<span id="anchor" style="position:relative;left:5px;top:3px;padding:4px 8px;border:2px solid black">Start' +
    '<span id="pin" style="position:absolute;top:2px;left:4px;width:6px;height:4px"></span><br>End</span></div>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const [first, second] = anchor.getClientRects(), rect = pin.getBoundingClientRect()
    ;[first.x > second.x, pin.offsetParent === anchor, pin.offsetLeft, pin.offsetTop,
      Math.round(rect.x - first.x), Math.round(rect.y - first.y)].join()
  `), 'true,true,6,4,6,4')
})

test('client rects expose each line, distinguish empty from hidden and keep snapshots stable', async t => {
  const page = await openPage('<div style="width:110px"><a style="display:inline" id="link" href="#">' +
    'first<br>second<br>third</a></div><div id="empty" style="width:0;height:0"></div>' +
    '<div id="absent" hidden></div><div style="height:500px"></div>', 320, { height: 180 })
  t.after(page.close)
  assert.equal(await result(page, `
    const lines = link.getClientRects()
    ;[lines instanceof DOMRectList,lines.item(1) === lines[1],lines.item(3),Array.from(lines).length,
      lines[0].bottom <= lines[1].top,lines[2].bottom === link.getBoundingClientRect().bottom,
      empty.getClientRects().length,absent.getClientRects().length].join()
  `), 'true,true,,3,true,true,1,0')
  assert.equal(await result(page, 'scrollTo(0,10); lines[0].top - link.getClientRects()[0].top'), '10')
})

test('element scrolling changes painted and visible bounds without changing layout offsets', async t => {
  const page = await openPage('<!doctype html><style>body{margin:0}' +
    'main{position:relative;box-sizing:border-box;width:100px;height:60px;border:2px solid red;overflow:auto}' +
    'section{height:150px}a{display:block;height:25px;width:110px}footer{height:500px}</style>' +
    '<main id="list"><section></section><a id="link" href="#">link</a></main><footer></footer>' +
    '<script>let log=[];document.onscroll=()=>log.push("document");list.onscroll=e=>log.push(e.bubbles);' +
    'new IntersectionObserver(([entry])=>log.push(entry.intersectionRect.width)).observe(link)</script>',
  260, { height: 225 })
  t.after(page.close)
  await delay(20)
  assert.equal(await result(page, 'log.join()'), '0')
  assert.equal(await result(page, `
    list.scrollBy({top:10, left:33})
    link.scrollIntoView({block:'end',container:'nearest'})
    ;[list.scrollTop,list.scrollLeft,link.offsetTop,link.getBoundingClientRect().y,scrollY].join()
  `), '119,14,150,33,0')
  assert.equal(page.hitTest(5, 36)?.attrs.id, 'link')
  assert.equal(page.hitTest(1, 36), undefined, 'a child cannot cover the scrollport border')
  await delay(20)
  assert.equal(await result(page, 'log.join()'), '0,false,96')
  assert.equal(await result(page, `
    list.style.overflow = 'hidden'
    list.scrollTo({left:10})
    const hidden = [list.scrollTop,list.scrollLeft]
    list.style.overflow = 'clip'
    list.scrollTop = 30
    ;[...hidden,list.scrollTop,list.scrollLeft].join()
  `), '119,10,0,0')
  assert.equal(page.hitTest(5, 36), undefined)
})

test('scroll snap keeps the same card across reflow and settles only after the wheel gesture', async t => {
  const page = await openPage(`
    <style>body{margin:0} main{display:flex;width:100%;padding:0 12px;box-sizing:border-box;gap:8px;
      overflow-x:scroll;scroll-snap-type:x mandatory;scroll-padding-inline:12px}
      button{flex:0 0 100%;height:50px;border:0;scroll-snap-align:start}</style>
    <main id="row"><button>A</button><button id="card">B</button><button>C</button></main>`, 300, { height: 180 })
  t.after(page.close)
  const state = '[row.scrollLeft,card.getBoundingClientRect().left,document.elementFromPoint(20,20).textContent].join()'
  assert.equal(await result(page, 'row.scrollLeft=155; ' + state), '284,12,B')
  page.resize(200, 180)
  assert.equal(await result(page, state), '184,12,B')
  page.resize(300, 180)
  assert.equal(await result(page, state), '284,12,B')
  assert.equal(await result(page, 'row.scrollBy(1,0); ' + state), '568,-272,C')
  assert.equal(await result(page, 'card.style.scrollSnapStop="always"; row.scrollBy(-540,0); ' + state), '284,12,B')
  assert.equal(await result(page, 'row.scrollTo(0,0); ' + state), '0,296,A')
  assert.ok(page.wheel!(25, 25, 90, 0))
  assert.ok(page.wheel!(25, 25, 65, 0))
  assert.equal(await result(page, 'row.scrollLeft'), '155')
  await delay(170)
  assert.equal(await result(page, state), '284,12,B')
  await result(page, 'card.remove()')
  assert.equal(await result(page, 'document.elementFromPoint(20,20).textContent'), 'C')
})

test('smooth scrolling shares animation frames, supports instant cancellation and stops on close', async t => {
  const page = await openPage('<style>body{height:1200px}main{overflow:auto;height:100px;scroll-behavior:smooth}' +
    'article{height:800px}</style><main id="list"><article></article></main>', 300, { height: 200 })
  t.after(page.close)
  assert.equal(await result(page, `
    let ends = 0, first = -1
    list.onscrollend = () => ends++
    list.scrollTop = 300
    requestAnimationFrame(() => { first = list.scrollTop; list.scrollTo({top:40,behavior:'instant'}) })
    list.scrollTop
  `), '0')
  await delay(320)
  assert.equal(await result(page, '[first > 0 && first < 300,list.scrollTop,ends].join()'), 'true,40,1')
  assert.equal(await result(page, `
    let invalid = false
    try { scrollTo({top:140,behavior:'slow'}) } catch (e) { invalid = e instanceof TypeError }
    scrollTo({top:220,behavior:'smooth'})
    ;[invalid,scrollY].join()
  `), 'true,0')
  page.close()
  const count = page.frameCount
  await delay(40)
  assert.equal(page.frameCount, count)
  assert.equal(page.scrollY, 0)
})

test('scrollend follows an actual movement, bubbles only for the document and coalesces wheel input', async t => {
  const page = await openPage('<style>body{margin:0}main{overflow:auto;height:80px}div{height:600px}</style>' +
    '<main id="list"><div></div></main><div></div>', 320, { height: 225 })
  t.after(page.close)
  await result(page, `
    const log = []
    list.onscroll = () => log.push(list.scrollTop)
    list.onscrollend = e => log.push([e.bubbles,e.cancelable].join('/'))
    document.onscrollend = e => log.push(e.target === document)
    window.onscrollend = e => log.push(e.bubbles)
    list.scrollTop = 10
    list.scrollTop = 20
    window.scrollTo(0,5)
  `)
  await delay(20)
  assert.equal(await result(page, 'log.splice(0).join()'), '20,false/false,true,true')
  await result(page, 'list.scrollTop = 20; window.scrollBy(0,0)')
  await delay(20)
  assert.equal(await result(page, 'log.length'), '0')
  assert.ok(page.wheel!(10, 10, 0, 15))
  assert.ok(page.wheel!(10, 10, 0, 25))
  await delay(150)
  assert.equal(await result(page, 'log.join()'), '60,false/false')
})

test('HTML handler attributes share an ordered slot with properties and obey document ownership', async t => {
  const page = await openPage(`<body onload="document.title = this === window ? event.type : 'wrong'">
    <form id="search"><input name="q" value="seed">
    <button id="run" onclick="log.push(q.value, id); return false">Submit</button></form>`, 420)
  t.after(page.close)
  assert.equal(await result(page, `
    const log = [document.title, document.body.onload === window.onload]
    run.addEventListener('click', () => log.push('listener'))
    const click = () => run.dispatchEvent(new MouseEvent('click', { cancelable:true }))
    log.push(click())
    run.onclick = () => log.push('property')
    log.push(click())
    run.setAttribute('onclick', 'log.push(event.type)')
    click()
    run.removeAttribute('onclick')
    click()
    log.join()
  `), 'load,true,seed,run,listener,false,property,listener,true,click,listener,listener')
  assert.equal(await result(page, `
    const other = new DOMParser().parseFromString('<body onload="window.ran=true"><a onclick="window.ran=true">', 'text/html')
    other.body.onload = () => log.push('other')
    const a = other.querySelector('a')
    a.click()
    a.addEventListener('click', () => log.push('manual'))
    a.click()
    ;[other.body.onload,window.onload.name,a.onclick,window.ran,log.at(-1)].join()
  `), ',onload,,,manual')
  assert.equal(await result(page, `
    const errors = []
    window.onerror = (text, url, line, col, error) => { errors.push(error.name); return true }
    run.setAttribute('onclick', 'invalid syntax')
    click()
    reportError(new TypeError('wrong type'))
    ;[errors.join('/'),run.onclick,log.at(-1)].join()
  `), 'SyntaxError/TypeError,,listener')
  assert.deepEqual(page.errors, [])
})

test('scroll metrics include reachable overflow, trailing padding and reversed flex items', async t => {
  const page = await openPage('<section><div></div><div></div></section><svg></svg><style>' +
    'section{display:flex;flex-direction:column;overflow:auto;width:100px;height:206px;padding:100px 0}' +
    'div{flex-shrink:0;height:38px}</style>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const list = document.querySelector('section'), values = () => [list.clientHeight, list.scrollHeight]
    const first = values()
    list.style.flexDirection = 'column-reverse'
    const reversed = values()
    list.lastChild.remove()
    ;[...first, ...reversed, ...values(), 'offsetParent' in document.querySelector('svg')].join('/')
  `), '206/276/206/276/206/238/false')
  assert.equal(await result(page, `
    list.style.cssText = 'width:90px;height:70px;padding:10px;box-sizing:content-box;overflow:clip'
    list.firstChild.style.cssText = 'width:130px;height:120px'
    const clipped = list.scrollWidth
    list.style.overflow = 'auto'
    ;[clipped, list.clientWidth, list.scrollWidth, list.scrollHeight].join('/')
  `), '140/110/150/140')
})

test('border longhands affect padding edges and client sizes in cascade order', async t => {
  const page = await openPage('<style>section {box-sizing:border-box;width:150px;height:100px;' +
    'padding:2px 10px;border-width:3px 6px;border-style:solid;border-color:red blue}</style><section></section>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const panel = document.querySelector('section')
    const size = () => [panel.offsetWidth, panel.clientWidth, panel.clientTop, panel.clientLeft].join('/')
    size()
  `), '150/138/3/6')
  assert.deepEqual(page.frame.boxes.at(-1)?.borders?.map(b => b?.color), ['red', 'blue', 'red', 'blue'])
  assert.equal(await result(page, `
    panel.style.cssText = 'border:1px solid green;border-left-width:5px;border-right-style:none'
    size()
  `), '150/145/1/5')
})

test('empty inline boxes preserve their position after whitespace collapses', async t => {
  const page = await openPage('<section style="padding:16px;position:relative">' +
    '<br><span> </span><span></span><span>text</span><span> </span></section>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const [lead, empty, text, trail] = document.querySelectorAll('span')
    ;[lead.offsetLeft, empty.offsetLeft, text.offsetLeft, empty.offsetTop === text.offsetTop,
      trail.offsetLeft === text.offsetLeft + text.offsetWidth, empty.offsetWidth].join('/')
  `), '16/16/16/true/true/0')
})

test('getElementById follows tree order, renames and subtree replacement', async t => {
  const page = await openPage('<div id="a"><span id="a"></span></div><svg id="a"></svg>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const first = () => document.getElementById('a')?.localName
    const parent = document.querySelector('#a'), sibling = document.querySelector('svg')
    const values = [first(), parent.querySelector('#a').localName]
    document.body.prepend(sibling)
    values.push(first())
    sibling.removeAttribute('id')
    values.push(first())
    parent.id = 'a\\0b'
    values.push(first(), document.getElementById('a\\0b') === parent)
    parent.textContent = ''
    values.push(first() === undefined)
    parent.innerHTML = '<b id="a"></b>'
    ;[...values, first()].join('/')
  `), 'div/span/svg/div/span/true/true/b')
})

test('navigator exposes stable empty plugin and MIME collections without a PDF viewer', async t => {
  const page = await openPage('<body></body>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const { mimeTypes, plugins } = navigator
    plugins.refresh()
    ;[navigator instanceof Navigator, navigator.pdfViewerEnabled, plugins instanceof PluginArray,
      mimeTypes instanceof MimeTypeArray, plugins === navigator.plugins, mimeTypes === navigator.mimeTypes,
      mimeTypes.length, [...plugins].length, mimeTypes.namedItem('application/pdf') === null,
      plugins.item(0) === null, mimeTypes[0] === undefined].join('/')
  `), 'true/false/true/true/true/true/0/0/true/true/true')
})

test('legacy regexp captures follow successful matches and stay local to the page', async t => {
  const page = await openPage('<body></body>', 320)
  t.after(page.close)
  assert.equal(await result(page, String.raw`
    const file = 'lib/widget.js'
    const suffix = /(\.[a-z]+)$/.test(file) && RegExp.$1
    const match = /(a)(b)/.exec('ab')
    match[1] = 'changed'
    ;/(z)/.test('no')
    ;[suffix, RegExp.$1, RegExp.$2, RegExp.$9].join('/')
  `), '.js/a/b/')
  const other = await openPage('<body></body>', 320)
  t.after(other.close)
  assert.equal(await result(other, 'RegExp.$1'), '')
  assert.equal(await result(page, `'new'.replace(/(n)ew/, 'old'); RegExp.$1`), 'n')
})

test('DOM write limits cover nested jobs, reset per task and bound the full page', async t => {
  const page = await openPage('<main></main>', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const root = document.querySelector('main'), value = 'a'.repeat(300 * 1024)
    function update() {
      try { root.setAttribute('data-value', value); return 'ok' } catch (error) { return error.message }
    }
    let nested
    Promise.resolve().then(() => { update(); update(); nested = update() })
    update()
  `), 'ok')
  assert.equal(await result(page, 'nested'), 'DOM update limit exceeded')
  for (let i = 0; i < 17; i++) assert.equal(await result(page, 'update()'), 'ok')
  assert.equal(await result(page, 'update()'), 'DOM update limit exceeded')
  assert.equal(await result(page, `root.dataset.small = 'still works'; root.dataset.small`), 'still works')
})

test('metadata writes keep live DOM state without forcing layout unless CSS depends on them', async t => {
  let layouts = 0
  const engine = createEngine({ trace(step) { if (step.phase === 'layout') layouts++ } })
  const page = await engine.openPage(`<style>
    div { width: 120px } [data-open] div { width: 200px }
    div::after { display: block; content: attr(data-label) }
  </style><section><div></div></section>`, 400)
  t.after(page.close)
  const before = layouts
  assert.equal(await result(page, `
    const card = document.querySelector('div'), changes = []
    new MutationObserver(records => changes.push(...records)).observe(card, { attributes: true })
    for (let i = 0; i < 50; i++) {
      card.setAttribute('data-index', i)
      if (card.offsetWidth !== 120) throw Error('unexpected width')
    }
    document.querySelector('[data-index="49"]') === card
  `), 'true')
  assert.equal(layouts, before)
  assert.equal(await result(page, 'changes.length'), '50')
  assert.equal(await result(page, `card.parentElement.dataset.open = ''; card.offsetWidth`), '200')
  assert.equal(await result(page, `card.parentElement.removeAttribute('data-open'); card.offsetWidth`), '120')
  assert.equal(await result(page, `card.dataset.label = 'Details'; card.offsetHeight > 0`), 'true')
  assert.equal(await result(page, `
    document.querySelector('style').textContent += '[data-index="50"] { width: 80px }'
    card.dataset.index = '50'; card.offsetWidth
  `), '80')
})

for (const backend of ['parse5', 'jsdom']) {
  const engine = createEngine(backend === 'jsdom' ? { createDocument: createJsdomDocument } : {})

  test(backend + ' innerText reads rendered whitespace and replaces newlines with real breaks', async t => {
    const page = await engine.openPage('<main id="copy" style="text-transform:uppercase"> a <i hidden>hide</i> b' +
      '<p>first<br>second</p><div>last</div></main><div id="row">x<span id="old"></span>y</div>', 45)
    t.after(page.close)
    assert.equal(await result(page, 'copy.innerText'), 'A B\n\nFIRST\nSECOND\n\nLAST')
    assert.equal(await result(page, 'copy.style.display="none"; copy.outerText'), ' a hide bfirstsecondlast')
    assert.equal(await result(page, 'copy.innerText="1\\r\\n\\n<2"; copy.innerHTML'), '1<br><br>&lt;2')
    assert.equal(await result(page, 'old.outerText="a\\nb"; [row.innerHTML,row.childNodes.length].join("/")'), 'xa<br>by/3')
    assert.equal(await result(page, 'try { document.createElement("b").outerText = "" } catch (e) { e.name }'),
      'NoModificationAllowedError')
  })

  test(backend + ' weak wrapper caches release discarded nodes and preserve live entries', async t => {
    const page = await engine.openPage('<main></main><i id="kept"></i>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const cache = new WeakMap([[kept, 'before']])
      const independent = new WeakMap([[kept, 1]])
      const list = document.querySelector('main')
      const held = kept
      held.remove()
      cache.set(held, {node:held})
      function draw() {
        list.innerHTML = '<span></span>'.repeat(600)
        for (const node of list.children) cache.set(node, {node})
        return cache.get(held).node === held
      }
      draw()
    `), 'true')
    const id = page.doc.querySelector('span')!.nodeId
    for (let i = 1; i < 22; i++) assert.equal(await result(page, 'draw()'), 'true')
    assert.throws(() => page.doc.node(id), /Unknown node/)
    assert.equal(await result(page, `
      const obj = Object.freeze({})
      cache.set(obj, new WeakMap([[held, 'value']]))
      const value = cache.get(obj).getOrInsert(held, 'other')
      const deleted = cache.delete(held)
      const first = cache.getOrInsertComputed(held, k => k)
      ;[value, independent.get(held), deleted, first === held, cache.get(held) === held].join('/')
    `), 'value/1/true/true/true')
  })

  test(backend + ' reclaims discarded lists without losing reachable detached trees or listeners', async t => {
    const page = await engine.openPage('<main></main><template><a>keep</a></template><aside></aside>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const main = document.querySelector('main'), tag = document.querySelector('template')
      const shadow = document.querySelector('aside').attachShadow({ mode: 'closed' })
      let clicks = 0
      shadow.innerHTML = '<button>A</button>'
      shadow.firstChild.onclick = () => clicks++
      tag.content.firstChild.note = 'inert'
      main.innerHTML = '<div><b></b><i>old</i></div>'
      const held = main.firstChild.lastChild
      held.parentNode.note = 'parent'
      held.previousSibling.note = 'sibling'
      held.previousSibling.addEventListener('click', () => clicks++)
      main.replaceChildren()
      function render() {
        main.innerHTML = '<i data-id="1"></i>'.repeat(900)
        const first = main.firstChild
        first.onclick = () => first.classList.toggle('active')
        first.style.color = 'red'
        first.classList.add('item')
        first.attributes.item(0)
        return main.childElementCount
      }
      held.textContent
    `), 'old')
    assert.equal(await result(page, 'render()'), '900')
    const discarded = page.doc.querySelector('main > i')!.nodeId
    for (let i = 1; i < 15; i++) assert.equal(await result(page, 'render()'), '900')
    assert.throws(() => page.doc.node(discarded), /Unknown node/)
    assert.equal(await result(page, `
      main.append(held.parentNode)
      held.previousSibling.click()
      shadow.firstChild.click()
      ;[held.parentNode.note, held.previousSibling.note, tag.content.firstChild.note, clicks].join('/')
    `), 'parent/sibling/inert/2')
    assert.deepEqual(page.errors, [])
  })

  test(backend + ' keeps server and client text identical across DOM string boundaries', async t => {
    const page = await engine.openPage('<p>\uFEFFtitle</p><input>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const p = document.querySelector('p'), input = document.querySelector('input')
      const copy = document.createElement('div')
      copy.innerHTML = '\\uFEFFtitle'
      const same = p.textContent === copy.textContent
      const value = '\\uFEFFa\\0b\\ud800'
      p.replaceChildren(new Text(value))
      p.setAttribute('title', value)
      input.value = value
      ;[same, p.firstChild.data === value, p.title === value, input.value === value].join('/')
    `), 'true/true/true/true')
  })

  test(backend + ' resolves live window names without overriding APIs or script globals', async t => {
    const page = await engine.openPage(`<form name="checkout"></form><div id="panel"></div>
      <span id="fetch"></span><input name="ignored"><svg id="icon"></svg>`, 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const current = panel
      ;[checkout.localName, 'panel' in window, window.panel === current, typeof fetch,
        typeof ignored, typeof icon, window instanceof EventTarget].join('/')
    `), 'form/true/true/function/undefined/undefined/true')
    assert.equal(await result(page, `
      const extra = document.createElement('img')
      extra.name = 'panel'
      document.body.append(extra)
      const multiple = window.panel
      const length = multiple.length
      current.remove()
      const only = window.panel === extra
      window.panel = 'script'
      extra.remove()
      ;[length, only, multiple.length, window.panel].join('/')
    `), '2/true/0/script')
  })

  test(backend + ' keeps token indices and data properties live across attribute changes', async t => {
    const page = await engine.openPage('<main class="a  b a" data-video-id="10"></main>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const node = document.querySelector('main'), tokens = node.classList, metadata = node.dataset
      const indices = Object.keys(tokens)
      let error
      try { tokens.add('first', 'two words') } catch (e) { error = e.code }
      const raw = node.className
      tokens.replace('a', 'c')
      metadata.videoId = 12
      metadata.userName = 'Kai'
      delete metadata.videoId
      ;[tokens === node.classList, tokens instanceof DOMTokenList, indices, error, raw,
        tokens[0], [...tokens], metadata instanceof DOMStringMap, Object.keys(metadata),
        node.getAttribute('data-user-name'), 'videoId' in metadata].join('/')
    `), 'true/true/0,1/5/a  b a/c/c,b/true/userName/Kai/false')
    assert.equal(await result(page, `
      node.className = 'x'
      node.setAttribute('data-user-name','Lee')
      ;[tokens.value, 1 in tokens, metadata.userName].join('/')
    `), 'x/false/Lee')
  })

  test(backend + ' inserts and deletes cells through live table sections in row order', async t => {
    const page = await engine.openPage('<table></table>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const table = document.querySelector('table'), rows = table.rows
      const row = table.insertRow(), cells = row.cells
      row.insertCell().textContent = 'one'
      row.insertCell(0).textContent = 'two'
      const first = table.tBodies[0].insertRow(0)
      const start = [rows.length, rows[0] === first, cells[0].textContent]
      row.deleteCell(-1)
      table.deleteRow(0)
      let error
      try { row.insertCell(3) } catch (e) { error = e.name }
      ;[...start, rows.length, rows[0] === row, cells.length, error].join('/')
    `), '2/true/two/1/true/1/IndexSizeError')
  })

  test(backend + ' matches literal class tokens in a live scoped collection', async t => {
    const page = await engine.openPage('<main><i class="1:a ok"></i><i class="1:a&nbsp;ok"></i></main><i class="ok 1:a"></i>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const root = document.querySelector('main'), list = root.getElementsByClassName('ok\\t1:a ok')
      const counts = [list.length, root.getElementsByClassName(' ').length, root.getElementsByClassName('1:a').length]
      root.firstElementChild.remove()
      ;[...counts, list.length].join('/')
    `), '1/0/1/0')
  })

  test(backend + ' distinguishes qualified names, namespaces and reflected HTML fields', async t => {
    const page = await engine.openPage('<div></div><svg><use xlink:href="#icon"></use></svg>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const el = document.querySelector('div'), use = document.querySelector('use')
      const observer = new MutationObserver(() => {})
      observer.observe(el, {attributes:true, attributeOldValue:true})
      el.setAttributeNS('urn:test', 'id', 'first')
      el.setAttributeNS(null, 'id', 'real')
      el.setAttribute('id', 'second')
      const record = observer.takeRecords().at(-1)
      ;[el.getAttribute('id'), el.getAttributeNS(null,'id'), el.attributes.length,
        document.getElementById('first'), document.getElementById('real') === el,
        record.attributeNamespace, record.oldValue, use.getAttributeNS('http://www.w3.org/1999/xlink','href')].join('/')
    `), 'second/real/2//true/urn:test/first/#icon')
    assert.equal(await result(page, `
      const attr = document.createAttributeNS('urn:test','x:id')
      attr.value = 'changed'
      const old = el.attributes.setNamedItemNS(attr)
      let error
      try { use.setAttributeNode(attr) } catch (e) { error = e.name }
      el.removeAttributeNode(attr)
      ;[old.value, old.ownerElement, attr.value, attr.ownerElement, error,
        el.getAttribute('id'), el.attributes.item(0).name].join('/')
    `), 'second//changed//InUseAttributeError/real/id')
  })

  test(backend + ' exposes live named attributes including inert event-handler strings', async t => {
    const page = await engine.openPage('<div id="item" title="First"></div><script></script>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const el = document.querySelector('div'), attrs = el.attributes
      const title = attrs.title
      el.setAttribute('onfocusin', 'document.title = "unexpected"')
      el.dispatchEvent(new Event('focusin'))
      el.setAttribute('length', 'custom')
      ;[attrs === el.attributes, attrs instanceof NamedNodeMap, attrs[1] === title, title instanceof Attr,
        title === el.getAttributeNode('TITLE'), title.ownerElement === el, attrs.length,
        attrs.getNamedItem('length').value, 'onfocusin' in attrs, attrs.onfocusin.expando === undefined,
        document.title === ''].join('/')
    `), 'true/true/true/true/true/true/4/custom/true/true/true')
    assert.equal(await result(page, `
      el.setAttribute('title', 'Second')
      const reflected = title.nodeValue
      title.value = 'Third'
      const old = attrs.removeNamedItem('title')
      el.title = 'Fourth'
      ;[reflected, old === title, old.ownerElement === null, old.textContent, attrs.title !== title,
        attrs.title.value, attrs.item(20) === null, attrs.missing === undefined].join('/')
    `), 'Second/true/true/Third/true/Fourth/true/true')
  })

  test(backend + ' updates live styles when a slot switches between fallback and assigned content', async t => {
    const page = await engine.openPage('<main id="host" style="visibility:hidden"><div id="child"></div></main>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const s = getComputedStyle(child), root = host.attachShadow({mode:'open'})
      const out = [s.color]
      root.innerHTML = '<slot style="color:green"><span></span></slot>'
      const fallback = getComputedStyle(root.querySelector('span'))
      child.style.visibility = 'unset'
      out.push(s.visibility, s.color, fallback.color)
      child.slot = 'missing'
      out.push(s.color, fallback.color)
      child.slot = ''
      out.push(s.color, fallback.color)
      out.join('/')
    `), '/hidden/rgb(0, 128, 0)///rgb(0, 128, 0)/rgb(0, 128, 0)/')
  })

  test(backend + ' resolves host, nested slot and exposed part styles without crossing unrelated roots', async t => {
    const page = await engine.openPage(`<style>x-card::part(body){height:54px;color:red!important}</style>
      <x-card id="card"><div id="label" slot="title">Title</div></x-card><div part="body" id="other"></div>`, 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const root = card.attachShadow({mode:'open'})
      root.innerHTML = '<style>:host{display:block}:host([narrow]){width:180px}' +
        '::slotted(div){height:20px}:host::part(body){height:42px;color:blue!important}' +
        ':host(:not([narrow]))::part(body big){width:76px}</style>' +
        '<x-line><slot name="title"></slot></x-line><div part="body big"></div>'
      const nested = root.querySelector('x-line').attachShadow({mode:'open'})
      nested.innerHTML = '<style>:host{display:flex}.row{display:flex;width:100%}' +
        '.row ::slotted(div){flex:0 0 100%;height:45px}</style><div class="row"><slot></slot></div>'
      const item = root.lastElementChild, slot = nested.querySelector('slot')
      ;[label.offsetWidth,label.offsetHeight,slot.assignedElements({flatten:true})[0] === label,
        item.offsetWidth,item.offsetHeight,getComputedStyle(item).color,other.offsetHeight].join()
    `), '320,20,true,76,54,rgb(0, 0, 255),0')
    assert.equal(await result(page, `
      card.toggleAttribute('narrow', true)
      const narrow = [label.offsetWidth, item.offsetWidth]
      label.slot = 'absent'
      item.setAttribute('part', 'other')
      ;[...narrow,label.offsetWidth,item.offsetHeight,slot.assignedElements({flatten:true}).length].join()
    `), '180,180,0,0,0')
    assert.equal(await result(page, `
      label.slot = 'title'
      label.textContent = 'Updated'
      ;[label.offsetWidth,label.assignedSlot.name,label.assignedSlot.assignedSlot === slot].join()
    `), '180,title,true')
    assert.ok(page.frame.drawings.some(item => 'text' in item && item.text === 'Updated'))
  })

  test(backend + ' updates manual slot assignments synchronously and delivers one event per changed slot', async t => {
    const page = await engine.openPage('<div id="host"><span>A</span>B</div>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const root = host.attachShadow({ mode:'closed', slotAssignment:'manual' })
      root.innerHTML = '<slot></slot><slot></slot>'
      const [first, second] = root.children, [a,b] = host.childNodes, changes = []
      root.onslotchange = e => changes.push(e.target === first ? 1 : 2)
      host.onslotchange = () => changes.push('outside')
      first.assign(a,b,a)
      first.assign(b,a)
      second.assign(a)
      ;[root.slotAssignment,first.assignedNodes()[0] === b,second.assignedElements()[0] === a,
        first.assignedElements().length,b.assignedSlot,changes.length].join()
    `), 'manual,true,true,0,,0')
    assert.equal(await result(page, `
      second.assign(a)
      try { second.assign(a, document.createComment('no')) } catch (e) { changes.push(e.name) }
      changes.join()
    `), '1,2,TypeError')
    assert.equal(await result(page, 'changes.join()'), '1,2,TypeError')
    assert.equal(await result(page, 'second.assign(); second.assignedNodes().length'), '0')
    assert.equal(await result(page, 'changes.join()'), '1,2,TypeError,2')
  })

  test(backend + ' orders mutation observers and slotchange across successive microtasks', async t => {
    const page = await engine.openPage('<div id="host"></div>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const root = host.attachShadow({mode:'open'}), log = []
      root.innerHTML = '<slot name="a"></slot><slot name="a"></slot>'
      const [first, duplicate] = root.children, child = document.createElement('div')
      root.addEventListener('slotchange', e => log.push(e.target === first ? 'first' : 'duplicate'))
      new MutationObserver(() => { log.push('insert'); first.name = 'b' }).observe(host, {childList:true})
      new MutationObserver(() => log.push('rename')).observe(first, {attributes:true})
      const absent = child.matches('[slot="a"]')
      child.slot = 'a'
      host.append(child)
      queueMicrotask(() => log.push('queued'))
      ;[absent,child.matches('[slot="a"]'),child.assignedSlot === first].join()
    `), 'false,true,true')
    assert.equal(await result(page, 'log.join()'), 'insert,first,queued,rename,first,duplicate')
    assert.equal(await result(page, `
      const assigned = child.assignedSlot === duplicate
      child.removeAttribute('slot')
      ;[assigned,child.matches('[slot]'),child.assignedSlot === null].join()
    `), 'true,false,true')
  })

  test(backend + ' parses declarative shadow trees and permits a single matching reattachment', async t => {
    const page = await engine.openPage(`<div><template shadowrootmode="open"><style>button{width:91px}</style>
      <button>Choose</button><slot></slot></template><span>light</span></div>
      <section><template shadowrootmode="closed"><b>secret</b></template></section>`, 420)
    t.after(page.close)
    assert.ok(page.frame.boxes.some(b => b.node.tag === 'button' && b.width === 91))
    assert.equal(await result(page, `
      const host = document.querySelector('div'), root = host.shadowRoot
      const child = root.querySelector('slot').assignedElements()[0]
      const values = [document.querySelector('button') === null, child === host.firstChild,
        document.querySelector('section').shadowRoot === null, host.attachShadow({mode:'open'}) === root, root.childNodes.length]
      try { host.attachShadow({mode:'open'}) } catch (e) { values.push(e.name) }
      host.innerHTML = '<template shadowrootmode="open"><p>kept</p></template>'
      ;[...values, host.firstChild.localName].join('/')
    `), 'true/true/true/true/0/NotSupportedError/template')
  })

  test(backend + ' imports custom elements before property binding but keeps template clones inert', async t => {
    const page = await engine.openPage('<template id="source"><x-chip></x-chip></template><main></main>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const log = []
      class Chip extends HTMLElement {
        constructor() { super(); log.push('new') }
        set data(label) { this.textContent = label }
        connectedCallback() { log.push('connected') }
      }
      customElements.define('x-chip', Chip)
      const template = document.createElement('template'), div = document.createElement('div')
      template.innerHTML = div.innerHTML = '<x-chip></x-chip>'
      const copy = template.content.cloneNode(true), clone = div.cloneNode(true)
      const imported = document.importNode(source.content, true), chip = imported.firstChild
      chip.data = 'Recent'
      const owner = template.content.ownerDocument
      ;[log.join('/'), owner !== document, owner === source.content.ownerDocument,
        owner.defaultView, copy.firstChild.ownerDocument === owner, copy.firstChild instanceof Chip,
        clone.firstChild instanceof Chip, chip instanceof Chip, chip.isConnected, chip.textContent].join('|')
    `), 'new/new/new|true|true||true|false|true|true|false|Recent')
    assert.equal(await result(page, `
      document.querySelector('main').append(imported)
      ;[log.join('/'),chip.isConnected,chip.ownerDocument === document,chip.textContent].join('|')
    `), 'new/new/new/connected|true|true|Recent')
    assert.ok(page.frame.drawings.some(item => 'text' in item && item.text === 'Recent'))
    assert.equal(await result(page, `
      const other = document.implementation.createHTMLDocument()
      const local = other.importNode(chip, true)
      ;[local instanceof Chip,local.ownerDocument === other,log.length].join()
    `), 'false,true,4')
  })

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

  test(backend + ' keeps a doctype distinct from the document element during parsing and adoption', async t => {
    const page = await engine.openPage('<!doctype html><p>ok</p>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const type = document.doctype, root = document.documentElement
      const parsed = new DOMParser().parseFromString('<!DOCTYPE html PUBLIC "a" "b"><title>ok</title>','text/html')
      ;[type.name,type.nodeType===Node.DOCUMENT_TYPE_NODE,type===document.firstChild,type.nextSibling===root,
        root.previousSibling===type,document.childNodes.length,document.children.length,
        parsed.doctype.publicId,parsed.doctype.systemId,parsed.doctype.ownerDocument===parsed].join()
    `), 'html,true,true,true,true,2,1,a,b,true')
    assert.equal(await result(page, `
      const impl = document.implementation, other = impl.createDocumentType('note', 'a', 'b')
      const xml = impl.createDocument(null, 'note', other), copy = other.cloneNode()
      const checks = [xml.firstChild === other, other.nextSibling === xml.documentElement,
        other.ownerDocument === xml, copy.isEqualNode(other)]
      other.remove()
      try { impl.createDocumentType('bad name','','') } catch(e) { checks.push(e.name) }
      try { document.body.append(copy) } catch(e) { checks.push(e.name) }
      ;[...checks,xml.doctype===null,other.parentNode===null,other.ownerDocument===xml].join()
    `), 'true,true,true,true,InvalidCharacterError,HierarchyRequestError,true,true,true')
  })

  test(backend + ' clones document ownership and nested XML node types without activating the copy', async t => {
    const page = await engine.openPage('<!doctype html><title>original</title><p>text</p>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const copy = document.cloneNode(true)
      copy.title = 'copy'
      ;[document.cloneNode().childNodes.length, copy instanceof Document, copy.defaultView,
        copy.doctype.name, copy.doctype.ownerDocument === copy, copy.body.ownerDocument === copy,
        copy.contentType, copy.title, document.title].join()
    `), '0,true,,html,true,true,text/html,copy,original')
    assert.equal(await result(page, `
      const xml = document.implementation.createDocument('urn:test', 'entry')
      xml.documentElement.append(xml.createProcessingInstruction('check', 'ready'), xml.createCDATASection('<text>'))
      const twin = xml.cloneNode(true), entry = twin.documentElement
      const input = document.importNode(entry, true)
      ;[twin instanceof XMLDocument, entry.firstChild.target, entry.firstChild.nodeType, entry.lastChild.nodeType,
        entry.lastChild.data, entry.ownerDocument === twin, input.firstChild.ownerDocument === document,
        input.firstChild instanceof ProcessingInstruction, input.lastChild instanceof CDATASection].join()
    `), 'true,check,7,4,<text>,true,true,true,true')
  })

  test(backend + ' preserves prolog order and namespaces across a rejected insertion and a clone', async t => {
    const page = await engine.openPage('<!--first--><!doctype html><!--last--><main></main>', 360)
    t.after(page.close)
    assert.equal(await result(page, `
      const type = document.doctype
      const xml = document.implementation.createDocument('urn:sample', 'p:Root')
      const node = xml.documentElement.cloneNode()
      let error
      try { document.replaceChildren(type) } catch (e) { error = e.name }
      ;[error,document.doctype===type,type.previousSibling.data,type.nextSibling.data,
        node.nodeName,node.localName,node.namespaceURI,node.prefix,node.ownerDocument===xml].join()
    `), 'NotSupportedError,true,first,last,p:Root,Root,urn:sample,p,true')
    assert.equal(await result(page, `
      const target = document.querySelector('main'), observer = new MutationObserver(()=>{})
      observer.observe(target, {childList:true})
      target.append('one',document.createElement('i'),'two')
      target.replaceChildren('x', 'y')
      target.replaceChildren()
      target.replaceChildren()
      observer.takeRecords().map(r=>r.addedNodes.length+'/'+r.removedNodes.length).join()
    `), '3/0,2/3,0/2')
  })

  test(backend + ' inserts a fragment as one mutation before executing scripts that move its children', async t => {
    const page = await engine.openPage('<main></main>', 320)
    t.after(page.close)
    assert.equal(await result(page, `
      const main = document.querySelector('main'), root = main.attachShadow({mode:'open'})
      const slot = root.appendChild(document.createElement('slot'))
      const script = document.body.appendChild(document.createElement('script'))
      const changes = new MutationObserver(() => {})
      changes.observe(script, {childList:true})
      const child = document.createElement('b')
      window.moveChild = () => main.append(child)
      script.append('moveChild()', child)
      const records = changes.takeRecords()
      ;[records.length,records[0].addedNodes.length,records[1].removedNodes[0] === child,
        child.parentNode === main,child.assignedSlot === slot].join()
    `), '2,2,true,true,true')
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

  test(backend + ' queues initial custom element reactions in tree order and invalidates :defined', async t => {
    const page = await engine.openPage(`<style>x-log { display:block; width:60px; height:30px }
      x-log:defined { width:160px }</style><section></section><x-log a="1" b="2"></x-log>`, 360)
    t.after(page.close)
    assert.equal(await result(page, `
      const log = [], root = document.querySelector('section').attachShadow({mode:'closed'})
      root.innerHTML = '<x-log></x-log>'
      const light = document.querySelector('x-log:not(:defined)')
      const width = light.offsetWidth
      class Log extends HTMLElement {
        static observedAttributes = ['b', 'a', 'c']
        connectedCallback() { log.push(this === light ? 'light' : 'shadow') }
        attributeChangedCallback(key, before, after, ns) {
          log.push(key + (ns === null ? after : '?'))
          if (key === 'a') { this.setAttribute('c',3); log.push('end') }
        }
      }
      customElements.define('x-log', Log)
      ;[...log,width,light.offsetWidth,root.firstChild instanceof Log,
        document.querySelectorAll('x-log:defined').length,light.matches(':defined')].join()
    `), 'shadow,a1,b2,light,c3,end,60,160,true,1,true')
    assert.equal(await result(page, `
      let caught
      window.onerror = (message,url,line,col,error) => { caught=error.name; return true }
      customElements.define('x-invalid',class extends HTMLElement { constructor() { super(); this.id = 'test' } })
      const bad = document.createElement('x-invalid')
      document.body.append(bad)
      ;[caught,bad instanceof HTMLUnknownElement,bad.matches(':defined'),bad.hasAttributes()].join()
    `), 'NotSupportedError,true,false,false')
    assert.deepEqual(page.errors, [])
  })

  test(backend + ' reflects tag-specific properties and live table indices after cloning and moving cells', async t => {
    const page = await engine.openPage(`<table><tbody><tr><td></td><td></td></tr></tbody><thead><tr><th></th></tr></thead></table>
      <progress max="50"></progress><meter min="5" max="10" low="8" high="2"></meter><time></time>`, 360)
    t.after(page.close)
    assert.equal(await result(page, `
      const table = document.querySelector('table'), row = table.tBodies[0].rows[0], cell = row.cells[1]
      const start = [row.rowIndex, row.sectionRowIndex, cell.cellIndex, cell.cloneNode() instanceof HTMLTableCellElement]
      cell.colSpan = 2000
      table.tHead.rows[0].prepend(cell)
      const time = document.querySelector('time')
      time.dateTime = '2026-08-01'
      ;[...start,cell.colSpan,cell.cellIndex,time.getAttribute('datetime'),time instanceof HTMLTimeElement].join()
    `), '1,0,1,true,1000,0,2026-08-01,true')
    assert.equal(await result(page, `
      const p = document.querySelector('progress'), m = document.querySelector('meter'), initial = p.position
      p.value = 24; p.max = 0; m.value = 20
      ;[initial,p.max,p.position,m.value,m.high,m.optimum].join()
    `), '-1,50,0.48,10,8,7.5')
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

  test(backend + ' form properties follow named controls, owners and live radio groups', async t => {
    const page = await engine.openPage(`<input name="mode" type="hidden" form="order"><form id="order">
      <input name="size" type="radio" value="S" checked><input name="size" type="radio" value="M">
      <input name="submit" type="button"><input name="skip" type="image"></form>`, 400)
    t.after(page.close)
    assert.equal(await result(page, `
      const form = document.forms.order, fields = form.elements, group = form.size, mode = form[0]
      form.mode.value = '8'
      group.value = 'M'
      ;[fields === form.elements, fields instanceof HTMLFormControlsCollection,
        fields.namedItem('size') instanceof RadioNodeList, group.value, mode.getAttribute('value'),
        form.length, form.submit === fields[3], form.skip, new URLSearchParams(new FormData(form))].join('/')
    `), 'true/true/true/M/8/4/true//mode=8&size=M')
    assert.equal(await result(page, `
      mode.name = 'other'
      const past = form.mode === mode && fields.namedItem('mode') === null
      mode.removeAttribute('form')
      group[0].remove()
      ;[past, form.mode, group.length, form.size === group[0], fields.length].join('/')
    `), 'true//1/true/2')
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

test('PromiseRejectionEvent preserves script identities and cancellation through window dispatch', async t => {
  const page = await openPage('', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const promise = Promise.resolve(1), reason = new Error('test'), seen = []
    window.onunhandledrejection = e => {
      seen.push(e instanceof Event, e.promise === promise, e.reason === reason)
      e.preventDefault()
    }
    const event = new PromiseRejectionEvent('unhandledrejection', { promise, reason, cancelable: true })
    const accepted = window.dispatchEvent(event)
    try { new PromiseRejectionEvent('rejectionhandled', {promise: 0}) } catch (e) { seen.push(e.name) }
    seen.concat(accepted).join('/')
  `), 'true/true/true/TypeError/false')
})

test('a page Promise polyfill cannot recursively intercept host microtask delivery', async t => {
  const page = await openPage(`<script>
    const then = Promise.prototype.then
    Promise.prototype.then = function(...args) {
      queueMicrotask(() => { document.title += 'wrapped' })
      return then.apply(this, args)
    }
    Promise.prototype.constructor = { get [Symbol.species]() {
      queueMicrotask(() => { document.title += 'species' })
      return Promise
    } }
    queueMicrotask(() => { document.title += 'task' })
  </script>`, 420)
  t.after(page.close)
  assert.equal(page.doc.title, 'task')
  assert.deepEqual(page.errors, [])
})

test('URL query iterators follow live mutations and retain control characters through the bridge', async t => {
  const page = await openPage('', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    const url = new URL('https://example.test/?a=1&b=2&c=3&c=4')
    const query = url.searchParams, seen = []
    query.forEach((v, k) => { seen.push(v); query.delete('b') })
    const it = query.values()
    it.next()
    query.delete('c', '3')
    const next = it.next().value
    url.search = '?x=9&y=8&z=7'
    ;[seen.join(''), next, it.next().value, query.has('x', '0'), query === url.searchParams].join('/')
  `), '134/4/7/false/true')
  assert.equal(await result(page, `
    url.username = 'a\\0b'
    const params = new URLSearchParams('\\uFEFFx=b\\0c')
    ;[url.username, String(params), new DOMException('x', 'NetworkError').code === DOMException.NETWORK_ERR].join('/')
  `), 'a%00b/%EF%BB%BFx=b%00c/true')
})

test('request form decoding preserves leading question marks and rejects forbidden methods', async t => {
  const page = await openPage(`<script>
    const data = new Request('about:blank', { method:'PATCH', body:'?q=a+b&k=2',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' } })
    let invalid
    try { new Request('about:blank', { method:'tRaCe' }) } catch (e) { invalid = e.name }
    data.formData().then(form => document.title = [form.get('?q'), invalid, data.bodyUsed].join('/'))
  </script>`, 320)
  t.after(page.close)
  assert.deepEqual(page.errors, [])
  assert.equal(page.doc.title, 'a b/TypeError/true')
})

test('reflected attribute URLs keep working when a page replaces the URL constructor', async t => {
  const page = await openPage('<a href="https://demo.example/a?old=1"></a><img src="https://example.com/icon.png">', 320)
  t.after(page.close)
  assert.equal(await result(page, `
    window.URL = function () { throw Error('polyfill') }
    const link = document.querySelector('a')
    link.pathname = '/new page'
    link.search = 'page=2'
    ;[link.protocol, link.host, link.href, document.querySelector('img').src].join('|')
  `), 'https:|demo.example|https://demo.example/new%20page?page=2|https://example.com/icon.png')
})

test('document.all keeps its identity and legacy truthiness through aliases and function calls', async t => {
  const page = await openPage('<div id=found></div>', 320)
  t.after(page.close)
  await page.evaluate(`
    const all = document.all, test = value => value ? 'legacy' : 'modern'
    ;[test(all), Boolean(all), typeof all, all == null, all == undefined, all === undefined,
      all === document.all, (all ?? 0) === all, all('found') === found, !!document.forms, !!{}].join()
  `)
  assert.equal(page.messages.at(-1)?.message, 'modern,false,undefined,true,true,false,true,true,true,true,true')
  await page.evaluate(`
    const other = found.cloneNode()
    document.body.append(other)
    const both = all.found
    other.id = "4294967295"
    ;[both instanceof HTMLCollection, both.length, all.item(4294967295) === other, all.item()].join()
  `)
  assert.equal(page.messages.at(-1)?.message, 'true,1,true,')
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

test('offsets start at the positioned padding edge and follow layout changes', async t => {
  const page = await openPage(`<style>
    main { position:relative; margin:18px; border:3px solid black; padding:7px }
    article { padding:4px } button { height:30px; width:60px }
  </style><main><article><button>go</button></article></main><script>
    const button = document.querySelector('button')
    const offsets = () => [button.offsetParent?.localName,button.offsetLeft,button.offsetTop].join('/')
  </script>`, 400, { height: 80 })
  t.after(page.close)
  assert.equal(await result(page, 'offsets()'), 'main/11/11')
  page.setScroll!(10)
  assert.equal(await result(page, 'offsets()'), 'main/11/11')
  assert.equal(await result(page, "button.parentElement.style.position = 'relative'; offsets()"), 'article/4/4')
  assert.equal(await result(page, "button.style.display = 'none'; offsets()"), '/0/0')
  assert.deepEqual(page.errors, [])
})

test('hidden elements still have geometry for lazy loading without painting or blocking input', async t => {
  const page = await openPage(`<style>
    section { visibility:hidden; width:120px; height:60px; background:red }
    button { width:50px; height:20px } #show { visibility:visible }
  </style><section id="card"><button>hide</button><button id="show">show</button></section>
  <div style="display:none" id="missing"></div>
  <script>
    const seen = [], observer = new IntersectionObserver(entries => {
      for (const entry of entries) seen.push([entry.target.id, entry.isIntersecting, entry.boundingClientRect.width])
    })
    observer.observe(document.getElementById('card'))
    observer.observe(document.getElementById('missing'))
  </script>`, 320, { height: 200 })
  t.after(page.close)
  await delay(20)
  assert.equal(await result(page, "seen.join(';')"), 'card,true,120;missing,false,0')
  assert.equal(page.hitTest(5, 5), undefined)
  assert.ok(!page.frame.drawings.some(x => 'text' in x ? x.text === 'hide' : x.node.attrs.id === 'card'))
  const visible = page.frame.targets.find(b => b.node.attrs.id === 'show')!
  assert.equal(page.hitTest(visible.x + 1, visible.y + 1)?.attrs.id, 'show')
  assert.deepEqual(page.errors, [])
})

test('intersection margins apply at each clip, while ratios and thresholds stay distinct', async t => {
  const page = await openPage(`
    <style>body{margin:0}main{height:100px;width:120px;overflow:hidden}div{height:100px}article{height:50px}</style>
    <main id="clip"><div></div><article id="target"></article></main>
    <script>
      const log = []
      const observer = new IntersectionObserver(([entry]) => log.push([entry.isIntersecting, entry.intersectionRatio]), {
        scrollMargin:'10px', threshold: [1, .5], rootMargin:''
      })
      observer.observe(target, null)
    </script>`, 320, { height: 180 })
  t.after(page.close)
  await delay(25)
  assert.equal(await result(page, `
    const failures = []
    for (const options of [{ root:0 }, { scrollMargin:'2em' }, { threshold:-1 }]) {
      try { new IntersectionObserver(()=>{}, options) } catch (error) { failures.push(error.name) }
    }
    ;[log,observer.thresholds,Object.isFrozen(observer.thresholds),observer.scrollMargin,
      new IntersectionObserver(()=>{}, { rootMargin: '1in -1.3px' }).rootMargin,failures].join()
  `), 'false,0.2,0.5,1,true,10px 10px 10px 10px,96px -2px 96px -2px,TypeError,SyntaxError,RangeError')
  await result(page, 'clip.scrollTop = 20')
  await delay(25)
  assert.equal(await result(page, 'log.join(";")'), 'false,0.2;true,0.6')
  assert.deepEqual(page.errors, [])
})

test('intersection callbacks are a document task even when page timers are full', async t => {
  const events: string[] = []
  const engine = createEngine({ trace(step) { if (step.phase === 'task') events.push(step.event!) } })
  const page = await engine.openPage(`<div style="height:10px"></div><script>
    for (let i = 0; i < 64; i++) setTimeout(() => {}, 60000)
    const box = document.querySelector('div'), order = []
    new IntersectionObserver(([entry]) => {
      order.push(entry.isIntersecting)
      Promise.resolve().then(() => order.push('promise'))
    }).observe(box)
    new IntersectionObserver(() => order.push('next')).observe(box)
    order.push('script')
  </script>`, 200, { height: 100 })
  t.after(page.close)
  await delay(25)
  assert.equal(await result(page, "order.join(',')"), 'script,true,promise,next')
  assert.equal(events.filter(e => e === 'intersections').length, 1)
  assert.deepEqual(page.errors, [])
})

test('media queries subscribe on the first change listener and use the current size on resubscription', async t => {
  const page = await openPage('<body></body>', 640)
  t.after(page.close)
  await result(page, `
    const mq = matchMedia('(max-width:500px)'), mediaLog = []
    const record = e => mediaLog.push([e instanceof MediaQueryListEvent, e.matches, e.media === mq.media].join('/'))
    mq.onchange = record
    mq.addEventListener('change', () => mediaLog.push('once'), { once: true })
  `)
  page.resize(480)
  await result(page, 'mq.onchange = null')
  page.resize(640)
  await result(page, 'mq.addListener(record)')
  page.resize(450)
  await result(page, 'mq.removeListener(record)')
  page.resize(620)
  assert.equal(await result(page, 'mediaLog.join()'), 'true/true/true,once,true/true/true')
  assert.deepEqual(page.errors, [])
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

test('a secure page can inspect its uncontrolled service worker state without installing scripts', async t => {
  const requested: string[] = []
  const engine = createEngine({
    loadDocument: async (address, signal) => ({
      address, signal, userAgent: 'test', html: `<script>
        const sw = navigator.serviceWorker
        if (sw) {
          const failure = promise => promise.catch(e => e.name)
          Promise.all([sw.getRegistration(), sw.getRegistrations(),
            failure(sw.getRegistration('https://other.example.com/')), failure(sw.register('/worker.js'))
          ]).then(([here, all, foreign, installation]) => {
            document.title = [sw === navigator.serviceWorker, sw instanceof ServiceWorkerContainer,
              sw.controller === null, sw.ready === sw.ready, here === undefined, all.length, foreign, installation].join()
          })
        } else document.title = String('serviceWorker' in navigator)
      </script>`,
      async text(src) { requested.push(src); return '' }, async pictures() { return new Map() },
    }),
  })
  for (const protocol of ['http:', 'https:']) {
    const page = await engine.openURL(protocol + '//example.test/', 420, 300, new AbortController().signal)
    t.after(page.close)
    assert.deepEqual(page.errors, [])
    assert.equal(page.doc.title, protocol === 'https:' ? 'true,true,true,true,true,0,SecurityError,NotSupportedError' : 'false')
  }
  assert.deepEqual(requested, [])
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

for (const [backend, createDocument] of [['native', undefined], ['jsdom', createJsdomDocument]] as const) {
  test(backend + ' keeps file metadata, list identity and form entries without exposing file paths', async t => {
    const page = await createEngine({ createDocument }).openPage('<form><input id="up" name="upload" type="file" multiple></form>', 300)
    t.after(page.close)
    assert.equal(await result(page, `
      const dt = new DataTransfer(), first = new File(['xyz'], 'one.txt', {type:'text/plain'})
      const item = dt.items.add(first)
      dt.items.add(new File([], 'two.txt'))
      dt.setData('TEXT', 'hello')
      const types = dt.types
      up.files = dt.files
      const snapshot = structuredClone({files:up.files, first})
      const data = new FormData(up.form)
      const errors = []
      for (const action of [() => up.value='local.txt', () => dt.items.add('no','text/plain')]) {
        try { action() } catch (e) { errors.push(e.name) }
      }
      const tag = Object.getOwnPropertyDescriptor(DataTransferItemList.prototype, Symbol.toStringTag)
      const results = [tag.configurable, tag.enumerable, types === dt.types, Object.isFrozen(types),
        up.files === dt.files, up.value, errors, types, dt.getData('text'), data.getAll('upload').map(f=>f.name)]
      dt.items.remove(0)
      dt.clearData()
      results.push(dt.files.length, item.getAsFile(), snapshot.files instanceof FileList, snapshot.files.length,
        snapshot.first === snapshot.files.item(0), snapshot.first !== first, snapshot.first.size)
      up.value = ''
      results.push(up.files.length, dt.files.length)
      up.type = 'text'
      results.push(up.files === null, up.value)
      results.join('|')
    `), 'true|false|true|true|true|C:\\fakepath\\one.txt|InvalidStateError,NotSupportedError|text/plain,Files|hello|one.txt,two.txt|1||true|2|true|true|3|0|1|true|')
  })
}
