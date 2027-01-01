import { Path2D, type SKRSContext2D } from '@napi-rs/canvas'
import type { Element } from '../dom/index.ts'
import type { Box } from './frame.ts'
import { px, type Props } from './style.ts'

export type Graphic = { tag: string; attrs: Props; css: Props; children?: Graphic[] }
const shapes = new Set(['path', 'rect', 'line', 'circle', 'ellipse', 'polygon', 'polyline'])

// Resolve local references in the current document only. A hidden sprite can
// supply a symbol, but a definition never paints on its own.
export function svgGraphics(style: (node: Element, parent: Props) => Props) {
  const cache = new WeakMap<Element, Graphic>()
  const ids = new WeakMap<Element, Map<string, Element>>()
  function lookup(node: Element, id: string) {
    let tree = node
    while (tree.parent) tree = tree.parent
    if (!ids.has(tree)) {
      const index = new Map<string, Element>()
      function visit(element: Element) {
        const id = element.attrs.id
        if (id && !index.has(id)) index.set(id, element)
        for (const child of element.children) if (typeof child !== 'string') visit(child)
      }
      visit(tree)
      ids.set(tree, index)
    }
    return ids.get(tree)!.get(id)
  }
  let budget = 16384
  return (root: Element, css: Props) => {
    const cached = cache.get(root)
    if (cached) return cached
    const active = new Set<Element>()
    function collect(node: Element, parent: Props, referenced = false): Graphic | undefined {
      if (--budget < 0 || active.has(node) || active.size >= 64) return
      const { tag, attrs } = node
      if (!shapes.has(tag) && tag !== 'g' && tag !== 'svg' && tag !== 'use' && !(referenced && tag === 'symbol')) return
      const props = node === root ? css : style(node, parent)
      if (props.display === 'none') return
      const graphic: Graphic = { tag, attrs, css: props }
      if (shapes.has(tag)) return graphic
      active.add(node)
      if (tag === 'use') {
        const href = attrs.href ?? node.attributeList?.find(a => a.namespace === 'http://www.w3.org/1999/xlink' && a.name === 'xlink:href')?.value
        const target = href?.startsWith('#') && lookup(node, href.slice(1))
        if (target && target.namespace === 'http://www.w3.org/2000/svg') {
          const child = collect(target, props, true)
          if (child) graphic.children = [child]
        }
      } else for (const child of node.children) {
        if (budget <= 0) break
        if (typeof child === 'string') continue
        const value = collect(child, props)
        if (value) (graphic.children ??= []).push(value)
      }
      active.delete(node)
      return graphic
    }
    const icon = collect(root, css)
    if (icon) cache.set(root, icon)
    return icon
  }
}

function length(value?: string, relative?: number) {
  if (!value) return 0
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(16384, Math.max(-16384, n)) : px(value, 0, relative)
}

function outline({ tag, attrs: a, css }: Graphic, w: number, h: number) {
  if (tag === 'path') return a.d && a.d.length <= 8192 ? new Path2D(a.d) : undefined
  const path = new Path2D()
  const x = (name: string) => length(css[name] ?? a[name], w)
  const y = (name: string) => length(css[name] ?? a[name], h)
  if (tag === 'rect') {
    const width = x('width'), height = y('height')
    if (width <= 0 || height <= 0) return
    const rx = Math.min(width / 2, length(css.rx ?? a.rx ?? css.ry ?? a.ry, w))
    const ry = Math.min(height / 2, length(css.ry ?? a.ry ?? css.rx ?? a.rx, h))
    if (rx > 0 && ry > 0) path.roundRect(x('x'), y('y'), width, height, { x: rx, y: ry })
    else path.rect(x('x'), y('y'), width, height)
  } else if (tag === 'circle' || tag === 'ellipse') {
    const r = tag === 'circle' ? length(css.r ?? a.r, Math.hypot(w, h) / Math.SQRT2) : undefined
    const rx = r ?? x('rx'), ry = r ?? y('ry')
    if (rx <= 0 || ry <= 0) return
    path.ellipse(x('cx'), y('cy'), rx, ry, 0, 0, Math.PI * 2)
  } else if (tag === 'line') {
    path.moveTo(x('x1'), y('y1'))
    path.lineTo(x('x2'), y('y2'))
  } else if (a.points && a.points.length <= 8192) {
    const points = a.points.trim().split(/[\s,]+/).map(Number)
    if (points.length < 4 || points.length % 2 || points.some(n => !Number.isFinite(n) || Math.abs(n) > 16384)) return
    path.moveTo(points[0]!, points[1]!)
    for (let i = 2; i < points.length; i += 2) path.lineTo(points[i]!, points[i + 1]!)
    if (tag === 'polygon') path.closePath()
  }
  return path
}

