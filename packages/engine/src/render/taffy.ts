import {
  AlignContent, AlignItems, AlignSelf, BoxSizing, Clear, Direction, Display, FlexDirection, FlexWrap, Float, JustifyContent,
  GridAutoFlow, Overflow, Position, type Dimension, type GridPlacement, type GridTemplateArea, type StylePropertyValues, type TrackSizingFunction,
} from 'taffy-layout'
import { calculatedLength, containingBlock, definiteSize, px, words, writingAxes, type Props } from './style.ts'

function dimension(value?: string): Dimension | undefined {
  if (!value || value === 'auto') return value === 'auto' ? value : undefined
  if (/^-?(?:\d*\.)?\d+%$/.test(value) && Math.abs(parseFloat(value)) <= 10000) return value as Dimension
  const number = px(value, NaN)
  if (Number.isFinite(number)) return number
}

function track(token: string): TrackSizingFunction | undefined {
  const range = /^minmax\(\s*([^, ]+)\s*,\s*([^, ]+)\s*\)$/.exec(token)
  const end = range?.[2] ?? token
  const fraction = /^(?:\d*\.)?\d+fr$/.test(end) && parseFloat(end) < 10000
  const max = fraction ? end as `${number}fr` : dimension(end)
  const min = range ? dimension(range[1]) : fraction ? 'auto' : dimension(end)
  if (min != null && max != null) return { min, max }
}

function placement(value?: string): GridPlacement | undefined {
  if (!value || value === 'auto') return
  // Taffy uses line zero for a named area with no explicit line number.
  if (/^[a-z_][\w-]*$/i.test(value) && !/^(initial|unset|inherit|revert|span)$/.test(value)) return { ident: value, line: 0 }
  const span = /^span\s+(\d+)$/.exec(value)
  const line = Number(span?.[1] ?? value)
  if (!line || !Number.isInteger(line) || Math.abs(line) > 64) return
  return span ? { span: line } : line
}

function tracks(source: string) {
  const values: TrackSizingFunction[] = []
  for (const token of words(source.replace(/\s*([,(])\s*|\s+(?=\))/g, '$1'))) {
    const repeat = /^repeat\(\s*(\d+)\s*,\s*(\S+)\s*\)$/.exec(token)
    const count = Number(repeat?.[1] ?? 1)
    const value = track(repeat?.[2] ?? token)
    if (!value || count < 1 || values.length + count > 64) return
    for (let i = 0; i < count; i++) values.push(value)
  }
  return values
}

function templateAreas(source: string) {
  const rows = [...source.matchAll(/"([^"]*)"|'([^']*)'/g)].map(row => (row[1] ?? row[2]!).trim().split(/\s+/))
  const columns = rows[0]?.length
  if (!columns || columns > 64 || rows.length > 64) return
  const areas = new Map<string, GridTemplateArea>()
  for (const [r, row] of rows.entries()) {
    if (row.length !== columns) return
    for (const [c, name] of row.entries()) {
      if (/^\.+$/.test(name)) continue
      if (!/^[\w-]+$/.test(name)) return
      const area = areas.get(name)
      if (!area) areas.set(name, { name, rowStart: r + 1, rowEnd: r + 2, columnStart: c + 1, columnEnd: c + 2 })
      else {
        area.rowEnd = r + 2
        area.columnStart = Math.min(area.columnStart, c + 1)
        area.columnEnd = Math.max(area.columnEnd, c + 2)
      }
    }
  }
  // Non-rectangular areas invalidate the entire declaration.
  for (const a of areas.values()) {
    for (let r = a.rowStart; r < a.rowEnd; r++) {
      for (let c = a.columnStart; c < a.columnEnd; c++) if (rows[r - 1]![c - 1] !== a.name) return
    }
  }
  return { gridTemplateAreas: [...areas.values()], gridTemplateAreaRowCount: rows.length, gridTemplateAreaColumnCount: columns }
}

function keyword<T extends number>(map: Record<string, T | string>, value?: string): T | undefined {
  if (!value) return
  const name = value.replace(/(^|-)([a-z])/g, (_, __, letter) => letter.toUpperCase())
  const item = map[name]
  if (typeof item === 'number') return item
}

