import { createCanvas, loadImage, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import type { Document } from '../dom/index.ts'
import { layout, type Box, type Images } from './layout.ts'
import { px, styleSheet, words } from './style.ts'
import { createMeasurer, font } from './text.ts'

export { contains, type Box, type Rect, type Images } from './layout.ts'
export { font }

export type Selection = { text: string; cursor: number; selected: boolean; fieldId?: number }

export function drawTextField(ctx: SKRSContext2D, value: string, x: number, y: number, width: number,
  selection?: Selection, hint?: string, color = '#263847') {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y - 12, Math.max(0, width), 24)
  ctx.clip()
  const caret = selection ? ctx.measureText(Array.from(value).slice(0, selection.cursor).join('')).width : 0
  const start = selection && !selection.selected ? x - Math.max(0, caret + 2 - width) : x
  if (selection?.selected) {
    ctx.fillStyle = '#bddafa'
    ctx.fillRect(start, y - 10, ctx.measureText(value).width, 20)
  } else if (selection) {
    ctx.fillStyle = '#2063a8'
    ctx.fillRect(start + caret, y - 9, 1.5, 18)
  }
  ctx.fillStyle = value ? color : '#82919e'
  ctx.fillText(value || hint || '', start, y)
  ctx.restore()
}

export async function decodeImages(files: Map<string, Buffer>): Promise<Images> {
  const images = new Map()
  for (const [src, data] of files) {
    try { images.set(src, await loadImage(data)) } catch { /* Use alt text for unreadable images. */ }
  }
  return images
}

export type Frame = ReturnType<typeof layout>
const baseStyles = `
  img, video { max-width: 100%; }
  span, strong, em, b, i, small, label, time, code { display: inline; }
  input { text-align: left; }
  input[type=submit] { display: inline-flex; justify-content: center; align-items: center; white-space: nowrap; background: #295cbd; color: white; text-align: center; border-radius: 8px; }
  textarea { display: inline-block; text-align: left; padding: 5px 8px; background: white; border: 1px solid #a6b2c8; }
  iframe, object, select, canvas, audio { display: none; }
`
const readingStyles = `
  * { box-sizing: content-box; }
  button, input[type=submit], input[type=search] { box-sizing: border-box; }
  body { margin: 8px; font-size: 16px; color: #202b31; }
  a { display: inline; color: #2358ad; }
  center, [align=center] { text-align: center; }
  [align=left] { text-align: left; }
  [align=right] { text-align: right; }
  center img { margin-inline: auto; }
  tr { display: flex; align-items: center; }
  td:not([width]), th:not([width]) { flex: 1; min-width: 0; }
  p { margin-block: 1em; }
  h1, h2, h3 { margin-block: .67em; font-size: 1.25em; font-weight: 700; }
  h1 { font-size: 2em; }
  h2 { font-size: 1.5em; }
  button { display: inline-block; background: #2657ad; color: white; padding: 10px; border-radius: 6px; }
`

export function createRenderer(doc: Document, images: Images, reading = false) {
  const defaults = baseStyles + (reading ? readingStyles : '')
  const sheet = styleSheet(doc.styles, defaults)
  const measure = createMeasurer()
  return (width: number, height = 0) => {
    const styles = sheet(width, height, doc.revision)
    return layout(doc.body, width, styles, images, measure, height)
  }
}

function drawIcon(ctx: SKRSContext2D, box: Box) {
  const { node, x, y, width, height, color = 'black' } = box
  const view = node.attrs.viewBox?.split(/[ ,]+/).map(Number)
  if (!view || view.length !== 4 || !view.every(Number.isFinite)) return
  const [left = 0, top = 0, w = 0, h = 0] = view
  if (w <= 0 || h <= 0) return
  ctx.save()
  ctx.clip()
  const scale = Math.min(width / w, height / h)
  ctx.translate(x + (width - w * scale) / 2, y + (height - h * scale) / 2)
  ctx.scale(scale, scale)
  ctx.translate(-left, -top)
  ctx.lineCap = 'round'
  ctx.lineJoin = 'round'
  for (const child of node.children) {
    if (typeof child === 'string' || child.tag !== 'path') continue
    const { d, fill = box.fill ?? node.attrs.fill ?? 'black', stroke = node.attrs.stroke } = child.attrs
    if (!d || d.length > 8192) continue
    try {
      const path = new Path2D(d)
      if (fill !== 'none') {
        ctx.fillStyle = fill === 'currentColor' ? color : fill
        ctx.fill(path)
      }
      if (stroke && stroke !== 'none') {
        ctx.strokeStyle = stroke === 'currentColor' ? color : stroke
        ctx.lineWidth = Number(node.attrs['stroke-width']) || 1
        ctx.stroke(path)
      }
    } catch { /* Invalid path data leaves this shape empty. */ }
  }
  ctx.restore()
}

