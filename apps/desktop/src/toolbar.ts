import { Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { contains, drawTextField, font, type Selection } from '@luma/engine'
import { startPage } from './library.ts'

export const barHeight = 50
const icons = {
  back: new Path2D('M20 12H4m7-7-7 7 7 7'),
  forward: new Path2D('M4 12h16m-7-7 7 7-7 7'),
  reload: new Path2D('M20 4v6h-6 M19.7 9.8A8 8 0 1 0 19 16'),
  home: new Path2D('M3 11 11 4Q12 3 13 4L21 11M5 10v9q0 2 2 2h3v-7h4v7h3q2 0 2-2v-9'),
}
const stop = new Path2D('M6 6l12 12M18 6 6 18')
const globe = new Path2D('M21 12a9 9 0 1 0-18 0 9 9 0 0 0 18 0M3 12h18M12 3q-8 9 0 18 8-9 0-18Z')
export type Action = keyof typeof icons
const actions = Object.keys(icons) as Action[]
const labels = { back: '后退', forward: '前进', reload: '重新加载', home: '主页' }

function button(index: number) {
  return { x: 10 + index * 36, y: 8, width: 34, height: 34 }
}

function addressBox(width: number) {
  const x = width < 340 ? 122 : 162
  return { x, y: 7, width: width - x - 12, height: 36 }
}

function visible(width: number) {
  return width < 340 ? actions.slice(0, 3) : actions
}

export function commandAt(width: number, x: number, y: number) {
  if (y < 0 || y >= barHeight) return
  return visible(width).find((_, index) => contains(button(index), x, y))
}

export function inAddress(width: number, x: number, y: number) {
  const box = addressBox(width)
  return box.width > 32 && contains(box, x, y)
}

export function toolbar(ctx: SKRSContext2D, width: number, address: string, hover: Action | undefined,
  enabled: (action: Action) => boolean, editing?: Selection, loading = false) {
  ctx.save()
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, width, barHeight)
  ctx.fillStyle = '#dee3ee'
  ctx.fillRect(0, barHeight - 1, width, 1)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.textBaseline = 'middle'
  const buttons = visible(width)
  buttons.forEach((action, i) => {
    const { x, y } = button(i)
    ctx.save()
    if (hover === action) {
      ctx.fillStyle = '#eef1f8'
      ctx.beginPath()
      ctx.roundRect(x, y, 34, 34, 10)
      ctx.fill()
    }
    ctx.translate(x + 7, y + 7)
    ctx.scale(20 / 24, 20 / 24)
    ctx.lineWidth = 1.95
    ctx.strokeStyle = enabled(action) ? '#34405b' : '#b4bbcb'
    ctx.stroke(action === 'reload' && loading ? stop : icons[action])
    ctx.restore()
  })

  const { x, y, width: span, height } = addressBox(width)
  if (span > 32) {
    ctx.save()
    ctx.beginPath()
    ctx.roundRect(x, y, span, height, 12)
    ctx.fillStyle = editing ? '#fff' : '#f1f4f9'
    ctx.fill()
    if (editing) {
      ctx.strokeStyle = '#6474ee'
      ctx.lineWidth = 1.6
      ctx.stroke()
    }
    ctx.clip()
    ctx.translate(x, y + height / 2)
    ctx.save()
    ctx.translate(11, -9)
    ctx.scale(0.75, 0.75)
    ctx.strokeStyle = editing ? '#4f5fda' : '#67728c'
    ctx.lineWidth = 1.8
    ctx.stroke(globe)
    ctx.restore()
    const hint = !editing && span >= 310
    if (hint) {
      ctx.font = font(12, '500')
      ctx.fillStyle = '#68758f'
      ctx.fillText(process.platform === 'darwin' ? '⌘ L' : 'Ctrl L', span - 42, 0)
    }
    ctx.font = font(14)
    const value = editing?.text ?? (address === startPage ? '' : address)
    drawTextField(ctx, value, 37, 0, span - (hint ? 92 : 50), editing, '输入网址或用百度搜索')
    ctx.restore()
  }

  if (loading) {
    const light = ctx.createLinearGradient(0, 0, width, 0)
    light.addColorStop(0, '#31c7f5')
    light.addColorStop(0.5, '#4267ff')
    light.addColorStop(1, '#af7aff')
    ctx.fillStyle = light
    ctx.fillRect(0, barHeight - 2, width, 2)
  }
  if (hover) {
    const index = buttons.indexOf(hover)
    if (index >= 0) {
      const label = loading && hover === 'reload' ? '停止加载' : labels[hover]
      ctx.font = font(12)
      const w = ctx.measureText(label).width + 20
      const left = Math.min(width - w - 6, Math.max(6, button(index).x + 17 - w / 2))
      ctx.fillStyle = '#202942'
      ctx.beginPath()
      ctx.roundRect(left, barHeight + 2, w, 26, 7)
      ctx.fill()
      ctx.fillStyle = 'white'
      ctx.fillText(label, left + 10, barHeight + 15)
    }
  }
  ctx.restore()
}

export function statusNotice(ctx: SKRSContext2D, message: string, loading: boolean, width: number, height: number) {
  ctx.save()
  ctx.font = font(13, '500')
  ctx.textBaseline = 'middle'
  const w = Math.min(ctx.measureText(message).width + 44, width - 24)
  ctx.translate(12, height - 46)
  ctx.beginPath()
  ctx.roundRect(0, 0, w, 34, 11)
  ctx.fillStyle = '#202942'
  ctx.fill()
  ctx.clip()
  ctx.fillStyle = loading ? '#81cdff' : '#ffbf83'
  ctx.beginPath()
  ctx.arc(16, 17, 4, 0, Math.PI * 2)
  ctx.fill()
  ctx.fillStyle = 'white'
  ctx.fillText(message, 29, 17)
  ctx.restore()
}
