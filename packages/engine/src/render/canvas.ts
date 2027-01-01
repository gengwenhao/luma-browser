import { createCanvas, ImageData, Path2D, type Canvas, type Image, type SKRSContext2D } from '@napi-rs/canvas'
import type { Element } from '../dom/index.ts'
import { schemeColor } from './style.ts'

type Surface = { canvas: Canvas; context: SKRSContext2D; tainted: boolean; depth: number; segments: number }
type Paint = Exclude<SKRSContext2D['fillStyle'], string>
type PaintInfo = { id: number; tainted: boolean; empty: boolean; stops: number }
const surfaces = new WeakMap<Element, Surface>()
const maxPixels = 4 * 1024 * 1024
const pathOps = new Set(['moveTo', 'lineTo', 'rect', 'roundRect', 'arc', 'arcTo', 'ellipse', 'bezierCurveTo', 'quadraticCurveTo', 'closePath'])
const methods = new Set(['beginPath', 'save', 'restore', 'scale', 'translate', 'rotate', 'transform', 'setTransform', 'resetTransform', 'getContextAttributes',
  'fillText', 'strokeText', 'fillRect', 'strokeRect', 'clearRect', 'setLineDash', 'getLineDash', 'reset'])
const attributes = new Set(['fillStyle', 'strokeStyle', 'shadowColor', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY',
  'lineWidth', 'lineJoin', 'lineCap', 'lineDashOffset', 'miterLimit', 'globalAlpha', 'globalCompositeOperation',
  'imageSmoothingEnabled', 'imageSmoothingQuality', 'font', 'fontKerning', 'textBaseline', 'textAlign', 'direction',
  'letterSpacing', 'wordSpacing', 'filter'])
const metrics = ['width', 'actualBoundingBoxLeft', 'actualBoundingBoxRight', 'fontBoundingBoxAscent', 'fontBoundingBoxDescent',
  'actualBoundingBoxAscent', 'actualBoundingBoxDescent', 'emHeightAscent', 'emHeightDescent', 'hangingBaseline',
  'alphabeticBaseline', 'ideographicBaseline']

function dimension(value: string | undefined, fallback: number) {
  const n = Number(value?.match(/^\s*\+?(\d+)/)?.[1])
  return Number.isSafeInteger(n) && n <= 0x7fffffff ? n : fallback
}

export function canvasSize(node: Element) {
  return { width: dimension(node.attrs.width, 300), height: dimension(node.attrs.height, 150) }
}

export function canvasBitmap(node: Element) {
  return surfaces.get(node)?.canvas
}

function path(commands: unknown[][], depth = 0) {
  if (depth > 32) throw new RangeError('Path too deep')
  const result = new Path2D()
  for (const [name, ...args] of commands) {
    if (name === 'svg' && typeof args[0] === 'string') result.addPath(new Path2D(args[0]))
    else if (name === 'addPath') {
      const [a, b, c, d, e, f] = args[1] as number[]
      result.addPath(path(args[0] as unknown[][], depth + 1), { a, b, c, d, e, f })
    } else if (typeof name === 'string' && pathOps.has(name)) Reflect.apply(Reflect.get(result, name), result, args)
  }
  return result
}