const sides = ['top', 'right', 'bottom', 'left'] as const
const dimensions = ['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
  'flex-basis', 'column-gap', 'row-gap', ...sides].map(name => [name, name.replace(/-(.)/, (_, c) => c.toUpperCase())] as const)
const edges = ['Top', 'Right', 'Bottom', 'Left'] as const

export function border(css: Props, side: typeof sides[number]) {
  const key = 'border-' + side
  const value = css[key]
  if (!value && !css[key + '-style']) return
  const tokens = value ? words(value) : []
  const line = tokens.find(word => /^(none|hidden|solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(word))
  const style = css[key + '-style'] ?? line
  if (!style || style === 'none' || style === 'hidden') return
  const length = tokens.find(word => /^(0|[\d.]+px|thin|medium|thick)$/.test(word))
  const width = css[key + '-width'] ?? length ?? 'medium'
  const size = width === 'medium' ? 3 : width === 'thin' ? 1 : width === 'thick' ? 5 : px(width)
  if (size <= 0) return
  const color = css[key + '-color'] ?? tokens.find(word => word !== line && word !== length)
  return { size, color: color && color.toLowerCase() !== 'currentcolor' ? color : css.color ?? 'black' }
}

// Mixed lengths need the used containing width. Tracks and gaps instead
// refer to the grid's own content box, after subtracting padding and borders.
export type RelativeSize = {
  width?: (available: number) => number | undefined
  basis?: string
  vertical?: boolean
  edges?: [string, string][]
  ratio?: {
    field: 'width' | 'height' | 'minWidth' | 'minHeight'
    value: number
    borderBox: boolean
    min?: Dimension
    max?: Dimension
  }
  columns?: string
  gap?: string
  last?: number
}
type MeasuredSize = { width: number; height: number; contentWidth: number; contentHeight: number }

export function resolveSize(size: RelativeSize, parent: MeasuredSize, box?: MeasuredSize) {
  const available = parent.contentWidth
  const content = box?.contentWidth ?? 0
  const props: StylePropertyValues = {}
  if (size.ratio && box) {
    const { field, value, borderBox, min, max } = size.ratio
    const width = borderBox ? box.width : box.contentWidth
    const height = borderBox ? box.height : box.contentHeight
    props[field] = limit(field === 'width' || field === 'minWidth' ? height * value : width / value, min, max)
  }
  const width = size.width?.(available)
  if (width != null) props.width = Math.max(0, Math.min(16384, width))
  if (size.basis) {
    const basis = calculatedLength(size.basis, size.vertical ? parent.contentHeight : available)
    if (basis != null) props.flexBasis = Math.max(0, Math.min(16384, basis))
  }
  if (size.edges) for (const [field, value] of size.edges) {
    const n = calculatedLength(value, available)
    if (n != null) Object.assign(props, { [field]: Math.min(16384, Math.max(field.startsWith('margin') ? -16384 : 0, n)) })
  }
  if (size.gap) {
    const gap = calculatedLength(size.gap, content)
    if (gap != null) props.columnGap = Math.max(0, Math.min(16384, gap))
  }
  if (size.columns) {
    const length = calculatedLength(size.columns, content)
    if (length != null && length !== size.last) {
      size.last = length
      const fixed = Math.max(0, Math.min(16384, length))
      props.gridAutoColumns = [{ min: fixed, max: fixed }]
    }
  }
  return props
}

// Only pass validated values across the WASM boundary. Taffy's default display is flex.
export function boxStyle(css: Props, parent?: Props) {
  const position = css.position === 'fixed' ? Position.Absolute : keyword(Position, css.position) ?? Position.Static
  const props: StylePropertyValues = {
    display: keyword(Display, css.display?.replace('inline-', '')) ?? Display.Block,
    // Taffy's Sticky establishes a containing block without applying insets.
    position: position === Position.Static && containingBlock(css) ? Position.Sticky : position,
  }
  // Leave defaults to Taffy. Every supplied field is decoded across WASM.
  const axes = writingAxes(css['writing-mode'], css.direction)
  if (axes.left) props.direction = Direction.Rtl
  if (css.float) props.float = keyword(Float, css.float)
  if (css.clear) props.clear = keyword(Clear, css.clear)
  if (css['box-sizing'] === 'content-box') props.boxSizing = BoxSizing.ContentBox
  // Taffy has no Auto. Hidden has the same sizing behavior without reserving a scrollbar.
  const x = css['overflow-x'], y = css['overflow-y']
  if (x) props.overflowX = x === 'auto' ? Overflow.Hidden : keyword(Overflow, x)
  if (y) props.overflowY = y === 'auto' ? Overflow.Hidden : keyword(Overflow, y)
  if (css['flex-direction']) props.flexDirection = keyword(FlexDirection, css['flex-direction'])
  if (css['flex-wrap']) props.flexWrap = keyword(FlexWrap, css['flex-wrap'])
  if (css['align-items']) props.alignItems = keyword(AlignItems, css['align-items'])
  if (css['justify-items']) props.justifyItems = keyword(AlignItems, css['justify-items'])
  if (css['align-self']) props.alignSelf = keyword(AlignSelf, css['align-self'])
  if (css['justify-self']) props.justifySelf = keyword(AlignSelf, css['justify-self'])
  if (css['justify-content']) props.justifyContent = keyword(JustifyContent, css['justify-content'])
  if (css['align-content']) props.alignContent = keyword(AlignContent, css['align-content'])
  // Intrinsic sizes are not auto. Flex/grid stretch applies only to an
  // auto-sized cross axis, even when the parent has very little space.
  const outer = parent?.['writing-mode'] ? writingAxes(parent['writing-mode'], parent.direction) : undefined
  const column = !!parent?.['flex-direction']?.startsWith('column')
  const mainY = column !== !!outer?.vertical
  if (parent && /^(inline-)?(flex|grid)$/.test(parent.display ?? '')) {
    const grid = parent.display!.endsWith('grid')
    const cross = !grid && mainY ? css.width : css.height
    const intrinsic = (v?: string) => /^(fit|max|min)-content$/.test(v ?? '')
    const stretch = (v?: string) => !v || v === 'normal' || v === 'stretch'
    if (intrinsic(cross) && stretch(parent['align-items'])) props.alignSelf ??= AlignSelf.FlexStart
    if (grid && intrinsic(css.width) && stretch(parent['justify-items'])) props.justifySelf ??= AlignSelf.Start
  }
  for (const [name, field] of dimensions) {
    if (!css[name]) continue
    const value = dimension(css[name])
    if (value != null && !(name.endsWith('gap') && value === 'auto')) {
      Reflect.set(props, field, value)
    }
  }
  let relative: RelativeSize | undefined
  const mixed = (v?: string) => v?.startsWith('calc(') && v.includes('%')
  if (mixed(css.width)) (relative ??= {}).width = available => calculatedLength(css.width!, available)
  if (mixed(css['flex-basis']) && parent?.display?.endsWith('flex')) {
    if (!mainY || parent.height && parent.height !== 'auto') {
      relative ??= {}
      relative.basis = css['flex-basis']
      relative.vertical = mainY
    }
  }
  if (mixed(css['grid-auto-columns'])) (relative ??= {}).columns = css['grid-auto-columns']
  if (mixed(css['column-gap'])) (relative ??= {}).gap = css['column-gap']
  let borders: ReturnType<typeof border>[] | undefined
  for (let i = 0; i < sides.length; i++) {
    const side = sides[i]!
    const end = edges[i]!
    const padding = dimension(css['padding-' + side])
    const margin = dimension(css['margin-' + side])
    if (padding != null && padding !== 'auto') props[`padding${end}`] = padding
    if (margin != null) props[`margin${end}`] = margin
    for (const kind of ['padding', 'margin']) {
      const value = css[kind + '-' + side]
      if (value && mixed(value)) ((relative ??= {}).edges ??= []).push([kind + end, value])
    }
    const line = border(css, side)
    if (line) {
      props[`border${end}`] = line.size
      borders ??= Array(4).fill(undefined)
      borders[i] = line
    }
  }
  const g = Number(css['flex-grow'])
  const s = Number(css['flex-shrink'])
  if (g >= 0 && g < 10000) props.flexGrow = g
  if (s >= 0 && s < 10000) props.flexShrink = s
  // Taffy lays out physical rows and columns. In a vertical flow, adjacent
  // blocks advance on X and the default flex main axis is Y.
  if (axes.vertical) {
    if (props.display === Display.Block) {
      props.display = Display.Flex
      props.flexDirection = FlexDirection.Row
      if (axes.up) props.alignItems = AlignItems.FlexEnd
    } else if (props.display === Display.Flex) {
      const reverse = !!css['flex-direction']?.endsWith('reverse')
      props.flexDirection = css['flex-direction']?.startsWith('column')
        ? reverse ? FlexDirection.RowReverse : FlexDirection.Row
        : reverse !== axes.up ? FlexDirection.ColumnReverse : FlexDirection.Column
      const gap = props.rowGap
      props.rowGap = props.columnGap
      props.columnGap = gap
    }
  }
  if (parent && outer?.vertical && !parent.display?.endsWith('grid')) {
    const block = !parent.display?.endsWith('flex')
    if (block) {
      props.flexShrink = props.flexGrow = 0
      props.flexBasis = 'auto'
    }
    if (outer.up && (block || column)) {
      const align = !css['align-self'] || css['align-self'] === 'auto' ? parent['align-items'] : css['align-self']
      if (block && position !== Position.Absolute && (!css.height || css.height === 'auto')) props.alignSelf = AlignSelf.Stretch
      else if (align === 'end' || align === 'flex-end') props.alignSelf = AlignSelf.FlexStart
      else if (align === 'start' || align === 'flex-start' ||
          (!align || align === 'stretch' || align === 'normal') && css.height && css.height !== 'auto') {
        props.alignSelf = AlignSelf.FlexEnd
      }
    }
  }
  if (css['aspect-ratio']) {
    const [w = 0, h = 1] = css['aspect-ratio'].replace(/^auto\s+|\s+auto$/i, '').split('/').map(Number)
    if (w > 0 && h > 0 && w / h < 10000) props.aspectRatio = w / h
  }
  if (css['grid-row-start']) props.gridRowStart = placement(css['grid-row-start'])
  if (css['grid-column-start']) props.gridColumnStart = placement(css['grid-column-start'])
  if (css['grid-row-end']) props.gridRowEnd = placement(css['grid-row-end'])
  if (css['grid-column-end']) props.gridColumnEnd = placement(css['grid-column-end'])
  if (css['grid-auto-flow']) props.gridAutoFlow = keyword(GridAutoFlow, css['grid-auto-flow'].replace(' ', '-'))
  if (css['grid-template-columns']) props.gridTemplateColumns = tracks(css['grid-template-columns'])
  if (css['grid-template-rows']) props.gridTemplateRows = tracks(css['grid-template-rows'])
  if (css['grid-template-areas']) Object.assign(props, templateAreas(css['grid-template-areas']))
  if (css['grid-auto-rows']) props.gridAutoRows = tracks(css['grid-auto-rows'])
  if (css['grid-auto-columns']) props.gridAutoColumns = tracks(css['grid-auto-columns'])
  for (const name of Object.keys(props) as (keyof StylePropertyValues)[]) {
    if (props[name] === undefined) delete props[name]
  }
  return { props, borders, relative, mainY }
}

type IntrinsicSize = { width: number; height: number }

function limit(value: number, min: Dimension | undefined, max: Dimension | undefined) {
  return Math.max(typeof min === 'number' ? min : 0, Math.min(typeof max === 'number' ? max : 16384, value))
}

// CSS Flexbox §§4.5, 9.2 and 9.4. A preferred ratio can transfer a
// definite cross size to the main axis before flexing. The reverse
// calculation uses the width or height *after* distributing free space.
export function applyRatio(props: StylePropertyValues, css: Props, parent: Props | undefined, vertical: boolean,
    relative: RelativeSize | undefined, intrinsic: () => IntrinsicSize): RelativeSize | undefined {
  const ratio = props.aspectRatio!
  if (props.position === Position.Absolute) return relative
  if (!parent?.display?.endsWith('flex')) {
    if (props.display === Display.Flex && !props.flexWrap && typeof props.width === 'number' && !css.height &&
        !css['min-height'] && !props.overflowY) {
      props.minHeight = limit(props.width / ratio, intrinsic().height, props.maxHeight)
      delete props.aspectRatio
    }
    return relative
  }
  const main = vertical ? 'height' : 'width'
  const cross = vertical ? 'width' : 'height'
  const minimum = vertical ? 'minHeight' : 'minWidth'
  const min = vertical ? props.minWidth : props.minHeight
  const max = vertical ? props.maxWidth : props.maxHeight
  const base = props.flexBasis
  const align = css['align-self'] && css['align-self'] !== 'auto' ? css['align-self'] : parent['align-items']
  const stretch = (!align || align === 'stretch' || align === 'normal') && (!parent['flex-wrap'] || parent['flex-wrap'] === 'nowrap') &&
    (vertical ? props.marginLeft !== 'auto' && props.marginRight !== 'auto' : props.marginTop !== 'auto' && props.marginBottom !== 'auto')
  const available = definiteSize(parent, cross)
  const automatic = !css[cross] || css[cross] === 'auto'
  const percentage = css[cross]?.endsWith('%') && available == null
  const specified = definiteSize(css, main)
  const definite = automatic && stretch ? available : definiteSize(css, cross)
  const factor = vertical ? 1 / ratio : ratio
  const automaticRatio = props.boxSizing !== BoxSizing.ContentBox && /\bauto\b/.test(css['aspect-ratio']!)
  const x = automaticRatio ? px(css['padding-left']) + px(css['padding-right']) + Number(props.borderLeft ?? 0) + Number(props.borderRight ?? 0) : 0
  const y = automaticRatio ? px(css['padding-top']) + px(css['padding-bottom']) + Number(props.borderTop ?? 0) + Number(props.borderBottom ?? 0) : 0
  const convert = (value: number) => Math.max(0, value - (vertical ? x : y)) * factor + (vertical ? y : x)
  const transfer = convert(limit(definite ?? 0, min, max))
  const content = css['flex-basis'] === 'content'
  if (transfer && (content || specified == null && (base == null || base === 'auto'))) props.flexBasis = transfer
  if (props[minimum] == null && !(vertical ? props.overflowY : props.overflowX) && (definite != null || transfer)) {
    // Replaced items use the smaller size suggestion, other boxes the
    // larger. An explicit main size caps both suggestions.
    const natural = props.itemIsReplaced ? transfer : intrinsic()[main]
    const suggested = Math.max(transfer, typeof max === 'number' ? Math.min(natural, convert(max)) : natural)
    props[minimum] = limit(Math.min(specified ?? 16384, suggested), 0, vertical ? props.maxHeight : props.maxWidth)
    if (props[minimum] > transfer || automaticRatio) delete props.aspectRatio
  }
  if (vertical && automatic && definite == null && specified == null && !transfer && (base == null || base === 'auto')) {
    const width = intrinsic().width
    if (width) props.flexBasis = convert(width)
  }
  if (automaticRatio && definite != null) delete props.aspectRatio
  if (automatic && stretch && available != null && props.itemIsReplaced) {
    props[cross] = available
    if (specified == null && !base) props[main] = transfer
  }
  if ((!automatic && !percentage) || base == null || base === 'auto') return relative
  if (typeof available === 'number' && stretch && automatic && (!parent['flex-wrap'] || parent['flex-wrap'] === 'nowrap')) {
    delete props.aspectRatio
    return relative
  }
  if (typeof min === 'string' && !min.endsWith('%') || typeof max === 'string' && !max.endsWith('%')) return relative
  delete props.aspectRatio
  const field = percentage ? cross : vertical ? 'minWidth' : 'minHeight'
  return { ...relative, ratio: { field, value: ratio, min, max, borderBox: props.boxSizing !== BoxSizing.ContentBox } }
}
