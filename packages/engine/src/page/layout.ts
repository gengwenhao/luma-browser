import { control, controlKind, type Element, type PageDocument } from '../dom/index.ts'
import { containingBlock, constrainScroll, contains, extend, innerText, media, optionMenu, parseMatrix, pseudoStyle, px, resolvedValue, supports, type Box, type Frame, type Rect, type Renderer } from '../render/index.ts'
import type { Trace } from '../runtime/index.ts'
import { collectSnaps, snap, type ScrollAction, type SnapPorts } from './snap.ts'

// A synchronous geometry read can require layout. It must not present a half-updated frame.
export function createLayout(doc: PageDocument, render: Renderer, width: number, height: number,
  onScroll: (id: number) => void, requestFrame: () => void, trace?: Trace) {
  let revision = -1
  let measured: Frame
  let presented: Frame
  let menu: Frame | undefined
  let count = 0, scrollY = 0
  let paintedRevision = -1, disposed = false
  let pending: Promise<void> | undefined
  const listeners = new WeakSet<Element>()
  const viewportX = () => doc.documentElement.scroll?.x ?? 0
  let snaps: SnapPorts = new Map()
  const motions = new Map<number, { node: Element; fromX: number; fromY: number; x: number; y: number; start: number }>()
  const scrollId = (node: Element) => node === doc.documentElement ? 0 : node.nodeId
  const bounds = new Map<Element, Pick<Box, 'x' | 'y' | 'width' | 'height' | 'metrics' | 'fixed' | 'borders' | 'clip' | 'container' | 'inline'> &
    { firstX: number; firstY: number; layout?: Rect; offset?: string }>()

  function geometry(frame: Frame, node: Element) {
    // A link can have many fragments. Build the index only if a script reads layout.
    if (!bounds.size) for (const box of frame.boxes) {
      const current = bounds.get(box.node)
      if (!current) {
        const { x, y, width, height, metrics, fixed, borders, clip, container, inline } = box
        const layout = box.placement && { ...box.placement.local }
        bounds.set(box.node, { x, y, firstX: layout?.x ?? x, firstY: layout?.y ?? y, layout,
          width, height, metrics, fixed, borders, clip, container, inline })
        continue
      }
      extend(current, box)
      if (current.layout) extend(current.layout, box.placement?.local ?? box)
      current.metrics = undefined
    }
    return bounds.get(node)
  }

  // Resolve the offset parent once per layout, without crossing the VM boundary for each ancestor.
  function offset(frame: Frame, node: Element) {
    const box = geometry(frame, node)
    if (!box || node.tag === 'body' || node === doc.documentElement) return '[0,0,0]'
    if (box.offset) return box.offset
    const position = frame.computedStyle?.(node).position ?? 'static'
    let parent = node.parent
    let scrollX = 0, scrollY = 0
    while (parent) {
      const style = frame.computedStyle?.(parent)
      const transformed = style && containingBlock(style)
      const positioned = style?.position && style.position !== 'static'
      const table = position === 'static' && ['table', 'td', 'th'].includes(parent.tag)
      const base = style?.display !== 'contents' && (transformed || position !== 'fixed' && (parent === doc.body || positioned || table))
      // Offsets are layout coordinates. Client rectangles include scrolling.
      if (parent !== doc.documentElement && parent.scroll && position !== 'fixed' && (position !== 'absolute' || base)) {
        scrollX += parent.scroll.x
        scrollY += parent.scroll.y
      }
      if (base) break
      parent = parent.parent ?? parent.host
    }
    const base = parent && (parent !== doc.body || (frame.computedStyle?.(parent).position ?? 'static') !== 'static')
      ? geometry(frame, parent) : undefined
    // An inline offset parent uses the first fragment's border edge.
    // A block uses its padding edge, even if client bounds span many lines.
    const border = base?.metrics && base.borders
    const x = box.firstX + scrollX - (base?.firstX ?? (box.fixed ? 0 : -viewportX())) - (border?.[3]?.size ?? 0)
    const y = box.firstY + scrollY - (base?.firstY ?? 0) - (border?.[0]?.size ?? 0)
    return box.offset = JSON.stringify([parent?.nodeId ?? 0, Math.round(x), Math.round(y)])
  }

  function current() {
    if (revision !== doc.revision) {
      const initial = !measured
      measured = render(width, height, scrollY)
      bounds.clear()
      const x = viewportX()
      const maxX = Math.max(0, (measured.scrollWidth ?? width) - width)
      let moved = x > maxX
      if (moved) doc.documentElement.scroll = { x: maxX, y: 0 }
      if (measured.snapAreas || snaps.size) {
        snaps = collectSnaps(measured, snaps, doc, { x: 0, y: 0, width, height }, node => geometry(measured, node)?.metrics)
        for (const node of snaps.keys()) if (align(node, 'layout', initial)) {
          moved = true
          onScroll(scrollId(node))
        }
      }
      if (moved) {
        measured = render(width, height, scrollY)
        bounds.clear()
      }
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

  // CSSOM View §3. Replace an outstanding scroll for this target only. All
  // scrolls advance on the page's render tick, before animation callbacks.
  function move(node: Element, x: number, y: number, behavior: string) {
    const id = scrollId(node)
    const fromX = node.scroll?.x ?? 0, fromY = id ? node.scroll?.y ?? 0 : scrollY
    motions.delete(id)
    if (x === fromX && y === fromY) return false
    if (behavior === 'smooth' || behavior === 'auto' && measured.computedStyle?.(node)['scroll-behavior'] === 'smooth') {
      motions.set(id, { node, fromX, fromY, x, y, start: performance.now() })
      requestFrame()
      return false
    }
    position(node, x, y)
    return true
  }

  function position(node: Element, x: number, y: number) {
    const root = node === doc.documentElement
    if (!root || x !== viewportX() || measured?.sticky) revision = paintedRevision = -1
    if (!root || x !== viewportX()) node.scroll = { x, y: root ? 0 : y }
    if (root) {
      menu = undefined
      scrollY = y
    }
  }

  function advanceScroll() {
    const time = performance.now()
    for (const [id, motion] of motions) {
      const { node, fromX, fromY, x, y, start } = motion
      const t = Math.min(1, (time - start) / 240)
      const rest = (1 - t) ** 3
      const size = id ? geometry(measured, node)?.metrics : undefined
      if (id && !size?.clips) {
        motions.delete(id)
        continue
      }
      const rangeX = id ? size?.rangeX : Math.max(0, (measured.scrollWidth ?? width) - width)
      const rangeY = id ? size?.rangeY : Math.max(0, measured.height - height)
      position(node, constrainScroll(x + (fromX - x) * rest, rangeX), constrainScroll(y + (fromY - y) * rest, rangeY))
      if (t === 1) motions.delete(id)
      onScroll(id)
    }
    if (motions.size) requestFrame()
  }

  function align(node: Element, action: ScrollAction, initial = false) {
    if (motions.has(scrollId(node))) return false
    const port = snaps.get(node)
    const root = node === doc.documentElement
    const left = node.scroll?.x ?? 0, top = root ? scrollY : node.scroll?.y ?? 0
    const oldX = port?.x?.target, oldY = port?.y?.target
    const x = snap(port?.x, left, left, action), y = snap(port?.y, top, top, action)
    const same = oldX === port?.x?.target && oldY === port?.y?.target
    return move(node, x, y, initial || same || action === 'settle' ? 'instant' : 'auto')
  }

  function scrollElement(node: Element, x: number, y: number, relative: boolean, behavior: string) {
    const frame = current()
    const size = geometry(frame, node)?.metrics
    if (!size?.clips) return false
    const wheel = behavior === 'wheel'
    const style = wheel && frame.computedStyle?.(node)
    const left = node.scroll?.x ?? 0, top = node.scroll?.y ?? 0
    const port = snaps.get(node), action = wheel ? 'wheel' : relative ? 'relative' : 'absolute'
    const dx = Number.isNaN(x) || style && style['overflow-x'] === 'hidden' ? left
      : snap(port?.x, left, constrainScroll(x + (relative ? left : 0), size.rangeX), action)
    const dy = Number.isNaN(y) || style && style['overflow-y'] === 'hidden' ? top
      : snap(port?.y, top, constrainScroll(y + (relative ? top : 0), size.rangeY), action)
    if (dx === left && dy === top) {
      if (!wheel) motions.delete(scrollId(node))
      // A contained scroller consumes the wheel at its boundary without a scroll event.
      const axis = Math.abs(x) > Math.abs(y) ? 'x' : 'y'
      if (style && /^(auto|scroll)$/.test(style['overflow-' + axis] ?? '') &&
        /^(contain|none)$/.test(style['overscroll-behavior-' + axis] ?? '')) return 'contained'
      return false
    }
    return move(node, dx, dy, behavior)
  }

  function measure(id: number, kind: string) {
    if (kind.startsWith('supports:')) return JSON.stringify(supports(kind.slice(9)))
    if (kind.startsWith('matrix:')) return JSON.stringify(parseMatrix(JSON.parse(kind.slice(7))))
    if (kind.startsWith('media:')) return JSON.stringify(media(kind.slice(6), width, height))
    if (kind === 'viewport') return JSON.stringify({ width, height, scrollX: viewportX(), scrollY })
    if (kind === 'fonts') return JSON.stringify(render.fontFaces?.() ?? [])
    if (kind.startsWith('fonts:')) {
      const [font, text] = JSON.parse(kind.slice(6)) as [string, string]
      return render.fontFaces ? JSON.stringify(render.fontFaces(font, text)) : '[]'
    }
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
    if (kind === 'innerText') {
      const frame = current()
      return JSON.stringify(innerText(node, element => frame.computedStyle?.(element) ?? {}))
    }
    if (kind.startsWith('style:')) {
      const pseudo = /^style:(before|after):/.exec(kind)
      const name = kind.slice(pseudo?.[0].length ?? 6)
      const key = name.startsWith('--') ? name : name.toLowerCase()
      const style = render.computedStyle ? render.computedStyle(node, width, height) : current().computedStyle?.(node)
      if (!style) return key === '*' ? '[]' : '""'
      if (pseudo) {
        const generated = pseudoStyle(style, pseudo[1] === 'before' ? 'before' : 'after')
        if (!generated && key === 'color') return JSON.stringify(resolvedValue(style, key))
        return JSON.stringify(resolvedValue(generated ?? { content: 'none', display: 'inline' }, key))
      }
      return JSON.stringify(resolvedValue(style, key, () => geometry(current(), node)))
    }
    const frame = current()
    const root = node === doc.documentElement && frame.computedStyle?.(node).display !== 'none'
    if (kind === 'offset') return offset(frame, node)
    if (kind === 'rects' || kind.startsWith('range:')) {
      const [, from, to] = kind.split(':')
      const lines = kind === 'rects' ? frame.boxes.filter(box => box.node === node)
        : frame.rangeRects?.(node, Number(from), Number(to)) ?? []
      if (kind === 'rects' && !lines.length && root) {
        return JSON.stringify([{ x: -viewportX(), y: -scrollY, width, height: frame.height }])
      }
      return JSON.stringify(lines.map(({ x, y, width, height, fixed }) => ({ x, y: y - (fixed ? 0 : scrollY), width, height })))
    }
    const box = geometry(frame, node)
    const w = box?.width ?? (root ? width : 0)
    const h = box?.height ?? (root ? frame.height : 0)
    if (kind === 'scroll-padding' || kind === 'scroll-margin') {
      const css = frame.computedStyle?.(node)
      return JSON.stringify(['top', 'right', 'bottom', 'left'].map((side, i) =>
        px(css?.[kind + '-' + side], 0, i % 2 ? box?.metrics?.clientWidth ?? width : box?.metrics?.clientHeight ?? height)))
    }
    if (kind === 'resize') {
      let depth = 1
      for (let at = node.parent; at; at = at.parent ?? at.host) depth++
      // Non-replaced inlines have fragments, but no observable content box.
      if (box?.inline) return JSON.stringify({ depth, width: 0, height: 0 })
      const mode = frame.computedStyle?.(node)['writing-mode']
      return JSON.stringify({ depth, width: box?.layout?.width ?? w, height: box?.layout?.height ?? h,
        vertical: mode?.startsWith('vertical') || mode?.startsWith('sideways'), ...box?.metrics,
        ...box && render.observedSize?.(node) })
    }
    const y = box || root ? (box?.y ?? 0) - (box?.fixed ? 0 : scrollY) : 0
    if (kind.startsWith('intersection:') || kind.startsWith('into:')) {
      const [operation, targetId, margin] = kind.split(':')
      const rootId = Number(targetId)
      // An absolute descendant can escape its DOM ancestor's clip. Only a
      // root in the actual containing block chain observes this target.
      let ancestor = box?.container
      if (rootId) while (ancestor && ancestor.nodeId !== rootId) ancestor = geometry(frame, ancestor)?.container
      const outside = rootId && ancestor ? geometry(frame, ancestor)?.clip : undefined
      const offsets = margin?.split(' ')
      let left = box?.x ?? 0, top = y, right = left + w, bottom = top + h
      for (let clip = box?.clip; clip && clip !== outside && clip.scrollport?.nodeId !== rootId; clip = clip.clip) {
        // scrollIntoView computes outer destinations as if inner scrolling
        // had finished. IntersectionObserver always sees the current frame.
        if (operation === 'into' && clip.scrollport) {
          const motion = motions.get(clip.scrollport.nodeId)
          if (motion) {
            const dx = motion.x - (clip.scrollport.scroll?.x ?? 0)
            const dy = motion.y - (clip.scrollport.scroll?.y ?? 0)
            left -= dx
            right -= dx
            top -= dy
            bottom -= dy
          }
        }
        const inset = offsets && clip.stickyPort && (clip.stickyPort.width != null || clip.stickyPort.height != null)
        if (clip.axis !== 'y') {
          left = Math.max(left, clip.x - (inset ? px(offsets[3], 0, clip.width) : 0))
          right = Math.min(right, clip.x + clip.width + (inset ? px(offsets[1], 0, clip.width) : 0))
        }
        if (clip.axis !== 'x') {
          const edge = clip.y - (clip.fixed ? 0 : scrollY)
          top = Math.max(top, edge - (inset ? px(offsets[0], 0, clip.height) : 0))
          bottom = Math.min(bottom, edge + clip.height + (inset ? px(offsets[2], 0, clip.height) : 0))
        }
      }
      return JSON.stringify({ x: box?.x ?? 0, y, width: w, height: h, box: rootId ? !!ancestor : !!box || root,
        fixed: box?.fixed, left, top, right, bottom })
    }
    if (box?.inline) return JSON.stringify({ x: box.x, y, width: w, height: h, box: true, fixed: box.fixed,
      offsetWidth: box.layout?.width, offsetHeight: box.layout?.height, clientLeft: 0, clientTop: 0, clientWidth: 0,
      clientHeight: 0, scrollWidth: 0, scrollHeight: 0, scrollTop: 0, scrollLeft: 0 })
    // A single-line editor clips to its content box along the inline axis.
    // Keep padding in the layout metrics for CSSOM and ResizeObserver.
    const field = node.tag === 'input' && controlKind(node) === 'text' ? box?.metrics : undefined
    const vertical = field && /^(vertical|sideways)/.test(frame.computedStyle?.(node)['writing-mode'] ?? '')
    const horizontal = field && !vertical
    return JSON.stringify({ x: box?.x ?? (root ? -viewportX() : 0), y, width: w, height: h, box: !!box || root, ...box?.metrics,
      offsetWidth: box?.layout?.width, offsetHeight: box?.layout?.height,
      scrollLeft: root ? viewportX() : box && node.scroll?.x || 0, scrollTop: box && node.scroll?.y || 0, fixed: box?.fixed,
      clientTop: (box?.borders?.[0]?.size ?? 0) + (vertical ? field.paddingTop ?? 0 : 0),
      clientLeft: (box?.borders?.[3]?.size ?? 0) + (horizontal ? field.paddingLeft ?? 0 : 0),
      scrollHeight: root ? Math.max(height, frame.height) : box?.metrics?.scrollHeight ?? box?.metrics?.clientHeight ?? h,
      scrollWidth: root ? frame.scrollWidth ?? w : box?.metrics?.scrollWidth ?? box?.metrics?.clientWidth ?? w,
      ...horizontal && { clientWidth: field.contentWidth, scrollWidth: field.contentWidth },
      ...vertical && { clientHeight: field.contentHeight, scrollHeight: field.contentHeight } })
  }

  function eventTarget(x: number, y: number) {
    // A covering box must intercept both the hover cursor and the eventual click.
    const leaf = (menu ?? presented).boxes.findLast(box => !box.inert && contains(box, x, box.fixed ? y - scrollY : y))?.node
    if (leaf && !('disabled' in leaf.attrs)) return leaf
  }

  function hitTest(x: number, y: number) {
    const target = (menu ?? presented).targets.findLast(box => contains(box, x, box.fixed ? y - scrollY : y))?.node
    for (let node = eventTarget(x, y); node; node = node.parent ?? node.host) {
      if (listeners.has(node) || node === target || 'onclick' in node.attrs) return node
    }
  }

  return {
    get frame() { return menu ?? presented },
    repaint() { paintedRevision = -1 },
    get menuOpen() { return !!menu },
    options(select?: Element) {
      menu = select && optionMenu(presented, select, width, height, scrollY)
    },
    get frameCount() { return count },
    get maxScroll() { return current().height - height },
    get scrollX() { return viewportX() },
    get scrollY() { return scrollY },
    listen(id: number, enabled: boolean) {
      if (id > 0) {
        if (enabled) listeners.add(doc.node(id))
        else listeners.delete(doc.node(id))
      }
    },
    resize(w: number, h: number) {
      if (w === width && h === height) return false
      width = w
      height = h
      revision = paintedRevision = -1
      return true
    },
    setScroll(y: number, x = viewportX(), action: ScrollAction = 'wheel', behavior = 'instant') {
      if (x !== viewportX()) x = constrainScroll(x, Math.max(0, (current().scrollWidth ?? width) - width))
      const port = snaps.get(doc.documentElement)
      if (x !== viewportX()) x = snap(port?.x, viewportX(), x, action)
      if (y !== scrollY) y = snap(port?.y, scrollY, y, action)
      if (action === 'wheel' && scrollY === y && x === viewportX()) return false
      return move(doc.documentElement, x, y, behavior)
    },
    advanceScroll,
    moving(id: number) { return motions.has(id) },
    get hasSnaps() { return !!snaps.size },
    settle(id: number) {
      for (const node of snaps.keys()) if (id === scrollId(node)) return align(node, 'settle')
      return false
    },
    async whenPainted() { await pending },
    dispose() { disposed = true; motions.clear(); render.dispose?.() },
    measure, commit, hitTest, eventTarget, scrollElement,
  }
}

export function activationTarget(node: Element) {
  for (let ancestor: Element | undefined = node; ancestor; ancestor = ancestor.parent) {
    if (ancestor.tag === 'a' || ancestor.tag === 'button' || ancestor.tag === 'summary' || control(ancestor)) {
      return 'disabled' in ancestor.attrs ? undefined : ancestor
    }
  }
}
