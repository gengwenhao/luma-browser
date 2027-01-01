import type { Image } from '@napi-rs/canvas'
import { controlKind, isCheckable, slotAssignments, textOf, selectedOptions, optionText, type Element } from '../dom/index.ts'
import {
  AlignItems, Display, FlexDirection, FlexWrap, JustifyContent, loadTaffy, Position, Style, TaffyTree, type Layout, type StylePropertyValues,
} from 'taffy-layout'
import { Counters, counterText, generatedText } from './content.ts'
import { calculatedLength, containingBlock, imageURL, px, pseudoStyle, words, writingAxes, type Props } from './style.ts'
import type { Artwork } from './index.ts'
import type { MeasureText } from './text.ts'
import { fontBounds, inlineBox, inlineRects, opacityOf, paragraph, typography, type Anchor, type Inline, type Run } from './inline.ts'
import { applyRatio, boxStyle, resolveSize, type RelativeSize } from './taffy.ts'
import { PaintLayer } from './stacking.ts'
import { svgGraphics } from './svg.ts'
import { canvasSize } from './canvas.ts'
import { constrainScroll, extend, isTarget, type Box, type Clip, type Drawing, type Frame, type Rect, type Text } from './frame.ts'
import { multiply, place, transform, transformed, type Matrix } from './transform.ts'

await loadTaffy()

type Measure = (width: number, height?: number) => { width: number; height: number }
type Origin = { x: number; y: number; node?: Element; clip?: Clip; limits?: Rect; metrics?: Box['metrics']; borders?: Box['borders']; matrix?: Matrix }

// Text drawings use the line midpoint. CSS boxes and Range use the top edge.
function placeText(line: Text & Rect, matrix?: Matrix) {
  if (matrix) {
    line.y -= line.height / 2
    place(line, matrix)
    line.y += line.height / 2
  }
  return line
}
type Branch = {
  id: bigint; children: Branch[]; node?: Element; textParent?: Element; css?: Props; image?: Image; measure?: ReturnType<typeof paragraph>
  column?: { left: boolean; up: boolean }
  revision?: number
  positioned?: boolean
  viewportFixed?: boolean
  borders?: Box['borders']
  stickyChild?: boolean
  anchorFor?: Branch
  within?: Inline
  inlineAnchor?: Anchor
  staticX?: number
  staticY?: number
}

const hidden = new Set(['script', 'style', 'link', 'template', 'meta', 'noscript', 'map', 'area', 'source', 'track'])
const replaced = new Set(['img', 'video', 'svg', 'canvas', 'input', 'textarea', 'select'])
const rowItems = new Set(['inline-block', 'inline-flex', 'inline-grid'])

function inset(value: string | undefined, size: number) {
  if (!value || value === 'auto') return
  const number = calculatedLength(value, size) ?? px(value, NaN, size)
  return Number.isFinite(number) ? number : undefined
}

// Taffy handles pixels and percentages. Resolve mixed calc() distances once
// the containing box is known, before applying transforms or hit testing.
function placed(position: number, start: string | undefined, end: string | undefined,
  origin: number, span: number, size: number, absolute: boolean) {
  const a = start && calculatedLength(start, span)
  if (typeof a === 'number') return (absolute ? origin : position) + a
  const b = end && calculatedLength(end, span)
  if (typeof b === 'number' && (!start || start === 'auto')) return (absolute ? origin + span - size : position) - b
  return position
}

// CSS Position §3.4. Insets constrain the border box to the nearest scrollport.
// The displaced margin box must also stay within its containing block.
function stickyAxis(start: number, size: number, before: string | undefined, after: string | undefined,
  port: number, span: number, min: number, max: number) {
  const leading = inset(before, span), trailing = inset(after, span)
  if (leading != null && start < port + leading) {
    return Math.max(start, Math.min(port + leading, max - size))
  }
  if (trailing != null) {
    const end = Math.max((leading ?? 0) + size, span - trailing)
    return Math.min(start, Math.max(port + end - size, min))
  }
  return start
}

function imageSize(props: StylePropertyValues, node: Element, image?: Image) {
  const view = node.tag === 'svg' ? node.attrs.viewBox?.split(/[ ,]+/).map(Number) : undefined
  const canvas = node.tag === 'canvas' ? canvasSize(node) : undefined
  const w = canvas?.width ?? Number(node.attrs.width), h = canvas?.height ?? Number(node.attrs.height)
  const density = node.picture?.density ?? 1
  const width = w || (image ? h ? h * image.width / image.height : image.width / density : view?.[2])
  const height = h || (image ? w ? w * image.height / image.width : image.height / density : view?.[3])
  if (props.width === 'auto') delete props.width
  if (props.height === 'auto') delete props.height
  props.itemIsReplaced = true
  if (canvas && (!w || !h)) {
    props.width ??= w
    props.height ??= h
    return
  }
  // viewBox supplies a ratio, not a CSS pixel width.
  if (view && !w && !h && props.width == null && props.height == null) props.width = '100%'
  if (width && height && width > 0 && height > 0 && width <= 16384 && height <= 16384) {
    // Two specified dimensions size the box. The natural ratio only supplies
    // a fallback when a percentage cannot resolve against an auto height.
    if (props.width != null && props.height != null) {
      return (available: number) => {
        const actual = Number.isFinite(available) ? available : width
        return { width: actual, height: actual * height / width }
      }
    }
    if (node.tag !== 'svg' && props.width == null && props.maxWidth && !props.aspectRatio && !props.height) {
      // The intrinsic ratio applies to the width *after* max-width has limited it.
      props.width = width
      return (available: number) => {
        const actual = Math.min(width, available)
        return { width: actual, height: actual * height / width }
      }
    }
    props.aspectRatio ??= width / height
    if (typeof props.height === 'number') props.width ??= props.height * props.aspectRatio
  }
  if (width && width > 0 && width <= 16384 && props.width == null) props.width = width
  if (!props.aspectRatio && height && height > 0 && height <= 16384) props.height ??= height
}

function renderedChildren(node: Element) {
  if (node.shadowRoot) return node.shadowRoot.children
  if (node.tag === 'slot') {
    let root = node
    while (root.parent) root = root.parent
    if (root.host) {
      const assigned = slotAssignments(root, root.host.children).get(node)
      if (assigned?.length) return root.manual
        ? assigned.map(n => typeof n !== 'string' && n.tag === '#text' ? n.value ?? '' : n) : assigned
    }
  }
  return node.children
}