function viewport(ctx: SKRSContext2D, attrs: Props, width: number, height: number) {
  if (!attrs.viewBox) return { width, height }
  const view = attrs.viewBox.trim().split(/[\s,]+/).map(Number)
  if (view.length !== 4 || !view.every(Number.isFinite)) return
  const [left, top, w, h] = view as [number, number, number, number]
  if (!(w > 0 && h > 0)) return
  const [align = 'xMidYMid', sizing] = attrs.preserveAspectRatio?.trim().split(/\s+/) ?? []
  const sx = width / w, sy = height / h
  if (!Number.isFinite(sx + sy)) return
  if (align === 'none') ctx.scale(sx, sy)
  else {
    const factor = sizing === 'slice' ? Math.max(sx, sy) : Math.min(sx, sy)
    const x = align.includes('xMin') ? 0 : align.includes('xMax') ? 1 : 0.5
    const y = align.includes('YMin') ? 0 : align.includes('YMax') ? 1 : 0.5
    ctx.translate((width - w * factor) * x, (height - h * factor) * y)
    ctx.scale(factor, factor)
  }
  ctx.translate(-left, -top)
  return { width: w, height: h }
}

export function drawIcon(ctx: SKRSContext2D, box: Box, icon: Graphic) {
  function draw(graphic: Graphic, w: number, h: number) {
    const { tag, css, attrs, children } = graphic
    ctx.save()
    try {
      if (graphic !== icon && css.opacity) ctx.globalAlpha *= Math.max(0, Math.min(1, Number(css.opacity)))
      if (tag === 'use') {
        ctx.translate(length(attrs.x, w), length(attrs.y, h))
        if (attrs.width) w = length(attrs.width, w)
        if (attrs.height) h = length(attrs.height, h)
      }
      if (tag === 'svg' || tag === 'symbol') {
        const size = viewport(ctx, attrs, w, h)
        if (!size) return
        w = size.width
        h = size.height
      }
      if (children) for (const child of children) draw(child, w, h)
      if (!shapes.has(tag) || css.visibility === 'hidden') return
      const path = outline(graphic, w, h)
      if (!path) return
      const color = (paint: string) => paint.toLowerCase() === 'currentcolor' ? css.color ?? 'black' : paint
      if (css.fill !== 'none' && tag !== 'line') {
        ctx.fillStyle = color(css.fill ?? 'black')
        ctx.fill(path, css['fill-rule'] === 'evenodd' ? 'evenodd' : 'nonzero')
      }
      const thickness = length(css['stroke-width'] ?? '1')
      if (css.stroke && css.stroke !== 'none' && thickness > 0) {
        ctx.strokeStyle = color(css.stroke)
        ctx.lineWidth = thickness
        const cap = css['stroke-linecap'], join = css['stroke-linejoin']
        ctx.lineCap = cap === 'round' || cap === 'square' ? cap : 'butt'
        ctx.lineJoin = join === 'round' || join === 'bevel' ? join : 'miter'
        ctx.stroke(path)
      }
    } catch { /* Invalid SVG geometry leaves this shape empty. */ } finally { ctx.restore() }
  }
  ctx.save()
  ctx.clip()
  const content = box.content ?? box
  ctx.translate(content.x, content.y)
  draw(icon, content.width, content.height)
  ctx.restore()
}