// Keep pixel buffers in the renderer. Only explicit get/putImageData transfer
// bytes to or from the sandbox, and no native handles cross that boundary.
export function createCanvases(images: ReadonlyMap<string, Image>, address?: string) {
  let pixels = 0
  let nextPaint = 1
  const paintInfo = new WeakMap<Paint, PaintInfo>()
  const handles = new Map<number, Paint>()
  const settings = new WeakMap<Element, { alpha: boolean; colorSpace: 'display-p3' | 'srgb'; colorType: 'float16' | 'unorm8' }>()
  const freed = new FinalizationRegistry<number>(area => { pixels -= area })
  function release(node: Element) {
    const previous = surfaces.get(node)
    if (!previous) return
    freed.unregister(node)
    pixels -= previous.canvas.width * previous.canvas.height
    surfaces.delete(node)
  }
  function surface(node: Element) {
    const existing = surfaces.get(node)
    if (existing) return existing
    const { width, height } = canvasSize(node)
    const area = width * height
    if (!area || width > 8192 || height > 8192 || area > maxPixels || pixels + area > 3 * maxPixels) return
    const canvas = createCanvas(width, height)
    const context = canvas.getContext('2d', settings.get(node))
    const item = { canvas, context, tainted: false, depth: 0, segments: 0 }
    surfaces.set(node, item)
    pixels += area
    freed.register(node, area, node)
    return item
  }

  function picture(source?: Element) {
    if (source?.tag === 'canvas') {
      const other = surface(source)
      if (!other) throw new DOMException('Empty canvas', 'InvalidStateError')
      return { image: other.canvas, tainted: other.tainted }
    }
    if (source?.tag !== 'img' && source?.tag !== 'image') throw new TypeError('Expected an image or canvas')
    const src = source.picture?.src ?? source.attrs.src
    if (!src || source.picture?.empty) return
    const image = images.get(src)
    if (!image) {
      if (source.picture?.complete && !source.picture.pending) throw new DOMException('Image unavailable', 'InvalidStateError')
      return
    }
    const tainted = !src.startsWith('data:') && (!address || new URL(src, address).origin !== new URL(address).origin)
    return { image, tainted }
  }

  // The same style can be shared across contexts and can outlive its creator.
  // A saved Skia state may keep it alive even after its JS wrapper is gone.
  function expose(paint: Paint, tainted = false, empty = false) {
    let info = paintInfo.get(paint)
    if (!info) {
      info = { id: nextPaint++, tainted, empty, stops: 0 }
      paintInfo.set(paint, info)
    }
    handles.set(info.id, paint)
    return { id: info.id, pattern: 'setTransform' in paint }
  }
  function command(node: Element, op: string, payload: string, source?: Element, data?: Uint8Array) {
    if (payload.length > 256 * 1024) throw new TypeError('Invalid drawing command')
    if (op === 'releasePaint') { handles.delete(Number(payload)); return }
    if (node.tag !== 'canvas') throw new TypeError('Expected a canvas')
    if (op === 'resize') { release(node); return }
    if (op === 'size') return canvasSize(node)
    const args = JSON.parse(payload)
    if (!Array.isArray(args) || args.length > 16) throw new TypeError('Invalid canvas arguments')
    if (op === 'addColorStop' || op === 'patternTransform') {
      const paint = handles.get(args[0])
      if (!paint) throw new TypeError('Invalid paint')
      if (op === 'addColorStop' && 'addColorStop' in paint) {
        if (++paintInfo.get(paint)!.stops > 2048) throw new RangeError('Too many color stops')
        try { paint.addColorStop(args[1], schemeColor(args[2])) }
        catch { throw new DOMException('Invalid color', 'SyntaxError') }
      } else if ('setTransform' in paint) {
        const [, a, b, c, d, e, f] = args
        paint.setTransform({ a, b, c, d, e, f })
      }
      return
    }
    if (op === 'context' && !settings.has(node)) {
      settings.set(node, { alpha: args[0] !== false, colorSpace: args[1] === 'display-p3' ? 'display-p3' : 'srgb',
        colorType: args[2] === 'float16' ? 'float16' : 'unorm8' })
    }
    const item = surface(node)
    if (op === 'context') return !!item
    if (op === 'createPattern' && source?.tag === 'canvas' && !surface(source)) throw new DOMException('Empty canvas', 'InvalidStateError')
    if (!item) return op === 'toDataURL' ? 'data:,' : undefined
    const { context: ctx, canvas } = item
    if (/^(fill|stroke)(Rect|Text)?$/.test(op)) {
      const style = op.startsWith('fill') ? ctx.fillStyle : ctx.strokeStyle
      if (typeof style !== 'string' && paintInfo.get(style)?.empty) return
    }
    if (op === 'get' || op === 'set') {
      const [key, value] = args
      if (!attributes.has(key)) throw new TypeError('Unknown drawing attribute')
      if (op === 'get') {
        const current = Reflect.get(ctx, key)
        return typeof current === 'object' && current ? expose(current) : current
      }
      if ((key === 'fillStyle' || key === 'strokeStyle') && typeof value === 'number') {
        const paint = handles.get(value)
        if (!paint) throw new TypeError('Invalid paint')
        item.tainted ||= paintInfo.get(paint)!.tainted
        Reflect.set(ctx, key, paint)
      } else Reflect.set(ctx, key, args.length === 3 ? schemeColor(value, args[2]) : value)
    } else if (op === 'createPattern' || op === 'createLinearGradient' || op === 'createRadialGradient' || op === 'createConicGradient') {
      if (handles.size >= 4096) throw new DOMException('Paint limit', 'QuotaExceededError')
      if (op === 'createPattern') {
        const input = picture(source)
        if (!input) return
        const area = input.image.width * input.image.height
        if (pixels + area > 3 * maxPixels) throw new DOMException('Pattern limit', 'QuotaExceededError')
        const pattern = ctx.createPattern(input.image, args[0])
        if (!pattern) return
        pixels += area
        freed.register(pattern, area)
        return expose(pattern, input.tainted)
      }
      const empty = op === 'createLinearGradient' ? args[0] === args[2] && args[1] === args[3]
        : op === 'createRadialGradient' && args[0] === args[3] && args[1] === args[4] && args[2] === args[5]
      return expose(Reflect.apply(ctx[op], ctx, args), false, empty)
    } else if (op === 'getTransform') {
      const { a, b, c, d, e, f } = ctx.getTransform()
      return [a, b, c, d, e, f]
    } else if (op === 'measureText') {
      const result = ctx.measureText(String(args[0]))
      return Object.fromEntries(metrics.map(key => [key, Reflect.get(result, key) ?? 0]))
    } else if (op === 'getImageData' || op === 'toDataURL') {
      if (item.tainted) throw new DOMException('The canvas is not origin-clean', 'SecurityError')
      if (op === 'toDataURL') {
        const [type, quality] = args
        if (type === 'image/jpeg' || type === 'image/webp') return canvas.toDataURL(type, quality)
        return canvas.toDataURL()
      }
      const [x, y, width, height, colorSpace, float] = args
      if (![x, y, width, height].every(Number.isSafeInteger) || width < 1 || height < 1 || width * height > maxPixels / (float ? 4 : 1)) {
        throw new DOMException('Invalid image size', 'IndexSizeError')
      }
      // Node 22 lacks Float16Array. Skia transfers float pixels as RGBA32F,
      // then the guest converts them to the requested half precision.
      const result = ctx.getImageData(x, y, width, height, { colorSpace, pixelFormat: float ? 'rgba-float32' : 'rgba-unorm8' })
      return new Uint8ClampedArray(result.data.buffer, result.data.byteOffset, result.data.byteLength)
    } else if (op === 'putImageData') {
      const [width, height, colorSpace, float, ...coords] = args
      if (!data || width * height * (float ? 16 : 4) !== data.length || width <= 0 || height <= 0) throw new TypeError('Invalid pixel data')
      const pixels = float
        ? new ImageData(new Float32Array(data.slice().buffer), width, height, { colorSpace, pixelFormat: 'rgba-float32' })
        : new ImageData(new Uint8ClampedArray(data), width, height, { colorSpace })
      Reflect.apply(ctx.putImageData, ctx, [pixels, ...coords])
    } else if (op === 'drawImage') {
      const input = picture(source)
      if (!input) return
      item.tainted ||= input.tainted
      Reflect.apply(ctx.drawImage, ctx, [input.image, ...args])
    } else if (['clip', 'fill', 'stroke', 'isPointInPath', 'isPointInStroke'].includes(op)) {
      if (Array.isArray(args[0])) args[0] = path(args[0])
      return Reflect.apply(Reflect.get(ctx, op), ctx, args)
    } else if (methods.has(op) || pathOps.has(op)) {
      if (op === 'save' && ++item.depth > 1024) return
      if (op === 'restore' && (!item.depth || item.depth-- > 1024)) return
      if (op === 'reset') { item.depth = 0; item.tainted = false }
      if (op === 'beginPath' || op === 'reset') item.segments = 0
      if (pathOps.has(op) && ++item.segments > 32768) throw new RangeError('Canvas path too long')
      return Reflect.apply(Reflect.get(ctx, op), ctx, args)
    }
  }
  return command
}
