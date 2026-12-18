import type { Image } from '@napi-rs/canvas'
import { control, type Element } from '../dom/index.ts'
import {
  Display, FlexDirection, FlexWrap, JustifyContent, loadTaffy, Style, TaffyTree, type StylePropertyValues,
} from 'taffy-layout'
import { px, type Props, type styleSheet } from './style.ts'
import type { MeasureText } from './text.ts'
import { paragraph, typography, type Run } from './inline.ts'
import { border, boxStyle, sides } from './taffy.ts'

await loadTaffy()

export type Rect = { x: number; y: number; width: number; height: number }
type Clip = Rect & { radius: number; clip?: Clip; opacity?: number }
export type Box = Clip & {
  node: Element; background?: string; image?: Image; content?: Rect; field?: boolean; color?: string
  fieldStyle?: ReturnType<typeof typography>
  shadow?: string; fill?: string; inert?: boolean
  borders?: ReturnType<typeof border>[]
}
type Text = { text: string; x: number; y: number; font: string; color: string; spacing: string; clip?: Clip; opacity?: number }
export type Drawing = Box | Text
export type Images = ReadonlyMap<string, Image>
type Measure = (width: number) => { width: number; height: number }
type Branch = {
  id: bigint; children: Branch[]; node?: Element; css?: Props; image?: Image; measure?: ReturnType<typeof paragraph>
}

const hidden = new Set(['script', 'style', 'link', 'template', 'meta', 'noscript', 'map', 'area', 'source', 'track'])
const inline = new Set(['inline', 'contents'])
const rowItems = new Set(['inline-block', 'inline-flex', 'inline-grid'])

function imageSize(props: StylePropertyValues, node: Element, image?: Image) {
  const view = node.tag === 'svg' ? node.attrs.viewBox?.split(/[ ,]+/).map(Number) : undefined
  const width = Number(node.attrs.width) || image?.width || view?.[2]
  const height = Number(node.attrs.height) || image?.height || view?.[3]
  if (props.width === 'auto') delete props.width
  if (props.height === 'auto') delete props.height
  props.itemIsReplaced = true
  if (width && height && width > 0 && height > 0 && width <= 16384 && height <= 16384) {
    if (node.tag !== 'svg' && props.width == null && props.maxWidth && !props.aspectRatio && !props.height) {
      // The intrinsic ratio applies to the width *after* max-width has limited it.
      props.width = width
      return (available: number) => {
        const actual = Math.min(width, available)
        return { width: actual, height: actual * height / width }
      }
    }
    props.aspectRatio ??= width / height
  }
  if (width && width > 0 && width <= 16384 && props.width == null) props.width = width
  if (!props.aspectRatio && height && height > 0 && height <= 16384) props.height ??= height
}