export function createLayoutTree(body: Element, images: ReadonlyMap<string, Image>, measureText: MeasureText, artwork?: Artwork) {
  let graphics: ReturnType<typeof svgGraphics>
  let root: Props, styles: (node: Element, parent: Props) => Props
  const tree = new TaffyTree()
  const branches = new WeakMap<Element, Branch>()
  const retained = new Set<Branch>()
  const fixed: Branch[] = []
  const relativeSizes = new Map<bigint, RelativeSize>()
  let counters: Counters
  const ordinals = new Map<Element, number>()
  function marker(node: Element, css: Props) {
    if (css.display !== 'list-item' && css.display !== 'inline list-item') return
    const type = css['list-style-type'] ?? 'disc'
    if (type === 'none') return
    if (type === 'circle') return '◦'
    if (type === 'square') return '▪'
    if (type === 'disc' || !node.parent) return '•'
    if (!ordinals.has(node)) {
      const parent = node.parent
      const items = parent.children.filter((child): child is Element => typeof child !== 'string' && child.tag === 'li')
      const step = 'reversed' in parent.attrs ? -1 : 1
      const integer = (s?: string) => s && /^[+-]?\d{1,10}$/.test(s.trim()) ? Number(s) : undefined
      let value = integer(parent.attrs.start) ?? (step < 0 ? items.length : 1)
      for (const item of items) {
        value = integer(item.attrs.value) ?? value
        ordinals.set(item, value)
        value += step
      }
    }
    return counterText(ordinals.get(node) ?? 1, type) + '.'
  }
  // The body normally propagates overflow to the viewport. Clipping the
  // body itself would hide a whole document when its CSS height is zero.
  const propagates = (node: Element, css: Props) => node === body.parent || node === body &&
    (!root.overflow || root.overflow === 'visible') && (!root.contain || root.contain === 'none') &&
    (!css.contain || css.contain === 'none')

  function imageLayer(css: Props, name: 'background' | 'mask') {
    const src = imageURL(css[name + '-image'])
    if (!src) return
    let url = src
    if (artwork && !images.has(src)) {
      try { url = new URL(src, artwork.address).href } catch { return }
    }
    const image = images.get(url)
    if (image) return { image, size: css[name + '-size'], position: css[name + '-position'] }
    artwork?.requestImage?.(url)
  }

  function branch(props: StylePropertyValues, children: Branch[] = [], measure?: Measure): Branch {
    const style = new Style(props)
    try {
      const id = measure ? tree.newLeafWithContext(style, measure)
        : children.length ? tree.newWithChildren(style, children.map(child => child.id)) : tree.newLeaf(style)
      return { id, children }
    } finally { style.free() }
  }

  function computeBox(id: bigint, width?: number | 'min-content' | 'max-content', height?: number) {
    tree.computeLayoutWithMeasure(id, { width: width ?? 'max-content', height: height || 'max-content' },
      (known, space, _id, measure: Measure, style) => {
        style.free()
        const max = space.width === 'min-content' ? 0 : space.width === 'max-content' ? Infinity : space.width
        const size = measure(known.width ?? max, known.height ?? (typeof space.height === 'number' ? space.height : Infinity))
        return { width: known.width ?? size.width, height: known.height ?? size.height }
      })
  }

  // An inline block contributes its last in-flow baseline. Empty,
  // replaced and clipped boxes align by their bottom margin edge.
  function lastBaseline(item: Branch): number | undefined {
    const css = item.css
    if (item.node && replaced.has(item.node.tag) ||
        css && [css.overflow, css['overflow-x'], css['overflow-y']].some(v => v && v !== 'visible')) return
    for (let i = item.children.length - 1; i >= 0; i--) {
      const child = item.children[i]!
      if (child.css?.position === 'absolute' || child.css?.position === 'fixed') continue
      const rect = tree.getLayout(child.id)
      const top = rect.y, width = rect.width
      rect.free()
      const offset = child.measure ? child.measure(width).baseline : lastBaseline(child)
      if (offset != null) return top + offset
    }
  }

  function build(node: Element, css: Props, parent?: Props, fixedParent = fixed): Branch {
    // The same computed style includes the same parent cascade, media queries
    // and sibling positions. Taffy still relays new size constraints on resize.
    const cached = branches.get(node)
    if (cached?.css === css && cached.revision != null && cached.revision === node.subtreeRevision) {
      const parent = tree.parent(cached.id)
      if (parent != null) tree.removeChild(parent, cached.id)
      retained.add(cached)
      return cached
    }
    // Transforms, filters and containment establish a new containing block
    // for fixed descendants, even through an intermediate positioned box.
    const fixedStart = fixedParent.length
    const counterStart = counters.revision
    const fixedChildren: Branch[] = containingBlock(css) && css.display !== 'inline' ? [] : fixedParent
    const { props, borders, relative: mixed, mainY } = boxStyle(propagates(node, css) ? { ...css, 'overflow-x': 'visible', 'overflow-y': 'visible' } : css, parent)
    // Adjacent table cells still form a row when their tr is styled as a block.
    const blockRow = node.tag === 'tr' && css.display === 'block'
    if (blockRow) {
      props.display = Display.Flex
      props.alignItems = AlignItems.FlexStart
    }
    // Vertical block flow uses Taffy's flex algorithm for positioning only.
    // Its inline children still form line boxes.
    const gridOrFlex = blockRow || props.display === Display.Grid || css.display?.endsWith('flex')
    let stickyChild = false
    const children: Branch[] = []
    const src = node.tag === 'img' ? node.picture?.src ?? node.attrs.src : node.tag === 'video' ? node.attrs.poster : undefined
    const image = src ? images.get(src) : undefined
    const kind = controlKind(node)
    let intrinsic: Measure | undefined
    if (node.tag === 'textarea') {
      const rows = Math.max(1, Math.min(100, parseInt(node.attrs.rows ?? '', 10) || 2))
      props.width ??= 320
      props.maxWidth ??= '100%'
      const height = typography(css).height * rows
      // A percentage height in an auto-sized grid track needs a content contribution.
      // Let the final pass resolve the percentage once the track has a size.
      props.height ??= height
      if (typeof props.height === 'string') intrinsic = () => ({ width: 0, height })
    } else if (isCheckable(node)) {
      props.width ??= 16
      props.height ??= 16
    } else if (node.tag === 'input') {
      if (kind !== 'submit') props.width ??= 320
      if (kind === 'submit' && !props.width) {
        props.minWidth ??= 96
        props.paddingLeft ??= 14
        props.paddingRight ??= 14
      }
      props.height ??= kind === 'text' && css['line-height'] ? typography(css).height : 44
      props.maxWidth ??= '100%'
    }
    let runs: Run[] = []
    let row: (Run[] | Branch)[] = []
    const nowrap = css['white-space'] === 'nowrap' || css['white-space'] === 'pre'
    const anchored: Branch[] = []
    function line(parts: Run[], atoms: Branch[] = []) {
      const legacyBox = /^-webkit-(?:inline-)?box$/.test(css.display ?? '') && css['-webkit-box-orient'] === 'vertical'
      const limit = Number(css['line-clamp'] ?? (legacyBox ? css['-webkit-line-clamp'] : undefined))
      const measure = paragraph(parts, measureText, css, Number.isInteger(limit) && limit > 0 ? limit : Infinity, nowrap)
      const style: StylePropertyValues = { display: Display.Block }
      const axes = writingAxes(css['writing-mode'], css.direction)
      if (axes.vertical) {
        // Line breaking is always along the inline axis. Taffy supplies
        // the available physical height when laying out a column.
        // Direction changes the start edge; it doesn't reverse the
        // fragments of a left-to-right run (e.g. a label split by spans).
        const column = { left: axes.left, up: css['writing-mode'] === 'sideways-lr' }
        const size: Measure = (_, height = Infinity) => {
          const line = measure(height)
          return { width: line.height, height: line.width }
        }
        style.flexShrink = 0
        if (nowrap && !gridOrFlex) style.minHeight = measure(Infinity).width
        return { ...branch(style, atoms, size), measure, column, textParent: node }
      }
      if (nowrap && !gridOrFlex) style.minWidth = measure(Infinity).width
      return { ...branch(style, atoms, measure), measure, textParent: node }
    }
    function flushText(joinRow = false) {
      if (runs.some(run => run.br || run.owner || run.text.trim() ||
          run.text && /^(pre|pre-wrap|break-spaces)$/.test(run.css['white-space'] ?? '')) ||
          nowrap && joinRow && row.length && runs.length) {
        if (row.length || joinRow) row.push(runs)
        else children.push(line(runs))
      }
      runs = []
    }
    function flushRow() {
      if (!row.length) return
      // A full-width replaced element resolves its percentage height against
      // its containing block, not our anonymous auto-height line wrapper.
      const only = row[0]!
      if (row.length === 1 && !Array.isArray(only) && only.css?.width === '100%' && only.css.height?.endsWith('%')) {
        children.push(only)
        row = []
        return
      }
      // An intrinsic inline box takes one place in the text stream. Keeping
      // the preceding paragraph as one flex item would strand it on a new line.
      if ((nowrap || row.some(item => Array.isArray(item) || item.within || item.css?.['vertical-align'])) && row.every(item => Array.isArray(item) ||
          ![item.css?.width, item.css?.height, item.css?.['max-width']].some(v => v?.includes('%')))) {
        const atoms: Branch[] = []
        const parts = row.flatMap(item => {
          if (Array.isArray(item)) return item
          computeBox(item.id)
          const rect = tree.getLayout(item.id)
          const base = lastBaseline(item)
          const atom = { index: atoms.length, width: rect.width + rect.marginLeft + rect.marginRight,
            height: rect.height + rect.marginTop + rect.marginBottom,
            baseline: base == null ? undefined : rect.marginTop + base }
          rect.free()
          if (writingAxes(css['writing-mode']).vertical) {
            const { width, height } = atom
            atom.width = height
            atom.height = width
            atom.baseline = width / 2
          }
          atoms.push(item)
          return [{ text: '', css: item.css!, atom, owner: item.within }]
        })
        children.push(line(parts, atoms))
        row = []
        return
      }
      const align = css['text-align']
      const justifyContent = align === 'center' ? JustifyContent.Center
        : align === 'right' ? JustifyContent.FlexEnd : JustifyContent.FlexStart
      const items = row.map(item => Array.isArray(item) ? line(item) : item)
      children.push(branch({ display: Display.Flex, flexWrap: nowrap ? FlexWrap.NoWrap : FlexWrap.Wrap, justifyContent, alignItems: AlignItems.Center }, items))
      row = []
    }
    // Generated content participates in flow, without inserting nodes into the document.
    function contents(parent: Element, inherited: Props, owner?: Inline) {
      function generate(name: 'before' | 'after') {
        const style = pseudoStyle(inherited, name)
        if (!style?.content || style.display === 'none' || /^(none|normal)$/.test(style.content)) return
        counters.apply(style)
        const text = generatedText(style.content, parent, counters)
        if (text == null) return
        visit({ tag: '::' + name, nodeId: parent.nodeId, parent, attrs: {}, children: text ? [text] : [] }, inherited, owner, style)
      }
      counters.enter()
      generate('before')
      for (const part of renderedChildren(parent)) visit(part, inherited, owner)
      generate('after')
      counters.leave()
    }
    function visit(child: Element | string, inherited: Props, owner?: Inline, generated?: Props) {
      if (typeof child === 'string') {
        runs.push({ text: child, css: inherited, owner })
        return
      }
      if (hidden.has(child.tag) ||
          child.tag === 'dialog' && !('open' in child.attrs) || child.tag === 'input' && !controlKind(child)) return
      const style = generated ?? styles(child, inherited)
      if (blockRow && (child.tag === 'td' || child.tag === 'th')) {
        style['flex-grow'] = style['flex-shrink'] = '0'
        style['flex-basis'] = 'auto'
      }
      if (style.display === 'none') return
      if (!generated && style.display !== 'contents') counters.apply(style)
      if (style.position === 'sticky') stickyChild = true
      if (style.position === 'fixed') {
        const i = fixedChildren.length
        const item = build(child, style, undefined, fixedChildren)
        item.viewportFixed = fixedChildren === fixed
        fixedChildren.splice(i, 0, item)
        // Auto insets use the static position in the original formatting
        // context. Leave a zero-size out-of-flow anchor when hoisting.
        const auto = (v?: string) => !v || v === 'auto'
        if (auto(style.left) && auto(style.right)) item.staticX = 0
        if (auto(style.top) && auto(style.bottom)) item.staticY = 0
        if (item.staticX != null || item.staticY != null) {
          children.push({ ...branch({ position: Position.Absolute, width: 0, height: 0 }), anchorFor: item })
        }
        return
      }
      if (style.display === 'contents') {
        contents(child, style, owner)
        return
      }
      if (child.tag === 'br' && row.length) {
        flushText()
        flushRow()
        return
      }
      if (child.tag === 'br') {
        runs.push({ text: '', css: style, br: true })
        return
      }
      const positioned = style.position === 'absolute'
      if (positioned && owner) {
        const item = build(child, style, css, fixedChildren)
        item.inlineAnchor = { x: 0, y: 0 }
        runs.push({ text: '', css: inherited, owner, anchor: item.inlineAnchor })
        anchored.push(item)
        return
      }
      const floating = style.float === 'left' || style.float === 'right'
      // Let the current line wrap beside the float before closing its anonymous row.
      if (!gridOrFlex && !positioned && floating) {
        children.push(build(child, style, undefined, fixedChildren))
        return
      }
      const inFlow = !gridOrFlex && !positioned
      if (inFlow && (style.display === 'inline' || style.display === 'inline list-item') && !replaced.has(child.tag)) {
        const box = generated ? owner : inlineBox(child, style, owner)
        const label = marker(child, style)
        if (label) visit(label + ' ', style, box)
        else if (!generated && !child.children.length) runs.push({ owner: box, text: '', css: style })
        contents(child, style, box)
        return
      }
      if (inFlow && (rowItems.has(style.display ?? '') || style.display === 'inline' || child.tag === 'input' || child.tag === 'textarea')) {
        flushText(true)
        const item = build(child, style, css, fixedChildren)
        item.within = owner
        row.push(item)
      } else {
        flushText()
        flushRow()
        children.push(build(child, style, css, fixedChildren))
      }
    }

    let fallback: Branch['measure']
    if (node.tag === 'svg' || node.tag === 'video' || node.tag === 'img' || node.tag === 'canvas') {
      intrinsic = imageSize(props, node, image)
      if (node.tag === 'img' && !image && node.attrs.alt) {
        // A replaced leaf with its own size has no Taffy children. Lay the
        // fallback text out inside the final content box, not a zero-size child.
        if (intrinsic || props.aspectRatio) fallback = paragraph([{ text: node.attrs.alt, css }], measureText, css)
        else visit(node.attrs.alt, css)
      }
    } else if (node.tag === 'select') {
      const label = selectedOptions(node).map(item => item.attrs.label || optionText(item)).join(', ')
      visit(label + ' ▾', css)
    } else if (node.tag === 'input' || node.tag === 'textarea') {
      if (kind === 'submit') visit(node.attrs.value || '提交', css)
    } else if (node.tag === 'details' && !('open' in node.attrs)) {
      const summary = node.children.find(child => typeof child !== 'string' && child.tag === 'summary')
      if (summary) visit(summary, css)
    } else {
      if (css['list-style-position'] === 'inside') {
        const label = marker(node, css)
        if (label) visit(label + ' ', css)
      }
      contents(node, css)
    }
    flushText()
    flushRow()
    children.push(...anchored)
    if (fixedChildren !== fixedParent) children.push(...fixedChildren)
    // Flex and grid use order-modified document order for layout and painting.
    // Keep the actual DOM in source order for scripts and keyboard traversal.
    if (gridOrFlex && children.some(child => child.css?.order)) {
      const order = (item: Branch) => Number.isInteger(Number(item.css?.order)) ? Number(item.css?.order) : 0
      children.sort((a, b) => order(a) - order(b))
    }
    // A button may get its height from flex stretch. Center the anonymous
    // content after grouping inline children, even without an explicit height.
    const button = node.tag === 'button' && props.display === Display.Block
    if (button) {
      props.display = Display.Flex
      props.flexDirection = FlexDirection.Column
      props.justifyContent = JustifyContent.Center
    }
    let relative = mixed
    if (props.aspectRatio && css['aspect-ratio']) {
      let sizes: { width: number; height: number } | undefined
      relative = applyRatio(props, css, parent, mainY, mixed, () => {
        if (sizes) return sizes
        if (!children.length) return { width: 0, height: 0 }
        // Measure the contents without feeding the ratio back into their
        // intrinsic contribution. The real branch reuses the same children.
        const style = { ...props }
        delete style.aspectRatio
        const probe = branch(style, children)
        computeBox(probe.id, mainY ? 'max-content' : 'min-content')
        const box = dimensions(probe.id)
        sizes = css['box-sizing'] === 'content-box' ? { width: box.contentWidth, height: box.contentHeight } : box
        tree.remove(probe.id)
        return sizes
      })
    }
    const inFlow = !parent?.display?.endsWith('flex') && !parent?.display?.endsWith('grid')
    const width = button && inFlow && (!css.width || css.width === 'auto') ? 'fit-content' : css.width
    if (inFlow && width === 'fit-content' && props.aspectRatio && css.height?.endsWith('%')) {
      // Cyclic percentages act as auto while measuring the parent's content.
      relative = { ...relative, ratio: { field: 'width', value: props.aspectRatio, borderBox: css['box-sizing'] !== 'content-box' } }
      delete props.aspectRatio
    }
    const item = branch(props, children, intrinsic)
    if (fallback) {
      item.measure = fallback
      item.textParent = node
    }
    if (relative) relativeSizes.set(item.id, relative)
    if (inFlow && width && !relative?.ratio && /^(fit|min|max)-content$/.test(width)) {
      // Block auto widths fill the row. Measure the two intrinsic constraints
      // once and clamp against the available margin box on each resize.
      let extra = 0
      function measure(mode: 'min-content' | 'max-content') {
        computeBox(item.id, mode)
        const rect = tree.getLayout(item.id)
        const edges = css['box-sizing'] === 'content-box'
          ? rect.paddingLeft + rect.paddingRight + rect.borderLeft + rect.borderRight : 0
        extra = edges + rect.marginLeft + rect.marginRight
        const result = rect.width - edges
        rect.free()
        return result
      }
      if (width === 'fit-content') {
        const min = measure('min-content'), max = measure('max-content')
        relativeSizes.set(item.id, { ...relative, width: available => Math.min(max, Math.max(min, available - extra)) })
      } else {
        const size = measure(width === 'min-content' ? 'min-content' : 'max-content')
        relativeSizes.set(item.id, { ...relative, width: () => size })
      }
    }
    // Fixed descendants are hoisted out of this branch into the viewport.
    // Generated numbers depend on earlier siblings, outside this subtree.
    const reusable = node.styleRevision != null && fixedParent.length === fixedStart && counters.revision === counterStart &&
      !(css.display === 'list-item' && css['list-style-position'] === 'inside')
    const result = { ...item, node, css, image, borders, stickyChild, revision: reusable ? node.subtreeRevision : undefined,
      positioned: props.position !== Position.Static }
    branches.set(node, result)
    return result
  }

  // Read physical edges once. CSS sizing and observation use the same
  // fractional content box, independently of pixel snapping during paint.
  function dimensions(id: bigint) {
    const rect = tree.unroundedLayout(id)
    const { width, height, paddingLeft, paddingTop } = rect
    const contentWidth = Math.max(0, width - paddingLeft - rect.paddingRight - rect.borderLeft - rect.borderRight)
    const contentHeight = Math.max(0, height - paddingTop - rect.paddingBottom - rect.borderTop - rect.borderBottom)
    rect.free()
    return { width, height, contentWidth, contentHeight, paddingLeft, paddingTop }
  }

  function observedSize(node: Element) {
    const item = branches.get(node)
    if (item) return dimensions(item.id)
  }

  // Taffy accepts percentages or pixels. Mixed lengths and ratios that
  // depend on a flexed dimension need the used box from the previous pass.
  function resolveSizes() {
    let changed = false
    for (const [id, size] of relativeSizes) {
      const parent = tree.parent(id)
      if (parent == null) continue
      const box = size.columns || size.gap || size.ratio ? dimensions(id) : undefined
      const values = resolveSize(size, dimensions(parent), box)
      const style = tree.getStyle(id)
      try {
        if (Object.entries(values).every(([key, value]) => typeof value === 'number' && style[key as keyof Style] === Math.fround(value))) continue
        Object.assign(style, values)
        tree.setStyle(id, style)
        changed = true
      } finally { style.free() }
    }
    return changed
  }

  // Taffy's content size measures overflow towards the right and bottom.
  // Reversed axes start at the other padding edge. Scroll containers also
  // include trailing padding after the last in-flow item's margin box.
  function metrics(item: Branch, rect: Layout, css: Props, insets?: (number | undefined)[]) {
    const clientWidth = Math.max(0, rect.width - rect.borderLeft - rect.borderRight)
    const clientHeight = Math.max(0, rect.height - rect.borderTop - rect.borderBottom)
    const contentWidth = Math.max(0, clientWidth - rect.paddingLeft - rect.paddingRight)
    const contentHeight = Math.max(0, clientHeight - rect.paddingTop - rect.paddingBottom)
    const flex = css.display === 'flex' || css.display === 'inline-flex'
    const axes = writingAxes(css['writing-mode'], css.direction)
    const mainY = !!css['flex-direction']?.startsWith('column') !== axes.vertical
    const reverse = !!css['flex-direction']?.endsWith('reverse')
    const wrap = css['flex-wrap'] === 'wrap-reverse'
    const left = axes.left !== (flex && (mainY ? wrap : reverse))
    const up = axes.up !== (flex && (mainY ? reverse : wrap))
    let scrollWidth = Math.max(clientWidth, left ? 0 : rect.contentWidth)
    let scrollHeight = Math.max(clientHeight, up ? 0 : rect.contentHeight)
    const padded = (clientWidth > contentWidth || clientHeight > contentHeight) &&
      [css['overflow-x'] ?? css.overflow, css['overflow-y'] ?? css.overflow].some(v => v === 'hidden' || v === 'auto' || v === 'scroll')
    if (left || up || padded) for (const child of item.children) {
      const box = tree.getLayout(child.id)
      const x = left ? rect.width - rect.borderRight - box.x : box.x + box.width - rect.borderLeft
      const y = up ? rect.height - rect.borderBottom - box.y : box.y + box.height - rect.borderTop
      const flow = padded && child.css?.position !== 'absolute' && child.css?.position !== 'fixed'
      const endX = left ? rect.paddingLeft + box.marginLeft : rect.paddingRight + box.marginRight
      const endY = up ? rect.paddingTop + box.marginTop : rect.paddingBottom + box.marginBottom
      scrollWidth = Math.max(scrollWidth, x + (flow ? Math.max(0, endX) : 0))
      scrollHeight = Math.max(scrollHeight, y + (flow ? Math.max(0, endY) : 0))
      box.free()
    }
    const scrollable = (axis: string) => /^(auto|scroll|hidden)$/.test(css[axis] ?? '') && !propagates(item.node!, css)
    const rangeX = scrollWidth > clientWidth && scrollable('overflow-x') ? (scrollWidth - clientWidth) * (left ? -1 : 1) : 0
    const rangeY = scrollHeight > clientHeight && scrollable('overflow-y') ? (scrollHeight - clientHeight) * (up ? -1 : 1) : 0
    return { clientWidth, clientHeight, contentWidth, contentHeight, scrollWidth, scrollHeight, rangeX, rangeY, insets,
      paddingLeft: rect.paddingLeft, paddingTop: rect.paddingTop,
      margins: rect.marginTop || rect.marginRight || rect.marginBottom || rect.marginLeft
        ? [rect.marginTop, rect.marginRight, rect.marginBottom, rect.marginLeft] : undefined }
  }

  let windowPort: Rect, sticky = false
  let snapAreas: Box[] | undefined
  function emit(item: Branch, layer: PaintLayer, parent: Origin, block = parent, inheritedOpacity = 1, pinned = false) {
    pinned ||= !!item.viewportFixed
    const opacity = inheritedOpacity * opacityOf(item.css)
    // Snapping both edges of a text run can shorten it by a pixel. Keep
    // the same fractional line width that Taffy used to measure its height.
    const rect = item.measure ? tree.unroundedLayout(item.id) : tree.getLayout(item.id)
    if (item.anchorFor) {
      if (item.anchorFor.staticX != null) item.anchorFor.staticX = block.x + rect.x
      if (item.anchorFor.staticY != null) item.anchorFor.staticY = block.y + rect.y
      rect.free()
      return
    }
    // Taffy already measures absolute offsets from the containing block. Static
    // wrappers in between contribute neither another offset nor an overflow clip.
    const absolute = item.css?.position === 'absolute' || item.css?.position === 'fixed'
    const origin: Origin = item.viewportFixed ? { x: 0, y: 0 } : absolute ? block : parent
    let x = item.staticX == null ? origin.x + rect.x : item.staticX + rect.marginLeft
    let y = item.staticY == null ? origin.y + rect.y : item.staticY + rect.marginTop
    let clip = origin.clip
    const { width, height } = rect
    const { node, css, image, measure } = item
    let insets: (number | undefined)[] | undefined
    if (css && (absolute || css.position === 'relative')) {
      const base = origin.metrics
      const anchor = item.inlineAnchor, inline = anchor?.base
      const w = inline?.width ?? (absolute ? base?.clientWidth : base?.contentWidth) ?? windowPort.width
      const h = inline?.height ?? (absolute ? base?.clientHeight : base?.contentHeight) ?? windowPort.height
      const left = inline?.x ?? origin.x + (origin.borders?.[3]?.size ?? 0)
      const top = inline?.y ?? origin.y + (origin.borders?.[0]?.size ?? 0)
      const spanX = width + rect.marginLeft + rect.marginRight, spanY = height + rect.marginTop + rect.marginBottom
      x = placed(x, css.left, css.right, left + rect.marginLeft, w, spanX, absolute)
      y = placed(y, css.top, css.bottom, top + rect.marginTop, h, spanY, absolute)
      const t = inset(css.top, h), r = inset(css.right, w), b = inset(css.bottom, h), l = inset(css.left, w)
      if (anchor) {
        x = (l != null ? left + l : r != null ? left + w - spanX - r : anchor.x) + rect.marginLeft
        y = (t != null ? top + t : b != null ? top + h - spanY - b : anchor.y) + rect.marginTop
      }
      const startX = l ?? (absolute ? x - left - rect.marginLeft : -(r ?? 0))
      const startY = t ?? (absolute ? y - top - rect.marginTop : -(b ?? 0))
      insets = [startY, r ?? (absolute ? w - spanX - startX : -startX),
        b ?? (absolute ? h - spanY - startY : -startY), startX]
    }
    if (css?.position === 'sticky' && parent.limits) {
      const limit = parent.limits
      let across = clip, down = clip
      while (across && across.stickyPort?.x == null) across = across.clip
      while (down && down.stickyPort?.y == null) down = down.clip
      const w = across?.stickyPort?.width ?? windowPort.width, h = down?.stickyPort?.height ?? windowPort.height
      insets = [inset(css.top, h), inset(css.right, w), inset(css.bottom, h), inset(css.left, w)]
      if (!down && !pinned && (css.top || css.bottom)) sticky = true
      x = stickyAxis(x, width, css.left, css.right, across?.stickyPort?.x ?? 0, across?.stickyPort?.width ?? windowPort.width,
        limit.x + rect.marginLeft, limit.x + limit.width - rect.marginRight)
      y = stickyAxis(y, height, css.top, css.bottom, down?.stickyPort?.y ?? (pinned ? 0 : windowPort.y), down?.stickyPort?.height ?? windowPort.height,
        limit.y + rect.marginTop, limit.y + limit.height - rect.marginBottom)
    }
    const matrix = css ? transform(origin.matrix, css, x, y, width, height) : origin.matrix
    let content: Rect | undefined
    const styledField = node?.tag === 'textarea' || node?.tag === 'input' &&
      (css?.appearance === 'none' || css?.outline === 'none' || css?.border === 'none' || css?.border === '0')
    if (image || node?.tag === 'img' || node?.tag === 'svg' || node?.tag === 'canvas' || styledField) {
      const left = rect.paddingLeft + rect.borderLeft
      const top = rect.paddingTop + rect.borderTop
      content = { x: x + left, y: y + top,
        width: Math.max(0, width - left - rect.paddingRight - rect.borderRight),
        height: Math.max(0, height - top - rect.paddingBottom - rect.borderBottom) }
    }
    const dimensions = node && css ? metrics(item, rect, css, insets) : undefined
    // Root scrolling has already been applied to the viewport.
    const scroll = node === body.parent ? undefined : node?.scroll
    const limits = item.stickyChild && dimensions ? {
      x: x + rect.borderLeft + rect.paddingLeft - (scroll?.x ?? 0),
      y: y + rect.borderTop + rect.paddingTop - (scroll?.y ?? 0),
      width: dimensions.contentWidth + Math.abs(dimensions.rangeX),
      height: dimensions.contentHeight + Math.abs(dimensions.rangeY),
    } : node ? undefined : parent.limits
    rect.free()
    if (node && css) {
      if (css.clip && (css.position === 'absolute' || css.position === 'fixed')) {
        const edges = /^rect\(([^()]+)\)$/i.exec(css.clip)?.[1]?.trim().split(/\s*,\s*|\s+/)
        if (edges?.length === 4 && edges.every(edge => edge === 'auto' || Number.isFinite(px(edge, NaN)))) {
          const left = px(edges[3]), top = px(edges[0])
          clip = place<Clip>({ x: x + left, y: y + top, width: Math.max(0, px(edges[1], width) - left),
            height: Math.max(0, px(edges[2], height) - top), radius: 0, clip }, matrix)
        }
      }
      const radius = corners(css['border-radius'], width, height)
      const background = css['background-image']?.startsWith('linear-gradient(') ? css['background-image']
        : css['background-color']?.toLowerCase() === 'currentcolor' ? css.color ?? 'black' : css['background-color']
      const visible = css.visibility !== 'hidden' && width > 0 && height > 0
      const mask = visible ? imageLayer(css, 'mask') : undefined
      const box: Box = {
        metrics: dimensions,
        container: origin.node,
        node, x, y, width, height, clip, radius, image, content, color: css.color, opacity, fixed: pinned,
        objectFit: css['object-fit'], shadow: css['box-shadow'],
        mask, backgroundImage: visible ? imageLayer(css, 'background') : undefined,
        inert: css['pointer-events'] === 'none' || css.visibility === 'hidden',
        field: controlKind(node) === 'text',
        check: isCheckable(node) && css.appearance !== 'none' ? node.attrs.type?.toLowerCase() === 'radio' ? 'radio' : 'checkbox' : undefined,
        fieldStyle: styledField ? typography(css) : undefined,
        background: !background || (!mask && imageURL(css['mask-image'])) ||
          /^(?:none|transparent|0\s+0$|url\(|radial-gradient\()/.test(background)
          ? undefined : background,
        borders: item.borders,
      }
      place(box, matrix)
      if (css['scroll-snap-align'] && css['scroll-snap-align'] !== 'none') (snapAreas ??= []).push(box)
      // Visibility affects painting and hit testing, not geometry or explicitly visible descendants.
      if (visible && css['mask-image']?.startsWith('linear-gradient(')) {
        box.gradientMask = { source: css['mask-image'], count: 1 }
      }
      if (visible && css['backdrop-filter']) {
        const blur = px(/^blur\(([^()]+)\)$/.exec(css['backdrop-filter'])?.[1])
        if (blur > 0) box.backdropBlur = Math.min(blur, 128)
      }
      if (css.visibility === 'hidden') box.hidden = true
      if (visible && node.tag === 'svg') box.icon = graphics(node, css)
      layer.items.push(box)
      const label = css['list-style-position'] !== 'inside' && marker(node, css)
      if (label && visible) {
        const face = typography(css)
        const size = measureText(label, face.font, face.spacing)
        layer.items.push(placeText({ ...face, text: label, width: size, x: x - size - px(css['font-size'], 16) / 2,
          y: y + (dimensions?.paddingTop ?? 0) + face.height / 2, clip, fixed: pinned, opacity }, matrix))
      }
      const clipX = css['overflow-x'] && css['overflow-x'] !== 'visible' && !propagates(node, css)
      const clipY = css['overflow-y'] && css['overflow-y'] !== 'visible' && !propagates(node, css)
      if (scroll) {
        scroll.x = constrainScroll(scroll.x, dimensions?.rangeX)
        scroll.y = constrainScroll(scroll.y, dimensions?.rangeY)
      }
      if ((clipX || clipY) && dimensions) {
        box.metrics!.clips = true
        const left = box.borders?.[3]?.size ?? 0, top = box.borders?.[0]?.size ?? 0
        const stickyPort: Partial<Rect> = {}
        if (clipX && css['overflow-x'] !== 'clip') {
          stickyPort.x = x + left + dimensions.paddingLeft
          stickyPort.width = dimensions.contentWidth
        }
        if (clipY && css['overflow-y'] !== 'clip') {
          stickyPort.y = y + top + dimensions.paddingTop
          stickyPort.height = dimensions.contentHeight
        }
        clip = place<Clip>({ x: x + left, y: y + top, width: dimensions.clientWidth, height: dimensions.clientHeight,
          radius, fixed: pinned, clip, stickyPort, scrollport: node, axis: clipX && clipY ? undefined : clipX ? 'x' : 'y' }, matrix)
      }
    }
    if (measure) {
      if (content) {
        x = content.x
        y = content.y
        clip = place<Clip>({ ...content, radius: 0, fixed: pinned, clip }, matrix)
      }
      const column = item.column
      const { fragments } = measure(column ? height : content?.width ?? width)
      const rectsByOwner = inlineRects(fragments, column ? 0 : x, column ? 0 : y)
      // Convert logical line coordinates before hit testing or applying CSS
      // transforms. Reversing column order must never mirror the glyphs.
      function physical(rect: Rect) {
        if (!column) return rect
        return { x: x + (column.left ? width - rect.y - rect.height : rect.y),
          y: y + (column.up ? height - rect.x - rect.width : rect.x), width: rect.height, height: rect.width }
      }
      if (column) for (const { anchor } of fragments) if (anchor) {
        const point = physical({ x: anchor.x, y: anchor.y, width: 0, height: 0 })
        anchor.x = point.x
        anchor.y = point.y
        if (anchor.base) anchor.base = physical(anchor.base)
      }
      for (const [owner, rects] of rectsByOwner) {
        const css = owner.css, hidden = css.visibility === 'hidden'
        for (const rect of rects) {
          let borders = owner.borders
          if (borders && rects.length > 1) borders = [borders[0], rect === rects.at(-1) ? borders[1] : undefined,
            borders[2], rect === rects[0] ? borders[3] : undefined]
          const box: Box = { node: owner.node, inline: true, container: owner.parent?.node ?? item.textParent, ...physical(rect), clip, fixed: pinned, hidden,
            inert: hidden || css['pointer-events'] === 'none', radius: corners(css['border-radius'], rect.width, rect.height),
            opacity: opacity * owner.opacity, background: css['background-color'], borders }
          layer.items.push(place(box, matrix))
        }
      }
      for (const line of fragments) {
        const alpha = opacity * (line.owner?.opacity ?? 1)
        let left = x + line.x, mid = y + line.y, placement = matrix
        if (column) {
          const cx = x + (column.left ? width - line.y : line.y)
          const top = y + (column.up ? height - line.x - line.width : line.x)
          if (line.atom != null || line.upright) {
            left = cx - (line.atom != null ? line.height : measureText(line.text, line.font, line.spacing)) / 2
            mid = top + line.width / 2
          } else {
            const turn: Matrix = column.up ? [0, -1, 1, 0, cx, top + line.width] : [0, 1, -1, 0, cx, top]
            placement = matrix ? multiply(matrix, turn) : turn
            left = mid = 0
          }
        }
        if (line.atom != null) {
          const child = item.children[line.atom]!
          emit(child, layer.child(child.css!), { x: left, y: mid - (column ? line.width : line.height) / 2, node: line.owner?.node ?? item.textParent, clip, limits, matrix }, block, alpha, pinned)
          continue
        }
        if (line.hidden || !line.text) continue
        const drawing: Text & Rect = { owner: line.owner?.node ?? item.textParent, width: line.width, height: line.height,
          text: line.text, override: line.override, font: line.font, spacing: line.spacing,
          color: line.color, x: left, y: mid, clip, opacity: alpha, fixed: pinned }
        if (column) {
          const bounds = fontBounds(line)
          const area = physical({ x: line.x, y: line.y + bounds.top, width: line.width, height: bounds.height })
          drawing.column = { ...area, up: column.up, matrix }
        }
        layer.items.push(placeText(drawing, placement))
      }
    }
    if (measure || !item.children.length) return
    const here = { x: x - (scroll?.x ?? 0), y: y - (scroll?.y ?? 0), node: node ?? parent.node, clip, limits, metrics: dimensions, borders: item.borders, matrix }
    for (const child of item.children) {
      emit(child, child.css ? layer.child(child.css, css) : layer, here, item.positioned ? here : block, opacity, pinned)
    }
  }

  let viewport: Branch | undefined
  function discard(item: Branch) {
    if (retained.has(item)) return
    if (item.node && branches.get(item.node) === item) branches.delete(item.node)
    relativeSizes.delete(item.id)
    tree.remove(item.id)
    for (const child of item.children) discard(child)
  }
  function update(next: typeof styles) {
    styles = next
    graphics = svgGraphics(styles)
    ordinals.clear()
    counters = new Counters()
    root = body.parent ? styles(body.parent, {}) : {}
    const previous = viewport
    viewport = undefined
    fixed.length = 0
    const style = body.parent ? root : styles(body, root)
    if (style.display !== 'none') {
      // The viewport is the containing block for fixed headers, even inside a scroller.
      counters.apply(style)
      const content = build(body.parent ?? body, style)
      viewport = branch({ display: Display.Block }, [content, ...fixed])
    }
    if (previous) discard(previous)
    retained.clear()
  }

  let laidOut: { width: number; height: number; viewport: Branch } | undefined
  function compute(width: number, height: number, scrollY = 0): Frame {
    windowPort = { x: 0, y: scrollY, width, height }
    sticky = false
    snapAreas = undefined
    const drawings: Drawing[] = []
    const boxes: Box[] = []
    const scrollX = body.parent?.scroll?.x ?? 0
    if (viewport && (laidOut?.viewport !== viewport || laidOut.width !== width || laidOut.height !== height)) {
      const id = viewport.id
      const style = new Style({ display: Display.Block, width, height: height || 'auto' })
      try { tree.setStyle(id, style) } finally { style.free() }
      computeBox(id, width, height)
      // Bound feedback from nested percentage sizes and shrink-to-fit parents.
      for (let pass = 0; pass < 3 && resolveSizes(); pass++) computeBox(id, width, height)
      laidOut = { width, height, viewport }
    }
    if (viewport) {
      const root = new PaintLayer()
      emit(viewport, root, { x: -scrollX, y: 0 })
      root.flatten(boxes, drawings)
    }
    const targets = boxes.filter(isTarget)
    let extent = Math.max(px(root.height, 0, height), px(root['min-height'], 0, height))
    let scrollWidth = Math.max(width, px(root.width, 0, width), px(root['min-width'], 0, width))
    for (const box of boxes) {
      if (box.fixed) continue
      let clip = box.clip
      while (clip?.axis === 'x') clip = clip.clip
      const local = box.placement?.local
      if (!clip) extent = Math.max(extent, box.y + box.height, local ? local.y + local.height : 0)
      clip = box.clip
      while (clip?.axis === 'y') clip = clip.clip
      if (!clip) scrollWidth = Math.max(scrollWidth, box.x + box.width + scrollX, local ? local.x + local.width + scrollX : 0)
    }
    const background = root['background-color'] ?? boxes.find(box => box.node === body)?.background
    const rangeRects = (node: Element, from: number, to: number) => textRects(drawings, node, from, to, measureText)
    return { drawings, boxes, height: extent, scrollWidth, targets, rangeRects, sticky, snapAreas,
      background: background?.includes('gradient(') ? undefined : background }
  }
  return { update, compute, observedSize, dispose: () => tree.free() }
}

function corners(value: string | undefined, width: number, height: number) {
  if (!value) return 0
  const limit = Math.min(width, height) / 2
  const radii = words(value.split('/')[0]!).slice(0, 4).map(r => Math.max(0, Math.min(limit, px(r, 0, width))))
  return radii.length > 1 ? radii : radii[0] ?? 0
}

// Use the painted line breaks, including clipping and wrapping, for text ranges.
// Only the two partial ends need another font measurement.
function textRects(drawings: Drawing[], root: Element, from: number, to: number, measure: MeasureText) {
  const text = textOf(root)
  const rects: (Rect & { fixed?: boolean })[] = []
  let offset = 0, previous: Text | undefined
  for (const line of drawings) {
    if (!('text' in line) || !line.owner || !line.height || !line.width) continue
    let node: Element | undefined = line.owner
    while (node && node !== root) node = node.parent
    if (!node) continue
    const start = Math.max(offset, text.indexOf(line.text, offset))
    const end = start + line.text.length
    offset = end
    if (start > to || end < from || (from !== to && (end === from || start === to))) continue
    const advance = (index: number) => measure(line.text.slice(0, index - start), line.font, line.spacing)
    const left = from <= start ? 0 : advance(from)
    const local = line.placement?.local, column = line.column
    const right = to >= end ? column?.height ?? local?.width ?? line.width : advance(to)
    const extent = Math.max(0, right - left)
    const part = column
      ? { x: column.x, y: column.y + (column.up ? column.height - right : left), width: column.width, height: extent }
      : { x: (local?.x ?? line.x) + left, y: local?.y ?? line.y - line.height / 2,
        width: extent, height: local?.height ?? line.height }
    const matrix = column ? column.matrix : line.placement?.matrix
    const area = matrix ? transformed(part, matrix) : part
    // Consecutive upright and rotated runs on the same column contribute
    // one selection rectangle, including any intervening collapsed space.
    if (column && previous?.column?.x === column.x && previous.owner === line.owner) {
      extend(rects.at(-1)!, area)
    } else rects.push({ ...area, fixed: line.fixed })
    previous = line
    if (end >= to) break
  }
  return rects
}
