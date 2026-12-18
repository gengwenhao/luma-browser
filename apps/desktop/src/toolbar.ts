import { Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { contains, drawTextField, font, type Selection } from '@luma/engine'

export const barHeight = 54
const icons = {
  back: 'M13 4L5 12l8 8 M5 12h15',
  forward: 'M11 4l8 8-8 8 M19 12H4',
  reload: 'M20 5v6h-6 M20 11a8 8 0 1 0-1.8 6',
  home: 'M3 10L12 3l9 7v10H15v-6H9v6H3Z',
}
export type Action = keyof typeof icons
const actions = Object.keys(icons) as Action[]
const rect = (index: number) => ({ x: 10 + index * 36, y: 10, width: 34, height: 34 })

export function commandAt(x: number, y: number) {
  return actions.find((_, index) => contains(rect(index), x, y))
}

function addressWidth(width: number) {
  return width - 162 - (width > 485 ? 120 : 16)
}

export function inAddress(width: number, x: number, y: number) {
  const span = addressWidth(width)
  return span > 65 && contains({ x: 162, y: 10, width: span, height: 33 }, x, y)
}

export function toolbar(ctx: SKRSContext2D, width: number, address: string, hover: Action | undefined,
  enabled: (action: Action) => boolean, editing?: Selection, loading = false) {
  ctx.save()
  ctx.fillStyle = '#f6f8f9'
  ctx.fillRect(0, 0, width, barHeight)
  ctx.fillStyle = '#dce2e6'
  ctx.fillRect(0, barHeight - 1, width, 1)
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  actions.forEach((action, i) => {
    const { x, y } = rect(i)
    ctx.save()
    if (hover === action && enabled(action)) {
      ctx.fillStyle = '#e1e8eb'
      ctx.beginPath()
      ctx.roundRect(x, y, 34, 34, 8)
      ctx.fill()
    }
    ctx.translate(x + 7, y + 7)
    ctx.scale(20 / 24, 20 / 24)
    ctx.lineWidth = 1.9
    ctx.strokeStyle = enabled(action) ? '#32414a' : '#afb9c0'
    ctx.stroke(new Path2D(icons[action]))
    ctx.restore()
  })

  const available = addressWidth(width)
  ctx.textBaseline = 'middle'
  if (available > 65) {
    ctx.fillStyle = editing ? 'white' : '#e9eef0'
    ctx.beginPath()
    ctx.roundRect(162, 10, available, 33, 16)
    ctx.fill()
    if (editing) {
      ctx.strokeStyle = '#368888'
      ctx.lineWidth = 1.5
      ctx.stroke()
    }
    ctx.save()
    ctx.clip()
    ctx.translate(181, 26.5)
    ctx.strokeStyle = '#667e87'
    ctx.lineWidth = 1.25
    ctx.beginPath()
    ctx.arc(0, 0, 7, 0, Math.PI * 2)
    ctx.ellipse(0, 0, 3, 7, 0, 0, Math.PI * 2)
    ctx.moveTo(-7, 0)
    ctx.lineTo(7, 0)
    ctx.stroke()
    ctx.font = font(13)
    drawTextField(ctx, editing?.text ?? address, 16, 0, available - 49, editing, '输入网址')
    ctx.restore()
  }
  if (loading) {
    ctx.fillStyle = '#19877e'
    ctx.fillRect(0, barHeight - 3, width, 3)
  }
  if (width > 485) {
    ctx.translate(width - 87, 27)
    ctx.fillStyle = '#164e50'
    ctx.font = font(17, '700')
    ctx.fillText('Luma', 19, -1)
    ctx.fillStyle = '#efa458'
    ctx.beginPath()
    ctx.arc(0, -3, 7, Math.PI, 2 * Math.PI)
    ctx.fill()
    ctx.strokeStyle = '#187771'
    ctx.lineWidth = 2.5
    ctx.stroke(new Path2D('M-9 1Q-5 -1 0 1T9 1 M-7 6Q-4 5 0 6T7 6'))
  }
  ctx.restore()
}