export function layout(body: Element, width: number, styles: ReturnType<ReturnType<typeof styleSheet>>,
  images: Images, measureText: MeasureText, height = 0) {
  const root = body.parent ? styles(body.parent, {}) : {}
  const tree = new TaffyTree()
  const drawings: Drawing[] = []
  const boxes: Box[] = []

  function branch(props: StylePropertyValues, children: Branch[] = [], measure?: Measure): Branch {
    const style = new Style(props)
    try {
      const id = measure ? tree.newLeafWithContext(style, measure)
        : children.length ? tree.newWithChildren(style, children.map(child => child.id)) : tree.newLeaf(style)
      return { id, children }
    } finally { style.free() }
  }

  function build(node: Element, css: Props): Branch {
    const props = boxStyle(css)
    if (node.tag === 'button' && css.height && props.display === Display.Block) {
      props.display = Display.Flex
      props.flexDirection = FlexDirection.Column
      props.justifyContent = JustifyContent.Center
    }
    const gridOrFlex = props.display === Display.Grid || props.display === Display.Flex
    const children: Branch[] = []
    const src = node.tag === 'img' ? node.attrs.src : node.tag === 'video' ? node.attrs.poster : undefined
    const image = src ? images.get(src) : undefined
    const kind = control(node)
    if (node.tag === 'textarea') {
      const rows = Math.max(1, Math.min(100, parseInt(node.attrs.rows ?? '', 10) || 2))
      props.width ??= 320
      props.maxWidth ??= '100%'
      props.height ??= typography(css).height * rows
    } else if (node.tag === 'input') {
      if (kind !== 'submit') props.width ??= 320
      if (kind === 'submit' && !props.width) {
        props.minWidth ??= 96
        props.paddingLeft ??= 14
        props.paddingRight ??= 14
      }
      props.height ??= 44
      props.maxWidth ??= '100%'
    }
    let runs: Run[] = []
    let row: Branch[] = []
    function flushText() {
      if (runs.some(run => run.br || run.text.trim())) {
        const measure = paragraph(runs, measureText, css['text-align'])
        const text = { ...branch({ display: Display.Block }, [], measure), measure }
        if (row.length) row.push(text)
        else children.push(text)
      }
      runs = []
    }
    function flushRow() {
      if (!row.length) return
      const align = css['text-align']
      const justifyContent = align === 'center' ? JustifyContent.Center
        : align === 'right' ? JustifyContent.FlexEnd : JustifyContent.FlexStart
      children.push(branch({ display: Display.Flex, flexWrap: FlexWrap.Wrap, justifyContent }, row))
      row = []
    }
    function visit(child: Element | string, inherited: Props, owner?: Element) {
      if (typeof child === 'string') {
        runs.push({ text: child, css: inherited, owner })
        return
      }
      if (hidden.has(child.tag) || 'hidden' in child.attrs ||
          child.tag === 'dialog' && !('open' in child.attrs) || child.tag === 'input' && !control(child) && child.attrs.type !== 'password') return
      const style = styles(child, inherited)
      if (style.display === 'none') return
      if (style.display === 'contents') {
        for (const part of child.children) visit(part, style, owner)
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
      const positioned = style.position === 'absolute' || style.position === 'fixed'
      if (!gridOrFlex && !positioned && inline.has(style.display ?? '') && child.tag !== 'input' && child.tag !== 'textarea') {
        for (const part of child.children) visit(part, style, owner?.tag === 'a' ? owner : child)
        return
      }
      flushText()
      if (!gridOrFlex && !positioned && (rowItems.has(style.display ?? '') || child.tag === 'input' || child.tag === 'textarea')) {
        row.push(build(child, style))
      } else {
        flushRow()
        children.push(build(child, style))
      }
    }

    let intrinsic: Measure | undefined
    if (node.tag === 'svg' || node.tag === 'video' || node.tag === 'img') {
      intrinsic = imageSize(props, node, image)
      if (node.tag === 'img' && !image && node.attrs.alt && !props.aspectRatio) visit(node.attrs.alt, css)
    } else if (node.tag === 'input' || node.tag === 'textarea') {
      if (kind === 'submit') visit(node.attrs.value || '提交', css)
    } else if (node.tag === 'details' && !('open' in node.attrs)) {
      const summary = node.children.find(child => typeof child !== 'string' && child.tag === 'summary')
      if (summary) visit(summary, css)
    } else {
      for (const child of node.children) visit(child, css)
    }
    flushText()
    flushRow()
    return { ...branch(props, children, intrinsic), node, css, image }
  }

  function emit(item: Branch, originX: number, originY: number, clip?: Clip, inheritedOpacity = 1) {
    const alpha = Number(item.css?.opacity ?? 1)
    const opacity = inheritedOpacity * (Number.isFinite(alpha) ? Math.max(0, Math.min(1, alpha)) : 1)
    if (!opacity || item.css?.visibility === 'hidden') return
    const rect = tree.getLayout(item.id)
    const x = originX + rect.x, y = originY + rect.y
    const { width, height } = rect
    const { node, css, image, measure } = item
    let content: Rect | undefined
    if (image || node?.tag === 'textarea') {
      const left = rect.paddingLeft + rect.borderLeft
      const top = rect.paddingTop + rect.borderTop
      content = { x: x + left, y: y + top,
        width: Math.max(0, width - left - rect.paddingRight - rect.borderRight),
        height: Math.max(0, height - top - rect.paddingBottom - rect.borderBottom) }
    }
    rect.free()
    if (node && css) {
      const radius = Math.max(0, Math.min(width / 2, height / 2, px(css['border-radius']?.split(' ')[0], 0, width)))
      const background = css['background-color']
      const box: Box = {
        node, x, y, width, height, clip, radius, image, content, color: css.color, opacity,
        shadow: css['box-shadow'], fill: css.fill, inert: css['pointer-events'] === 'none',
        field: node.tag === 'textarea' || control(node) === 'text' || node.tag === 'input' && node.attrs.type === 'password',
        fieldStyle: node.tag === 'textarea' ? typography(css) : undefined,
        background: !background || /^(?:none|transparent|url\(|(?:linear|radial)-gradient\()/.test(background)
          ? undefined : background,
        borders: sides.map(side => border(css, side)),
      }
      boxes.push(box)
      drawings.push(box)
      if (['hidden', 'clip', 'auto', 'scroll'].includes(css.overflow ?? '')) clip = box
    }
    if (measure) {
      for (const line of measure(width).fragments) {
        const left = x + line.x, mid = y + line.y
        if (line.owner) {
          const box: Box = { node: line.owner, x: left, y: mid - line.height / 2, width: line.width,
            height: line.height, radius: 0, clip }
          boxes.push(box)
          drawings.push(box)
        }
        drawings.push({ text: line.text, font: line.font, spacing: line.spacing,
          color: line.color, x: left, y: mid, clip, opacity })
      }
    }
    for (const child of item.children) emit(child, x, y, clip, opacity)
  }

  try {
    const style = styles(body, root)
    if (style.display !== 'none' && !('hidden' in body.attrs)) {
      const viewport = branch({ display: Display.Block, width, height: height || 'auto' }, [build(body, style)])
      tree.computeLayoutWithMeasure(viewport.id, { width, height: height || 'max-content' },
        (known, space, _id, measure: Measure, style) => {
          style.free()
          const max = space.width === 'min-content' ? 0 : space.width === 'max-content' ? Infinity : space.width
          const size = measure(known.width ?? max)
          return { width: known.width ?? size.width, height: known.height ?? size.height }
        })
      emit(viewport, 0, 0)
    }
  } finally { tree.free() }
  const targets = boxes.filter(({ node, inert }) => !inert && !('disabled' in node.attrs) &&
    (node.tag === 'a' || node.tag === 'button' || node.tag === 'summary' || control(node) === 'text' || control(node) === 'submit'))
  let extent = 0
  for (const box of boxes) if (!box.clip) extent = Math.max(extent, box.y + box.height)
  return { drawings, boxes, height: extent, targets, background: root['background-color'] ?? boxes[0]?.background }
}

export function contains(rect: Rect & { clip?: Clip }, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height &&
    (!rect.clip || contains(rect.clip, x, y))
}
