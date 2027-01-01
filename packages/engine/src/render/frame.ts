import type { Image } from '@napi-rs/canvas'
import { control, type Element } from '../dom/index.ts'
import type { Graphic } from './svg.ts'
import type { Matrix, Placement } from './transform.ts'

export type Rect = { x: number; y: number; width: number; height: number }
export function extend(rect: Rect, fragment: Rect) {
  const right = Math.max(rect.x + rect.width, fragment.x + fragment.width)
  const bottom = Math.max(rect.y + rect.height, fragment.y + fragment.height)
  rect.x = Math.min(rect.x, fragment.x)
  rect.y = Math.min(rect.y, fragment.y)
  rect.width = right - rect.x
  rect.height = bottom - rect.y
}

export type Clip = Rect & {
  placement?: Placement
  fixed?: boolean; radius: number | number[]; clip?: Clip; opacity?: number
  axis?: 'x' | 'y'; scrollport?: Element; stickyPort?: Partial<Rect>
}
type TextStyle = { font: string; height: number; spacing: string; color: string }
export type ImageLayer = { image: Image; size?: string; position?: string }
export type Box = Clip & {
  container?: Element
  inline?: boolean
  metrics?: {
    clientWidth: number; clientHeight: number; contentWidth: number; contentHeight: number
    paddingLeft?: number; paddingTop?: number
    margins?: number[]
    insets?: (number | undefined)[]
    scrollWidth?: number; scrollHeight?: number
    rangeX?: number; rangeY?: number
    clips?: boolean
  }
  node: Element; background?: string; image?: Image; content?: Rect; field?: boolean; color?: string
  check?: 'radio' | 'checkbox'
  fieldStyle?: TextStyle
  objectFit?: string
  backdropBlur?: number
  backgroundImage?: ImageLayer
  mask?: ImageLayer
  gradientMask?: { source: string; count: number }
  shadow?: string; icon?: Graphic; inert?: boolean; hidden?: boolean
  borders?: ({ size: number; color: string } | undefined)[]
}
export type Text = {
  override?: 'rtl' | 'ltr'; owner?: Element; width?: number; height?: number; fixed?: boolean
  text: string; x: number; y: number; font: string; color: string; spacing: string; clip?: Clip
  opacity?: number; placement?: Placement
  column?: Rect & { up: boolean; matrix?: Matrix }
}
export type Drawing = Box | Text

// Paint and hit testing use the same viewport coordinates and clipping chain.
export interface Frame {
  readonly surface?: Image
  readonly rangeRects?: (node: Element, from: number, to: number) => (Rect & { fixed?: boolean })[]
  readonly drawings: Drawing[]
  readonly boxes: Box[]
  readonly targets: Box[]
  readonly sticky?: boolean
  readonly snapAreas?: Box[]
  readonly scrollWidth?: number
  readonly height: number
  readonly background?: string
  readonly computedStyle?: (node: Element) => Readonly<Record<string, string>>
}

export function contains(rect: Rect & { clip?: Clip; axis?: 'x' | 'y'; placement?: Placement }, x: number, y: number): boolean {
  const bounds = rect.placement?.local ?? rect
  let left = x, top = y
  if (rect.placement) {
    const [a, b, c, d, e, f] = rect.placement.matrix
    const det = a * d - b * c
    if (!det) return false
    // Round-off at an exact edge must keep left/top inclusive and right/bottom exclusive.
    left = (d * (x - e) - c * (y - f)) / det + 1e-9
    top = (a * (y - f) - b * (x - e)) / det + 1e-9
  }
  return (rect.axis === 'y' || left >= bounds.x && left < bounds.x + bounds.width) &&
    (rect.axis === 'x' || top >= bounds.y && top < bounds.y + bounds.height) &&
    (!rect.clip || contains(rect.clip, x, y))
}

export function constrainScroll(value: number, range = 0) {
  return Math.max(Math.min(range, 0), Math.min(Math.max(range, 0), value))
}

export function isTarget({ node, inert }: Box) {
  return !inert && !('disabled' in node.attrs) && (node.tag === 'a' || node.tag === 'button' ||
    node.tag === 'summary' || node.attrs.role === 'button' || node.attrs.role === 'link' || !!control(node))
}
