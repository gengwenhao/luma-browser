import type { Element, PageDocument } from '../dom/index.ts'
import type { Frame } from './frame.ts'
import type { FontInfo, FontSpec } from './fonts.ts'

export { contains, constrainScroll, extend, type Box, type Drawing, type Frame, type Rect } from './frame.ts'
export { drawTextField, paint, rasterize, type Selection } from './skia.ts'
export { containingBlock, media, pseudoStyle, px, supports, writingAxes } from './style.ts'
export { innerText } from './inner-text.ts'
export { resolvedValue } from './resolved.ts'
export { parseMatrix } from './transform.ts'
export { font } from './text.ts'
export { optionMenu } from './options.ts'

export type ImageFiles = ReadonlyMap<string, Buffer>
export type Renderer = {
  (width: number, height: number, scrollY?: number): Frame
  computedStyle?(node: Element, width: number, height: number): Readonly<Record<string, string>> | undefined
  observedSize?(node: Element): { width: number; height: number; contentWidth: number; contentHeight: number;
    paddingLeft: number; paddingTop: number } | undefined
  imageSize?(src: string): { width: number; height: number } | undefined
  addImage?(src: string, bytes: Buffer): Promise<void>
  canvas?(node: Element, op: string, payload: string, source?: Element, data?: Uint8Array): unknown
  fontFaces?(font?: string, text?: string): FontInfo[] | null
  createFont?(spec: FontSpec): number
  attachFont?(id: number, enabled: boolean): boolean
  loadFont?(id: number, stop: AbortSignal): Promise<boolean>
  present?(width: number, height: number): Promise<Frame>
  dispose?(): void
}
export interface Artwork {
  width: number
  height: number
  address: string
  styleBases: string[]
  requestImage?(src: string): void
  requestFont?(id: number): void
  load(src: string, kind: 'image' | 'font', stop?: AbortSignal): Promise<Buffer | undefined>
}
export type CreateRenderer = {
  (doc: Pick<PageDocument, 'body' | 'styles' | 'revision'>, images: ImageFiles, reading: boolean,
    artwork?: Artwork): Promise<Renderer>
  supportsLazyImages?: boolean
}

// Only the default renderer needs the Taffy WASM module.
export const createRenderer: CreateRenderer = async (doc, images, reading, artwork) => {
  const { createTaffyRenderer } = await import('./renderer.ts')
  return createTaffyRenderer(doc, images, reading, artwork)
}
createRenderer.supportsLazyImages = true

// The optional renderer is loaded only when explicitly selected by the caller.
export const createChromiumRenderer: CreateRenderer = async (...args) => {
  const { createChromiumRenderer } = await import('./chromium/renderer.ts')
  return createChromiumRenderer(...args)
}
