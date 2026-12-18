import {
  AlignContent, AlignItems, AlignSelf, BoxSizing, Clear, Display, FlexDirection, FlexWrap, Float, JustifyContent,
  Overflow, Position, type Dimension, type StylePropertyValues, type TrackSizingFunction,
} from 'taffy-layout'
import { px, words, type Props } from './style.ts'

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

function tracks(source: string) {
  const values: TrackSizingFunction[] = []
  for (const token of words(source)) {
    const repeat = /^repeat\(\s*(\d+)\s*,\s*(\S+)\s*\)$/.exec(token)
    const count = Number(repeat?.[1] ?? 1)
    const value = track(repeat?.[2] ?? token)
    if (!value || count < 1 || values.length + count > 64) return
    for (let i = 0; i < count; i++) values.push(value)
  }
  return values
}

function keyword<T extends number>(map: Record<string, T | string>, value?: string): T | undefined {
  if (!value) return
  const name = value.replace(/(^|-)([a-z])/g, (_, __, letter) => letter.toUpperCase())
  const item = map[name]
  if (typeof item === 'number') return item
}

export const sides = ['top', 'right', 'bottom', 'left'] as const

export function border(css: Props, side: typeof sides[number]) {
  const value = css['border-' + side] ?? ''
  if (!value || /\b(none|hidden)\b/.test(value)) return
  const tokens = words(value)
  const size = px(tokens.find(word => word.endsWith('px')))
  if (size <= 0) return
  const color = tokens.find(word => !word.endsWith('px') && !/^(solid|dashed|dotted|double)$/.test(word))
  const [a, b = a, c = a, d = b] = words(css['border-color'] ?? '')
  const paint = [a, b, c, d][sides.indexOf(side)] ?? color
  return { size, color: paint && paint !== 'currentColor' ? paint : css.color ?? 'black' }
}

// Only pass validated values across the WASM boundary. Taffy's default display is flex.
export function boxStyle(css: Props): StylePropertyValues {
  const props: StylePropertyValues = {
    display: keyword(Display, css.display?.replace('inline-', '')) ?? Display.Block,
    float: keyword(Float, css.float) ?? Float.None,
    clear: keyword(Clear, css.clear) ?? Clear.None,
    position: keyword(Position, css.position) ?? Position.Static,
    boxSizing: css['box-sizing'] === 'content-box' ? BoxSizing.ContentBox : BoxSizing.BorderBox,
    overflowX: keyword(Overflow, css['overflow-x'] ?? css.overflow) ?? Overflow.Visible,
    overflowY: keyword(Overflow, css['overflow-y'] ?? css.overflow) ?? Overflow.Visible,
    flexDirection: keyword(FlexDirection, css['flex-direction']) ?? FlexDirection.Row,
    flexWrap: keyword(FlexWrap, css['flex-wrap']) ?? FlexWrap.NoWrap,
    alignItems: keyword(AlignItems, css['align-items']),
    justifyItems: keyword(AlignItems, css['justify-items']),
    alignSelf: keyword(AlignSelf, css['align-self']),
    justifySelf: keyword(AlignSelf, css['justify-self']),
    justifyContent: keyword(JustifyContent, css['justify-content']),
    alignContent: keyword(AlignContent, css['align-content']),
  }
  for (const name of ['width', 'height', 'min-width', 'max-width', 'min-height', 'max-height',
    'flex-basis', 'column-gap', 'row-gap', ...sides]) {
    const value = dimension(css[name])
    if (value != null && !(name.endsWith('gap') && value === 'auto')) {
      Object.assign(props, { [name.replace(/-(.)/, (_, c) => c.toUpperCase())]: value })
    }
  }
  for (const side of sides) {
    const end = side[0]!.toUpperCase() + side.slice(1)
    const padding = dimension(css['padding-' + side])
    const margin = dimension(css['margin-' + side])
    if (padding != null && padding !== 'auto') Object.assign(props, { ['padding' + end]: padding })
    if (margin != null) Object.assign(props, { ['margin' + end]: margin })
    const line = border(css, side)
    if (line) Object.assign(props, { ['border' + end]: line.size })
  }
  const [grow, shrink, basis] = words(css.flex ?? '')
  if (css.flex === 'none') props.flexShrink = 0
  if (css.flex === 'auto') props.flexGrow = 1
  if (grow && Number.isFinite(+grow)) props.flexBasis = dimension(basis) ?? 0
  const g = Number(css['flex-grow'] ?? grow)
  const s = Number(css['flex-shrink'] ?? shrink)
  if (g >= 0 && g < 10000) props.flexGrow = g
  if (s >= 0 && s < 10000) props.flexShrink = s
  const [w, h = 1] = (css['aspect-ratio'] ?? '').split('/').map(Number)
  if (w && w / h > 0 && w / h < 10000) props.aspectRatio = w / h
  const area = css['grid-area']?.split('/').map(value => Number(value.trim()))
  if (area && area.length >= 2 && area.length <= 4 && area.every(n => Number.isInteger(n) && n > 0 && n <= 64)) {
    props.gridRowStart = area[0]
    props.gridColumnStart = area[1]
    props.gridRowEnd = area[2]
    props.gridColumnEnd = area[3]
  }
  if (css['grid-template-columns']) props.gridTemplateColumns = tracks(css['grid-template-columns'])
  if (css['grid-template-rows']) props.gridTemplateRows = tracks(css['grid-template-rows'])
  for (const name of Object.keys(props) as (keyof StylePropertyValues)[]) {
    if (props[name] === undefined) delete props[name]
  }
  return props
}
