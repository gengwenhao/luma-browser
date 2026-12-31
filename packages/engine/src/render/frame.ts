import type { Image } from '@napi-rs/canvas'
import { control, type Element } from '../dom/index.ts'

export type Rect = { x: number; y: number; width: number; height: number }
export type Clip = Rect & { fixed?: boolean; radius: number; clip?: Clip; opacity?: number }
type TextStyle = { font: string; height: number; spacing: string; color: string }
export type Box = Clip & {
  metrics?: { clientWidth: number; clientHeight: number; contentWidth: number; contentHeight: number }
  node: Element; background?: string; image?: Image; content?: Rect; field?: boolean; color?: string
  check?: 'radio' | 'checkbox'
  fieldStyle?: TextStyle
  objectFit?: string
  shadow?: string; fill?: string; inert?: boolean
  borders?: ({ size: number; color: string } | undefined)[]
}
type Text = { owner?: Element; width?: number; height?: number; fixed?: boolean; text: string; x: number; y: number; font: string; color: string; spacing: string; clip?: Clip; opacity?: number }
export type Drawing = Box | Text

// Paint and hit testing use the same viewport coordinates and clipping chain.
export interface Frame {
  readonly surface?: Image
  readonly rangeRects?: (node: Element, from: number, to: number) => (Rect & { fixed?: boolean })[]
  readonly drawings: Drawing[]
  readonly boxes: Box[]
  readonly targets: Box[]
  readonly height: number
  readonly background?: string
  readonly computedStyle?: (node: Element) => Readonly<Record<string, string>>
}

export function contains(rect: Rect & { clip?: Clip }, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height &&
    (!rect.clip || contains(rect.clip, x, y))
}

export function isTarget({ node, inert }: Box) {
  return !inert && !('disabled' in node.attrs) && (node.tag === 'a' || node.tag === 'button' ||
    node.tag === 'summary' || node.attrs.role === 'button' || node.attrs.role === 'link' || !!control(node))
}
