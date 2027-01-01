import { createCanvas, Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import { checked } from '../dom/index.ts'
import type { Frame } from './frame.ts'
import { drawBackdrop, drawGradientMask, drawLayer, fillBackground, imageRect } from './background.ts'
import { px, words } from './style.ts'
import { font } from './text.ts'
import { drawIcon } from './svg.ts'
import { canvasBitmap } from './canvas.ts'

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

// The native window and PNG exporter share the same drawing operations.
export function paint(ctx: SKRSContext2D, frame: Frame, hover?: number, editing?: Selection,
  viewport?: { top: number; bottom: number; width?: number }, maskDepth = 0) {
  ctx.lang = 'zh-CN'
  ctx.textBaseline = 'middle'
  if (frame.surface) ctx.drawImage(frame.surface, 0, 0)
  if (frame.background) {
    ctx.save()
    ctx.fillStyle = frame.background
    ctx.fillRect(0, 0, viewport?.width ?? ctx.canvas.width, Math.max(frame.height, viewport?.bottom ?? ctx.canvas.height))
    ctx.restore()
  }
  for (let i = 0; i < frame.drawings.length; i++) {
    const visual = frame.drawings[i]!
    const mask = 'node' in visual && visual.gradientMask
    const start = i
    if (mask) i += mask.count - 1
    if (viewport && !visual.fixed) {
      const half = 'text' in visual ? Math.max(192, (visual.height ?? 0) / 2) : 0
      const bottom = visual.y + ('text' in visual ? half : visual.height)
      if (visual.y - half > viewport.bottom || bottom < viewport.top) continue
    }
    if (visual.placement) {
      const [a, b, c, d] = visual.placement.matrix
      if (a * d === b * c) continue
    }
    ctx.save()
    if (visual.fixed && viewport) ctx.translate(0, viewport.top)
    if (mask && 'node' in visual) {
      if (maskDepth < 8) drawGradientMask(ctx, visual, mask.source, target => {
        const drawings = frame.drawings.slice(start, i + 1)
        drawings[0] = { ...visual, gradientMask: undefined }
        paint(target, { ...frame, background: undefined, surface: undefined, drawings }, hover, editing, undefined, maskDepth + 1)
      })
      ctx.restore()
      continue
    }
    if (visual.opacity != null) ctx.globalAlpha = visual.opacity
    for (let clip = visual.clip; clip; clip = clip.clip) {
      const previous = clip.placement && ctx.getTransform()
      if (clip.placement) ctx.transform(...clip.placement.matrix)
      const { x, y, width, height } = clip.placement?.local ?? clip
      ctx.beginPath()
      if (clip.axis === 'x') ctx.rect(x, 0, width, Math.max(frame.height, viewport?.bottom ?? ctx.canvas.height))
      else if (clip.axis === 'y') ctx.rect(0, y, viewport?.width ?? ctx.canvas.width, height)
      else ctx.roundRect(x, y, width, height, clip.radius)
      ctx.clip()
      if (previous) ctx.setTransform(previous)
    }
    let item = visual
    if (visual.placement) {
      const { local, matrix } = visual.placement
      ctx.transform(...matrix)
      item = 'text' in visual ? { ...visual, ...local, y: local.y + local.height / 2 } : { ...visual, ...local }
    }
    if ('text' in item) {
      ctx.letterSpacing = item.spacing
      ctx.fillStyle = item.color
      ctx.font = item.font
      const prefix = item.override === 'rtl' ? '\u202e' : '\u202d'
      ctx.fillText(item.override ? prefix + item.text + '\u202c' : item.text, item.x, item.y)
      ctx.restore()
      continue
    }
    const { x, y, width, height, radius, background, node } = item
    const image = node.tag === 'canvas' ? canvasBitmap(node) : item.image
    if (!width || !height) { ctx.restore(); continue }
    ctx.beginPath()
    ctx.roundRect(x, y, width, height, radius)
    if (item.backdropBlur) drawBackdrop(ctx, item, item.backdropBlur)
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
      if (item.mask) drawLayer(ctx, item, item.mask, background)
      else fillBackground(ctx, item, background)
      ctx.restore()
    }
    if (item.backgroundImage) drawLayer(ctx, item, item.backgroundImage)
    if (item.icon) drawIcon(ctx, item, item.icon)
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
          const rect = imageRect(area, { image, size: fit, position: 'center' })
          const clip = new Path2D()
          clip.rect(area.x, area.y, area.width, area.height)
          ctx.save()
          ctx.clip(clip)
          ctx.drawImage(image, rect.x, rect.y, rect.width, rect.height)
          ctx.restore()
        } else ctx.drawImage(image, area.x, area.y, area.width, area.height)
      }
    }
    const lines = item.borders
    if (lines?.some(Boolean)) {
      ctx.save()
      const first = lines.find(line => line)
      if (first && lines.every(line => !line || line.size === first.size && line.color === first.color)) {
        // The inner edge can meet the outer edge on an open side of a joined control.
        const [top = 0, right = 0, bottom = 0, left = 0] = lines.map(line => line?.size)
        const ring = new Path2D()
        ring.roundRect(x, y, width, height, radius)
        if (width > left + right && height > top + bottom) {
          const inner = [radius].flat().map(r => Math.max(0, r - first.size))
          ring.roundRect(x + left, y + top, width - left - right, height - top - bottom, inner)
        }
        ctx.fillStyle = first.color
        ctx.fill(ring, 'evenodd')
      } else {
        ctx.clip()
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
