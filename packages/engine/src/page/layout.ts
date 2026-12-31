import { control, type Element, type PageDocument } from '../dom/index.ts'
import { contains, type Box, type Frame, type Rect, type Renderer } from '../render/index.ts'
import type { Trace } from '../runtime/index.ts'

// A synchronous geometry read can require layout. It must not present a half-updated frame.
export function createLayout(doc: PageDocument, render: Renderer, width: number, height: number, trace?: Trace) {
  let revision = -1
  let measured: Frame
  let presented: Frame
  let count = 0, scrollY = 0
  let paintedRevision = -1, disposed = false
  let pending: Promise<void> | undefined
  const listeners = new Set<number>()
  const bounds = new Map<Element, Rect & { metrics?: Box['metrics'] }>()

  function geometry(frame: Frame, node: Element) {
    // A link can have many fragments. Build the index only if a script reads layout.
    if (!bounds.size) for (const box of frame.boxes) {
      const current = bounds.get(box.node)
      if (!current) {
        const { x, y, width, height, metrics } = box
        bounds.set(box.node, { x, y, width, height, metrics })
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
    if (kind === 'viewport') return JSON.stringify({ width, height, scrollY })
    const node = doc.node(id)
    const frame = current()
    const box = geometry(frame, node)
    const root = node === doc.documentElement
    const w = box?.width ?? (root ? width : 0)
    const h = box?.height ?? (root ? frame.height : 0)
    if (kind === 'style') {
      const css = frame.computedStyle?.(node) ?? {}
      return JSON.stringify({ display: 'block', position: 'static', ...css,
        width: css.width?.endsWith('px') ? css.width : w + 'px',
        height: css.height?.endsWith('px') ? css.height : h + 'px' })
    }
    const y = box || root ? (box?.y ?? 0) - scrollY : 0
    return JSON.stringify({ x: box?.x ?? 0, y, width: w, height: h, ...box?.metrics })
  }

  function eventTarget(x: number, y: number) {
    // A covering box must intercept both the hover cursor and the eventual click.
    const leaf = presented.boxes.findLast(box => !box.inert && contains(box, x, y))?.node
    if (leaf && !('disabled' in leaf.attrs)) return leaf
  }

  function hitTest(x: number, y: number) {
    const target = presented.targets.findLast(box => contains(box, x, y))?.node
    for (let node = eventTarget(x, y); node; node = node.parent) {
      if (listeners.has(node.nodeId) || node === target) return node
    }
  }

  return {
    get frame() { return presented },
    get frameCount() { return count },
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
    setScroll(y: number) { scrollY = y },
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
