import type { Image } from '@napi-rs/canvas'
import type { Element } from '../dom/index.ts'

export type Rect = { x: number; y: number; width: number; height: number }
export type Clip = Rect & { radius: number; clip?: Clip; opacity?: number }
type TextStyle = { font: string; height: number; spacing: string; color: string }
export type Box = Clip & {
  node: Element; background?: string; image?: Image; content?: Rect; field?: boolean; color?: string
  fieldStyle?: TextStyle
  objectFit?: string
  shadow?: string; fill?: string; inert?: boolean
  borders?: ({ size: number; color: string } | undefined)[]
}
type Text = { text: string; x: number; y: number; font: string; color: string; spacing: string; clip?: Clip; opacity?: number }
export type Drawing = Box | Text

// Paint and hit testing use the same viewport coordinates and clipping chain.
export interface Frame {
  readonly drawings: Drawing[]
  readonly boxes: Box[]
  readonly targets: Box[]
  readonly height: number
  readonly background?: string
}

export function contains(rect: Rect & { clip?: Clip }, x: number, y: number): boolean {
  return x >= rect.x && y >= rect.y && x < rect.x + rect.width && y < rect.y + rect.height &&
    (!rect.clip || contains(rect.clip, x, y))
}
