import type { SKRSContext2D } from '@napi-rs/canvas'
import { contains, font } from '@luma/engine'
import type { Browser } from './browser.ts'
import { mark } from './mark.ts'

export const tabHeight = 40
export type TabHit = { tab: Browser; action: 'select' | 'new' | 'close' | 'previous' | 'next' | 'menu' }
export type TabStrip = ReturnType<typeof tabStrip>

export function sameHit(a?: TabHit, b?: TabHit) {
  return a?.tab === b?.tab && a?.action === b?.action
}

// Keep the selected tab in view when the strip is too narrow for every title.
export function tabStrip(tabs: Browser[], active: Browser, hover?: TabHit, incognito = false) {
  const menu = { x: active.width - 40, y: 4, width: 36, height: 36 }
  const right = active.width >= 360 || tabs.length * 104 <= menu.x - 56 ? menu.x : active.width
  const overflow = tabs.length * 104 > right - 56
  const space = Math.max(1, right - (overflow ? 126 : 56))
  const count = Math.min(tabs.length, Math.max(1, Math.floor(space / 104)))
  const first = Math.min(tabs.length - count, Math.max(0, tabs.indexOf(active) - Math.floor(count / 2)))
  const width = Math.min(236, Math.floor(space / count))
  const visible = tabs.slice(first, first + count)
  const add = { x: 14 + count * width, y: 8, width: 30, height: 28 }
  const previous = { x: right - 70, y: 8, width: 30, height: 28 }
  const next = { ...previous, x: right - 38 }
  const items = visible.map((tab, i) => {
    const x = 10 + i * width
    return { tab, x, close: { x: x + width - 29, y: 11, width: 22, height: 22 } }
  })

  function hit(x: number, y: number): TabHit | undefined {
    if (right === menu.x && contains(menu, x, y)) return { tab: active, action: 'menu' }
    if (overflow && contains(previous, x, y)) return { tab: active, action: 'previous' }
    if (overflow && contains(next, x, y)) return { tab: active, action: 'next' }
    if (contains(add, x, y)) return { tab: active, action: 'new' }
    const item = items.find(item => contains({ x: item.x, y: 5, width, height: 35 }, x, y))
    if (!item) return
    return { tab: item.tab, action: contains(item.close, x, y) ? 'close' : 'select' }
  }

  function paint(ctx: SKRSContext2D) {
    ctx.save()
    ctx.fillStyle = incognito ? '#ddd9f5' : '#e9edf7'
    ctx.fillRect(0, 0, active.width, tabHeight)
    ctx.textBaseline = 'middle'
    ctx.lineCap = 'round'
    ctx.lineWidth = 1.5
    function symbol(x: number, type: TabHit['action'], hot: boolean) {
      ctx.save()
      ctx.translate(x, 22)
      if (hot) {
        ctx.fillStyle = '#2937701a'
        ctx.beginPath()
        ctx.roundRect(-11, -11, 22, 22, 7)
        ctx.fill()
      }
      ctx.strokeStyle = '#515c77'
      ctx.beginPath()
      if (type === 'menu') {
        ctx.fillStyle = '#384467'
        for (const offset of [-5, 0, 5]) {
          ctx.beginPath()
          ctx.arc(offset, 0, 1.55, 0, Math.PI * 2)
          ctx.fill()
        }
      } else if (type === 'next' || type === 'previous') {
        if (type === 'previous') ctx.scale(-1, 1)
        ctx.moveTo(-2, -5)
        ctx.lineTo(3, 0)
        ctx.lineTo(-2, 5)
      } else {
        if (type === 'close') ctx.rotate(Math.PI / 4)
        const r = type === 'new' ? 6 : 5
        ctx.moveTo(-r, 0)
        ctx.lineTo(r, 0)
        ctx.moveTo(0, -r)
        ctx.lineTo(0, r)
      }
      ctx.stroke()
      ctx.restore()
    }
    for (const { tab, x, close } of items) {
      const selected = tab === active
      const hot = hover?.tab === tab && (hover.action === 'select' || hover.action === 'close')
      if (selected || hot) {
        ctx.fillStyle = selected ? 'white' : '#f6f8fd'
        ctx.beginPath()
        ctx.roundRect(x, 5, width - 2, selected ? 35 : 33, selected ? [11, 11, 0, 0] : 10)
        ctx.fill()
        if (selected) {
          // Join the active tab to the navigation bar with two concave corners.
          const right = x + width - 2
          ctx.beginPath()
          ctx.moveTo(x - 7, 40)
          ctx.quadraticCurveTo(x, 40, x, 33)
          ctx.lineTo(right, 33)
          ctx.quadraticCurveTo(right, 40, right + 7, 40)
          ctx.fill()
        }
      } else {
        ctx.fillStyle = '#cbd2e1'
        if (x + width < add.x - 4) ctx.fillRect(x + width - 1, 13, 1, 18)
      }
      ctx.save()
      ctx.translate(x + 12, 13)
      if (tab.loading) {
        ctx.strokeStyle = '#5566e9'
        ctx.lineWidth = 2.25
        ctx.beginPath()
        ctx.arc(9, 9, 6, 0, Math.PI * 1.55)
        ctx.stroke()
      } else if (tab.address.startsWith('luma://')) mark(ctx, 18)
      else {
        ctx.fillStyle = '#455798'
        ctx.beginPath()
        ctx.roundRect(0, 0, 18, 18, 5)
        ctx.fill()
        ctx.fillStyle = 'white'
        ctx.font = font(12, '700')
        ctx.textAlign = 'center'
        ctx.fillText(new URL(tab.address).hostname.replace(/^www\./, '').charAt(0).toUpperCase(), 9, 9)
      }
      ctx.restore()
      ctx.save()
      ctx.beginPath()
      const right = close.x - 5
      ctx.rect(x + 38, 5, Math.max(0, right - x - 38), 34)
      ctx.clip()
      ctx.font = font(13, selected ? '500' : '400')
      const ink = selected ? '#1e2946' : '#56607a'
      const fade = ctx.createLinearGradient(right - 14, 0, right, 0)
      fade.addColorStop(0, ink)
      fade.addColorStop(1, ink + '00')
      ctx.fillStyle = fade
      ctx.fillText(tab.title || new URL(tab.address).hostname, x + 38, 22)
      ctx.restore()
      symbol(close.x + 11, 'close', hot && hover.action === 'close')
    }
    if (right === menu.x) symbol(menu.x + 18, 'menu', hover?.action === 'menu')
    symbol(add.x + 15, 'new', hover?.action === 'new')
    if (overflow) {
      symbol(previous.x + 15, 'previous', hover?.action === 'previous')
      symbol(next.x + 15, 'next', hover?.action === 'next')
    }
    ctx.restore()
  }
  return { hit, paint }
}
