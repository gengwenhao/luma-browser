import type { Element, PageDocument } from '../dom/index.ts'
import { constrainScroll, px, writingAxes, type Box, type Frame, type Rect } from '../render/index.ts'

type Point = { id: number; min: number; max: number; stop: boolean }
type Axis = { points: Point[]; proximity: number; target?: number; gesture?: number }
type Port = { x?: Axis; y?: Axis }
export type SnapPorts = Map<Element, Port>
export type ScrollAction = 'absolute' | 'relative' | 'wheel' | 'settle' | 'layout'

// CSS Scroll Snap §4–5. An area belongs to its nearest scrolling ancestor,
// even if that ancestor disables snapping. All positions are in scroll space.
export function collectSnaps(frame: Frame, previous: SnapPorts, doc: PageDocument, viewport: Rect,
  metrics: (node: Element) => Box['metrics']) {
  const root = doc.documentElement
  const ports: SnapPorts = new Map()
  if (!frame.computedStyle) return ports
  for (const area of frame.snapAreas ?? []) {
    let clip = area.clip
    while (clip && clip.stickyPort?.width == null && clip.stickyPort?.height == null) clip = clip.clip
    if (area.fixed && !clip) continue
    const node = clip?.scrollport ?? root
    const css = frame.computedStyle(node)
    const type = css['scroll-snap-type']
    if (!type || type === 'none') continue
    const [axis, strict] = type.split(/\s+/)
    const style = frame.computedStyle(area.node)
    const [block, inline = block] = style['scroll-snap-align']!.split(/\s+/)
    const rect = clip ?? viewport
    const size = clip && metrics(node)
    const mode = css['writing-mode'] ?? (node === root ? frame.computedStyle(doc.body)['writing-mode'] : undefined)
    const { vertical, left, up } = writingAxes(mode, css.direction)
    for (const key of ['x', 'y'] as const) {
      const x = key === 'x', isInline = x !== vertical
      if (axis !== key && axis !== 'both' && axis !== (isInline ? 'inline' : 'block')) continue
      const align = isInline ? inline : block
      if (!align || align === 'none') continue
      const from = x ? 'left' : 'top', to = x ? 'right' : 'bottom'
      const length = x ? rect.width : rect.height
      const offset = area[key] - rect[key] + (node.scroll?.[key] ?? 0)
      const start = offset - px(style['scroll-margin-' + from]) - px(css['scroll-padding-' + from], 0, length)
      const end = offset + (x ? area.width : area.height) + px(style['scroll-margin-' + to])
        - length + px(css['scroll-padding-' + to], 0, length)
      const reverse = x ? left : up
      const point = align === 'center' ? (start + end) / 2 : (align === 'start') !== reverse ? start : end
      const range = clip ? x ? size?.rangeX : size?.rangeY : x ? (frame.scrollWidth ?? length) - length : frame.height - length
      if (!range || !clip && range < 0) continue
      const port = ports.get(node) ?? {}
      const old = previous.get(node)?.[key]
      const target = port[key] ??= { points: [], target: old?.target, gesture: old?.gesture,
        proximity: strict === 'mandatory' ? Infinity : length * 0.3 }
      // A large snap area is freely scrollable while it covers the snapport.
      target.points.push({ id: area.node.nodeId, stop: style['scroll-snap-stop'] === 'always',
        min: constrainScroll(end > start ? start : point, range), max: constrainScroll(end > start ? end : point, range) })
      ports.set(node, port)
    }
  }
  return ports
}

export function snap(axis: Axis | undefined, start: number, value: number, action: ScrollAction) {
  if (!axis || action === 'layout' && axis.gesture != null) return value
  if (action === 'wheel') {
    if (start !== value) axis.gesture ??= start
    return value
  }
  // Wheel input supplies a stream of deltas. Only snap once, after the last delta.
  const origin = action === 'settle' ? axis.gesture ?? start : start
  axis.gesture = undefined
  const direction = action === 'relative' ? Math.sign(value - origin) : 0
  let closest = axis.proximity, result = value, id: number | undefined
  let stop: number | undefined, stopId: number | undefined
  for (const point of axis.points) {
    const candidate = Math.max(point.min, Math.min(point.max, value))
    if (action === 'layout' && point.id === axis.target) return candidate
    const entry = origin < point.min ? point.min : origin > point.max ? point.max : origin
    if (point.stop && (direction || action === 'settle') && (entry - origin) * (entry - value) <= 0 &&
      entry !== origin && (stop == null || Math.abs(entry - origin) < Math.abs(stop - origin))) {
      stop = entry
      stopId = point.id
    }
    if (direction && (candidate - origin) * direction <= 0) continue
    const distance = Math.abs(candidate - value)
    if (distance < closest) {
      closest = distance
      result = candidate
      id = point.id
    }
  }
  if (direction && id == null && axis.proximity === Infinity) return origin
  axis.target = stopId ?? id
  return stop ?? result
}
