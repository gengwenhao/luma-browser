import { createCanvas, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { checked } from '../dom/index.ts'
import type { Box, Frame } from './frame.ts'
import { fillBackground } from './background.ts'
import { px, words } from './style.ts'
import { font } from './text.ts'

export type Selection = { text: string; cursor: number; anchor?: number; selected: boolean; fieldId?: number }

export function drawTextField(ctx: SKRSContext2D, value: string, x: number, y: number, width: number,
  selection?: Selection, hint?: string, color = '#263847') {
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y - 12, Math.max(0, width), 24)
  ctx.clip()
  const caret = selection ? ctx.measureText(Array.from(value).slice(0, selection.cursor).join('')).width : 0
  const start = selection && (!selection.selected || selection.anchor) ? x - Math.max(0, caret + 2 - width) : x
  if (selection?.selected) {
    ctx.fillStyle = '#bddafa'
    const anchor = ctx.measureText(Array.from(value).slice(0, selection.anchor ?? 0).join('')).width
    ctx.fillRect(start + Math.min(anchor, caret), y - 10, Math.abs(anchor - caret), 20)
  } else if (selection) {
    ctx.fillStyle = '#2063a8'
    ctx.fillRect(start + caret, y - 9, 1.5, 18)
  }
  ctx.fillStyle = value ? color : '#82919e'
  ctx.fillText(value || hint || '', start, y)
  ctx.restore()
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
  viewport?: { top: number; bottom: number; width?: number }) {
  ctx.lang = 'zh-CN'
  ctx.textBaseline = 'middle'
  if (frame.surface) ctx.drawImage(frame.surface, 0, 0)
  if (frame.background) {
    ctx.save()
    ctx.fillStyle = frame.background
    ctx.fillRect(0, 0, viewport?.width ?? ctx.canvas.width, Math.max(frame.height, viewport?.bottom ?? ctx.canvas.height))
    ctx.restore()
  }
  for (const item of frame.drawings) {
    if (viewport && !item.fixed) {
      const half = 'text' in item ? 192 : 0
      const bottom = item.y + ('text' in item ? half : item.height)
      if (item.y - half > viewport.bottom || bottom < viewport.top) continue
    }
    ctx.save()
    if (item.fixed && viewport) ctx.translate(0, viewport.top)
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
      fillBackground(ctx, item, background)
      ctx.restore()
    }
    if (node.tag === 'svg') drawIcon(ctx, item)
    if (item.check) {
      const selected = checked(node)
      const radio = item.check === 'radio'
      const size = Math.min(width, height)
      ctx.save()
      ctx.translate(x + width / 2, y + height / 2)
      ctx.scale(size / 16, size / 16)
      ctx.beginPath()
      ctx.roundRect(-7, -7, 14, 14, radio ? 7 : 3)
      ctx.fillStyle = selected ? '#295cbd' : '#fff'
      ctx.strokeStyle = selected ? '#295cbd' : '#8391aa'
      ctx.fill()
      ctx.stroke()
      if (selected) {
        ctx.beginPath()
        ctx.fillStyle = ctx.strokeStyle = '#fff'
        if (radio) { ctx.arc(0, 0, 3, 0, Math.PI * 2); ctx.fill() }
        else {
          ctx.lineWidth = 2
          ctx.moveTo(-4, 0)
          ctx.lineTo(-1, 3)
          ctx.lineTo(4, -3)
          ctx.stroke()
        }
      }
      ctx.restore()
    }
    if (item.field) {
      const selection = editing?.fieldId === node.nodeId ? editing : undefined
      if (!item.fieldStyle && (selection || !item.borders?.some(Boolean))) {
        ctx.strokeStyle = selection ? '#295cbd' : '#a6b2c8'
        ctx.lineWidth = selection ? 2 : 1.5
        ctx.stroke()
      }
      const area = item.content
      ctx.font = item.fieldStyle?.font ?? font(16)
      const value = node.value ?? ''
      const masked = node.attrs.type?.toLowerCase() === 'password'
      const display = masked ? '•'.repeat(Array.from(value).length) : value
      drawTextField(ctx, display,
        area?.x ?? x + 12, area ? area.y + area.height / 2 : y + height / 2,
        area?.width ?? width - 24, selection,
        node.attrs.placeholder, item.fieldStyle?.color)
    }
    if (image) {
      ctx.clip()
      const area = item.content ?? item
      if (area.width && area.height) {
        const fit = item.objectFit
        if (fit === 'contain' || fit === 'cover' || fit === 'none' || fit === 'scale-down') {
          const sx = area.width / image.width, sy = area.height / image.height
          const scale = fit === 'cover' ? Math.max(sx, sy) : fit === 'none' ? 1
            : fit === 'scale-down' ? Math.min(sx, sy, 1) : Math.min(sx, sy)
          const w = image.width * scale, h = image.height * scale
          const clip = new Path2D()
          clip.rect(area.x, area.y, area.width, area.height)
          ctx.save()
          ctx.clip(clip)
          ctx.drawImage(image, area.x + (area.width - w) / 2, area.y + (area.height - h) / 2, w, h)
          ctx.restore()
        } else ctx.drawImage(image, area.x, area.y, area.width, area.height)
      }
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