// The native window and PNG exporter share the same drawing operations.
export function paint(ctx: SKRSContext2D, frame: Frame, hover?: number, editing?: Selection,
  viewport?: { top: number; bottom: number }) {
  ctx.lang = 'zh-CN'
  ctx.textBaseline = 'middle'
  if (frame.background) {
    ctx.save()
    ctx.fillStyle = frame.background
    ctx.fillRect(0, 0, ctx.canvas.width, Math.max(frame.height, ctx.canvas.height))
    ctx.restore()
  }
  for (const item of frame.drawings) {
    if (viewport) {
      const half = 'text' in item ? 192 : 0
      const bottom = item.y + ('text' in item ? half : item.height)
      if (item.y - half > viewport.bottom || bottom < viewport.top) continue
    }
    ctx.save()
    if (item.opacity != null) ctx.globalAlpha = item.opacity
    for (let clip = item.clip; clip; clip = clip.clip) {
      ctx.beginPath()
      ctx.roundRect(clip.x, clip.y, clip.width, clip.height, clip.radius)
      ctx.clip()
    }
    if ('text' in item) {
      ctx.letterSpacing = item.spacing
      ctx.fillStyle = item.color
      ctx.font = item.font
      ctx.fillText(item.text, item.x, item.y)
      ctx.restore()
      continue
    }
    const { x, y, width, height, radius, background, image, node } = item
    if (!width || !height) { ctx.restore(); continue }
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, radius)
    if (background) {
      ctx.save()
      if (item.shadow && item.shadow !== 'none' && !item.shadow.includes('inset')) {
        const parts = words(item.shadow)
        const offsets = parts.map(value => px(value, NaN)).filter(Number.isFinite)
        if (offsets.length >= 2 && offsets.length <= 4) {
          ctx.shadowColor = parts.find(value => /^(#|rgba?\()/.test(value)) ?? 'black'
          ctx.shadowOffsetX = offsets[0]!
          ctx.shadowOffsetY = offsets[1]!
          ctx.shadowBlur = Math.min(128, Math.max(0, offsets[2] ?? 0))
        }
      }
      ctx.fillStyle = background
      ctx.fill()
      ctx.restore()
    }
    if (node.tag === 'svg') drawIcon(ctx, item)
    if (item.field) {
      const selection = editing?.fieldId === node.nodeId ? editing : undefined
      if (!item.fieldStyle && (selection || !item.borders?.some(Boolean))) {
        ctx.strokeStyle = selection ? '#295cbd' : '#a6b2c8'
        ctx.lineWidth = selection ? 2 : 1.5
        ctx.stroke()
      }
      const area = item.content
      ctx.font = item.fieldStyle?.font ?? font(16)
      drawTextField(ctx, node.attrs.type === 'password' ? '' : node.value ?? '',
        area?.x ?? x + 12, area ? area.y + area.height / 2 : y + height / 2,
        area?.width ?? width - 24, selection, node.attrs.placeholder, item.fieldStyle?.color)
    }
    if (image) {
      ctx.clip()
      const area = item.content ?? item
      if (area.width && area.height) ctx.drawImage(image, area.x, area.y, area.width, area.height)
    }
    const lines = item.borders
    if (lines?.some(Boolean)) {
      ctx.save()
      ctx.clip()
      const first = lines[0]
      if (first && lines.every(line => line?.size === first.size && line.color === first.color)) {
        ctx.lineWidth = first.size * 2
        ctx.strokeStyle = first.color
        ctx.stroke()
      } else {
        lines.forEach((line, side) => {
          if (!line) return
          ctx.fillStyle = line.color
          const size = line.size
          if (side === 0) ctx.fillRect(x, y, width, size)
          if (side === 1) ctx.fillRect(x + width - size, y, size, height)
          if (side === 2) ctx.fillRect(x, y + height - size, width, size)
          if (side === 3) ctx.fillRect(x, y, size, height)
        })
      }
      ctx.restore()
    }
    if (node.nodeId === hover) {
      ctx.fillStyle = background ? '#ffffff25' : '#1658570d'
      ctx.fill()
    }
    ctx.restore()
  }
}

export function rasterize(frame: Frame, width: number, scale = 1) {
  const canvas = createCanvas(Math.ceil(width * scale), Math.max(1, Math.ceil(frame.height * scale)))
  const ctx = canvas.getContext('2d')
  ctx.scale(scale, scale)
  ctx.fillStyle = '#ffffff'
  ctx.fillRect(0, 0, width, frame.height)
  paint(ctx, frame)
  return canvas
}
