import { control, type Element, type PageDocument } from '../dom/index.ts'
import { contains, media, optionMenu, supports, type Box, type Frame, type Rect, type Renderer } from '../render/index.ts'
import type { Trace } from '../runtime/index.ts'

// A synchronous geometry read can require layout. It must not present a half-updated frame.
export function createLayout(doc: PageDocument, render: Renderer, width: number, height: number, trace?: Trace) {
  let revision = -1
  let measured: Frame
  let presented: Frame
  let menu: Frame | undefined
  let count = 0, scrollY = 0
  let paintedRevision = -1, disposed = false
  let pending: Promise<void> | undefined
  const listeners = new Set<number>()
  const bounds = new Map<Element, Rect & { metrics?: Box['metrics']; fixed?: boolean }>()

  function geometry(frame: Frame, node: Element) {
    // A link can have many fragments. Build the index only if a script reads layout.
    if (!bounds.size) for (const box of frame.boxes) {
      const current = bounds.get(box.node)
      if (!current) {
        const { x, y, width, height, metrics, fixed } = box
        bounds.set(box.node, { x, y, width, height, metrics, fixed })
        continue
      }
      const right = Math.max(current.x + current.width, box.x + box.width)
      const bottom = Math.max(current.y + current.height, box.y + box.height)
      current.x = Math.min(current.x, box.x)
      current.y = Math.min(current.y, box.y)
      current.width = right - current.x
      current.height = bottom - current.y
      current.metrics = undefined
    }
    return bounds.get(node)
  }

  function current() {
    if (revision !== doc.revision) {
      measured = render(width, height)
      bounds.clear()
      revision = doc.revision
      trace?.({ phase: 'layout', revision })
    }
    return measured
  }

  function present(next: Frame) {
    menu = undefined
    presented = next
    paintedRevision = doc.revision
    count++
    trace?.({ phase: 'commit', revision: paintedRevision, count })
  }

  async function paintLatest(paint: NonNullable<Renderer['present']>) {
    // Never pair pixels from an old viewport with hit boxes from a newer one.
    while (!disposed && paintedRevision !== doc.revision) {
      const version = doc.revision, w = width, h = height
      const next = await paint(w, h)
      if (disposed || version !== doc.revision || w !== width || h !== height) continue
      measured = next
      bounds.clear()
      revision = version
      trace?.({ phase: 'layout', revision })
      present(next)
    }
  }

  function commit() {
    if (disposed || paintedRevision === doc.revision) return
    if (!render.present) return present(current())
    pending ??= paintLatest(render.present).finally(() => { pending = undefined })
    return pending
  }

  function measure(id: number, kind: string) {
    if (kind.startsWith('supports:')) return JSON.stringify(supports(kind.slice(9)))
    if (kind.startsWith('media:')) return JSON.stringify(media(kind.slice(6), width, height))
    if (kind === 'viewport') return JSON.stringify({ width, height, scrollY })
    if (kind.startsWith('point:')) {
      const [, left, top] = kind.split(':')
      const x = Number(left), y = Number(top)
      if (!(x >= 0 && x < width && y >= 0 && (!height || y < height))) return '[]'
      const nodes = new Set<number>()
      const { boxes } = current()
      for (let i = boxes.length - 1; i >= 0; i--) {
        const box = boxes[i]!
        if (box.inert || !contains(box, x, box.fixed ? y : y + scrollY)) continue
        nodes.add(box.node.nodeId)
      }
      nodes.add(doc.documentElement.nodeId)
      return JSON.stringify([...nodes])
    }
    const node = doc.node(id)
    if (kind.startsWith('style:')) {
      const key = kind.slice(6)
      const style = render.computedStyle?.(node, width, height) ?? current().computedStyle?.(node)
      const value = style?.[key]
      if (key !== 'width' && key !== 'height') {
        return JSON.stringify(value ?? (key === 'display' ? 'block' : key === 'position' ? 'static' : ''))
      }
      if (value?.endsWith('px')) return JSON.stringify(value)
    }
    const frame = current()
    if (kind.startsWith('range:')) {
      const [, from, to] = kind.split(':')
      const lines = frame.rangeRects?.(node, Number(from), Number(to)) ?? []
      return JSON.stringify(lines.map(({ x, y, width, height, fixed }) => ({ x, y: y - (fixed ? 0 : scrollY), width, height })))
    }
    const box = geometry(frame, node)
    const root = node === doc.documentElement
    const w = box?.width ?? (root ? width : 0)
    const h = box?.height ?? (root ? frame.height : 0)
    if (kind === 'style:width') return JSON.stringify(w + 'px')
    if (kind === 'style:height') return JSON.stringify(h + 'px')
    const y = box || root ? (box?.y ?? 0) - (box?.fixed ? 0 : scrollY) : 0
    return JSON.stringify({ x: box?.x ?? 0, y, width: w, height: h, box: !!box || root, ...box?.metrics,
      scrollHeight: root ? Math.max(height, frame.height) : box?.metrics?.clientHeight ?? h,
      scrollWidth: box?.metrics?.clientWidth ?? w })
  }

  function eventTarget(x: number, y: number) {
    // A covering box must intercept both the hover cursor and the eventual click.
    const leaf = (menu ?? presented).boxes.findLast(box => !box.inert && contains(box, x, box.fixed ? y - scrollY : y))?.node
    if (leaf && !('disabled' in leaf.attrs)) return leaf
  }

  function hitTest(x: number, y: number) {
    const target = (menu ?? presented).targets.findLast(box => contains(box, x, box.fixed ? y - scrollY : y))?.node
    for (let node = eventTarget(x, y); node; node = node.parent ?? node.host) {
      if (listeners.has(node.nodeId) || node === target) return node
    }
  }

  return {
    get frame() { return menu ?? presented },
    get menuOpen() { return !!menu },
    options(select?: Element) {
      menu = select && optionMenu(presented, select, width, height, scrollY)
    },
    get frameCount() { return count },
    get maxScroll() { return current().height - height },
    get scrollY() { return scrollY },
    listen(id: number, enabled: boolean) {
      if (id > 0) {
        if (enabled) listeners.add(id)
        else listeners.delete(id)
      }
    },
    resize(w: number, h: number) {
      if (w === width && h === height) return false
      width = w
      height = h
      revision = paintedRevision = -1
      return true
    },
    setScroll(y: number) {
      if (scrollY === y) return false
      menu = undefined
      scrollY = y
      return true
    },
    async whenPainted() { await pending },
    dispose() { disposed = true; render.dispose?.() },
    measure, commit, hitTest, eventTarget,
  }
}

export function activationTarget(node: Element) {
  for (let ancestor: Element | undefined = node; ancestor; ancestor = ancestor.parent) {
    if (ancestor.tag === 'a' || ancestor.tag === 'button' || ancestor.tag === 'summary' || control(ancestor)) {
      return 'disabled' in ancestor.attrs ? undefined : ancestor
    }
  }
}
