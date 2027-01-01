import type { Box, Drawing } from './frame.ts'
import { hasTransform, type Props } from './style.ts'

// CSS 2 Appendix E. A positioned box with z-index:auto paints above normal
// flow, but its positioned descendants still belong to the enclosing context.
export class PaintLayer {
  readonly items: Drawing[] = []
  readonly layers: PaintLayer[] = []
  readonly level: number
  readonly context: PaintLayer

  constructor(level = 0, context?: PaintLayer) {
    this.level = level
    this.context = context ?? this
  }

  child(css: Props, parent?: Props) {
    const positioned = css.position && css.position !== 'static'
    const item = parent?.display && /^(inline-)?(flex|grid)$/.test(parent.display)
    const z = positioned || item ? Number(css['z-index']) : NaN
    const isolated = Number.isInteger(z) || css.position === 'fixed' || css.position === 'sticky' ||
      Number(css.opacity) < 1 || css.isolation === 'isolate' || hasTransform(css) ||
      css.filter && css.filter !== 'none' || css['mask-image'] && css['mask-image'] !== 'none' ||
      css['backdrop-filter'] && css['backdrop-filter'] !== 'none' ||
      /\b(layout|paint|strict|content)\b/.test(css.contain ?? '')
    if (!positioned && !isolated) return this
    const layer = new PaintLayer(Number.isInteger(z) ? z : 0, isolated ? undefined : this.context)
    this.context.layers.push(layer)
    return layer
  }

  // Use the same stable order for painting and hit testing, including children
  // that escape an unpositioned wrapper. Only the context background precedes
  // its negative levels.
  flatten(boxes: Box[], drawings: Drawing[]) {
    const start = drawings.length
    const add = (item: Drawing) => {
      if ('node' in item) {
        if (!item.node.tag.startsWith('::')) boxes.push(item)
        if (item.hidden) return
      }
      drawings.push(item)
    }
    this.layers.sort((a, b) => a.level - b.level)
    if (this.items.length) add(this.items[0]!)
    for (const layer of this.layers) if (layer.level < 0) layer.flatten(boxes, drawings)
    for (let i = 1; i < this.items.length; i++) add(this.items[i]!)
    for (const layer of this.layers) if (layer.level >= 0) layer.flatten(boxes, drawings)
    const root = this.items[0]
    if (root && 'node' in root && root.gradientMask) root.gradientMask.count = drawings.length - start
  }
}
