import type { SKRSContext2D } from '@napi-rs/canvas'
import { list } from 'postcss'
import type { Box } from './frame.ts'

// CSS angles point clockwise from up. Canvas expects the endpoints of the gradient line.
function gradient(ctx: SKRSContext2D, source: string, x: number, y: number, w: number, h: number) {
  const parts = list.comma(source)
  const angle = /^(-?[\d.]+)deg$/.exec(parts[0] ?? '')
  if (angle) parts.shift()
  const rad = Number(angle?.[1] ?? 180) * Math.PI / 180
  if (!Number.isFinite(rad) || parts.length < 2 || parts.length > 32) return
  const dx = Math.sin(rad), dy = -Math.cos(rad)
  const half = (Math.abs(w * dx) + Math.abs(h * dy)) / 2
  const cx = x + w / 2, cy = y + h / 2
  const color = ctx.createLinearGradient(cx - half * dx, cy - half * dy, cx + half * dx, cy + half * dy)
  const stops = parts.map((part, i) => {
    const offset = /\s+(-?[\d.]+)%$/.exec(part)
    const at = offset ? Math.max(0, Math.min(1, Number(offset[1]) / 100))
      : i === 0 ? 0 : i === parts.length - 1 ? 1 : undefined
    return { at, color: offset ? part.slice(0, offset.index) : part }
  })
  let start = 0
  for (let i = 0; i < stops.length; i++) {
    const stop = stops[i]!
    if (stop.at === undefined) continue
    const from = stops[start]!.at!
    stop.at = Math.max(from, stop.at)
    if (!Number.isFinite(stop.at)) return
    for (let k = start + 1; k < i; k++) {
      color.addColorStop(from + (stop.at - from) * (k - start) / (i - start), stops[k]!.color)
    }
    color.addColorStop(stop.at, stop.color)
    start = i
  }
  return color
}

// Draw the last layer first. A padding-box layer leaves a transparent border open to the layer below.
export function fillBackground(ctx: SKRSContext2D, box: Box, background: string) {
  if (!background.includes('linear-gradient(')) {
    // Canvas keeps the previous paint when assigned a non-color shorthand such as 0 0.
    ctx.fillStyle = 'transparent'
    ctx.fillStyle = background
    ctx.fill()
    return
  }
  const { x, y, width, height, radius } = box
  for (const layer of list.comma(background).slice(0, 8).reverse()) {
    const value = layer.replace(/\s+(padding|border)-box$/, '')
    if (value === 'transparent' || value === 'none') continue
    const inset = layer.endsWith('padding-box') ? box.borders?.map(line => line?.size ?? 0) : undefined
    const [top = 0, right = 0, bottom = 0, left = 0] = inset ?? []
    const w = width - left - right, h = height - top - bottom
    if (w <= 0 || h <= 0) continue
    const linear = /^linear-gradient\((.*)\)$/s.exec(value)
    try {
      const paint = linear ? gradient(ctx, linear[1]!, x + left, y + top, w, h) : value
      if (!paint) continue
      ctx.beginPath()
      ctx.roundRect(x + left, y + top, w, h, Math.max(0, radius - top))
      ctx.fillStyle = 'transparent'
      ctx.fillStyle = paint
      ctx.fill()
    } catch { /* Invalid color stops do not affect other layers. */ }
  }
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
}
