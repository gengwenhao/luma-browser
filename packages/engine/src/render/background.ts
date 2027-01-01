import { createCanvas, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas'
import { list } from 'postcss'
import type { Box, ImageLayer, Rect } from './frame.ts'
import { px, words } from './style.ts'

// Percentage positions apply to the space left after sizing, including negative
// space when a cover image extends beyond the edge of its box.
export function imageRect(area: Rect, { image, size = 'auto', position = '0% 0%' }: { image: Image | Canvas; size?: string; position?: string }) {
  let { width, height } = image
  if (size === 'cover' || size === 'contain' || size === 'scale-down') {
    const sx = area.width / width, sy = area.height / height
    const scale = size === 'cover' ? Math.max(sx, sy) : Math.min(sx, sy, size === 'scale-down' ? 1 : Infinity)
    width *= scale
    height *= scale
  } else {
    const [w, h] = words(size)
    const ratio = width / height
    width = px(w, width, area.width)
    height = px(h, width / ratio, area.height)
    if (w === 'auto') width = height * ratio
  }
  let [x, y] = words(position)
  if (x === 'top' || x === 'bottom' || y === 'left' || y === 'right') [x, y] = [y, x]
  const offset = (value: string | undefined, space: number) =>
    !value || value === 'center' ? space / 2 : value === 'right' || value === 'bottom' ? space : px(value, 0, space)
  return { x: area.x + offset(x, area.width - width), y: area.y + offset(y, area.height - height), width, height }
}

const tinted = new WeakMap<Image, { color: string; canvas: Canvas }>()

// Color an alpha mask in isolation so it cannot erase previously painted siblings.
export function drawLayer(ctx: SKRSContext2D, box: Box, layer: ImageLayer, color?: string) {
  const { image } = layer
  const { x, y, width, height } = imageRect(box, layer)
  if (width <= 0 || height <= 0) return
  let source: Image | Canvas = image
  if (color) {
    let cached = tinted.get(image)
    if (cached?.color !== color) {
      const canvas = createCanvas(image.width, image.height)
      const mask = canvas.getContext('2d')
      mask.drawImage(image, 0, 0)
      mask.globalCompositeOperation = 'source-in'
      mask.fillStyle = color
      mask.fillRect(0, 0, image.width, image.height)
      tinted.set(image, cached = { color, canvas })
    }
    source = cached.canvas
  }
  ctx.save()
  ctx.clip()
  ctx.drawImage(source, x, y, width, height)
  ctx.restore()
}

// CSS angles point clockwise from up. Canvas expects the endpoints of the gradient line.
function gradient(ctx: SKRSContext2D, source: string, x: number, y: number, w: number, h: number) {
  const parts = list.comma(source)
  const angle = /^(-?[\d.]+)deg$/.exec(parts[0] ?? '')
  const side = ['to top', 'to right', 'to bottom', 'to left'].indexOf(parts[0] ?? '')
  if (angle || side >= 0) parts.shift()
  const rad = (side >= 0 ? side * 90 : Number(angle?.[1] ?? 180)) * Math.PI / 180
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

// Sample only the already-painted border box, in device pixels. Mirrored
// copies keep the blur opaque at its edges. Large radii need fewer samples.
export function drawBackdrop(ctx: SKRSContext2D, box: Box, radius: number) {
  const { a, d, e, f } = ctx.getTransform()
  const left = Math.max(0, box.x * a + e), top = Math.max(0, box.y * d + f)
  const width = Math.min(ctx.canvas.width, (box.x + box.width) * a + e) - left
  const height = Math.min(ctx.canvas.height, (box.y + box.height) * d + f) - top
  if (!(width > 0 && height > 0)) return
  const scale = Math.min(1, 6 / (radius * a), 1024 / width, 1024 / height, 512 / Math.sqrt(width * height))
  const w = Math.ceil(width * scale), h = Math.ceil(height * scale)
  const tile = createCanvas(2 * w, 2 * h)
  const sample = tile.getContext('2d')
  for (const x of [1, -1]) for (const y of [1, -1]) {
    sample.setTransform(x, 0, 0, y, x < 0 ? 2 * w : 0, y < 0 ? 2 * h : 0)
    sample.drawImage(ctx.canvas, left, top, width, height, 0, 0, w, h)
  }
  const target = createCanvas(w, h).getContext('2d')
  const pattern = target.createPattern(tile, 'repeat')
  if (!pattern) return
  const sigma = radius * a * scale
  const pad = Math.ceil(3 * sigma)
  target.fillStyle = pattern
  target.filter = 'blur(' + sigma + 'px)'
  target.fillRect(-pad, -pad, w + 2 * pad, h + 2 * pad)
  ctx.save()
  ctx.clip()
  ctx.resetTransform()
  ctx.drawImage(target.canvas, left, top, width, height)
  ctx.restore()
}

// Mask a stacking context in isolation. A transparent stop must expose earlier
// siblings, not erase them. Cap the backing surface independently of CSS sizes.
export function drawGradientMask(ctx: SKRSContext2D, box: Box, source: string, paint: (target: SKRSContext2D) => void) {
  const { x, y, width, height } = box
  const value = /^linear-gradient\((.*)\)$/s.exec(source)
  if (!value || width <= 0 || height <= 0) return
  const scale = Math.min(1, 2048 / width, 2048 / height, 1024 / Math.sqrt(width * height))
  const canvas = createCanvas(Math.ceil(width * scale), Math.ceil(height * scale))
  const target = canvas.getContext('2d')
  target.scale(canvas.width / width, canvas.height / height)
  target.translate(-x, -y)
  let mask
  try { mask = gradient(target, value[1]!, x, y, width, height) } catch { return }
  if (!mask) return
  paint(target)
  target.globalCompositeOperation = 'destination-in'
  target.fillStyle = mask
  target.fillRect(x, y, width, height)
  ctx.drawImage(canvas, x, y, width, height)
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
      const insetRadius = (r: number) => Math.max(0, r - top)
      ctx.roundRect(x + left, y + top, w, h, Array.isArray(radius) ? radius.map(insetRadius) : insetRadius(radius))
      ctx.fillStyle = 'transparent'
      ctx.fillStyle = paint
      ctx.fill()
    } catch { /* Invalid color stops do not affect other layers. */ }
  }
  ctx.beginPath()
  ctx.roundRect(x, y, width, height, radius)
}
