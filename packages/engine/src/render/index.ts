import type { Element, PageDocument } from '../dom/index.ts'
import type { Frame } from './frame.ts'

export { contains, type Box, type Drawing, type Frame, type Rect } from './frame.ts'
export { drawTextField, paint, rasterize, type Selection } from './skia.ts'
export { media, supports } from './style.ts'
export { font } from './text.ts'
export { optionMenu } from './options.ts'

export type ImageFiles = ReadonlyMap<string, Buffer>
export type Renderer = {
  (width: number, height: number): Frame
  computedStyle?(node: Element, width: number, height: number): Readonly<Record<string, string>>
  imageSize?(src: string): { width: number; height: number } | undefined
  addImage?(src: string, bytes: Buffer): Promise<void>
  present?(width: number, height: number): Promise<Frame>
  dispose?(): void
}
export interface Artwork {
  width: number
  height: number
  address: string
  styleBases: string[]
  load(src: string, kind: 'image' | 'font'): Promise<Buffer | undefined>
}
export type CreateRenderer = (
  doc: Pick<PageDocument, 'body' | 'styles' | 'revision'>, images: ImageFiles, reading: boolean,
  artwork?: Artwork,
) => Promise<Renderer>

// Only the default renderer needs the Taffy WASM module.
export const createRenderer: CreateRenderer = async (doc, images, reading, artwork) => {
  const { createTaffyRenderer } = await import('./renderer.ts')
  return createTaffyRenderer(doc, images, reading, artwork)
}

// The optional renderer is loaded only when explicitly selected by the caller.
export const createChromiumRenderer: CreateRenderer = async (...args) => {
  const { createChromiumRenderer } = await import('./chromium/renderer.ts')
  return createChromiumRenderer(...args)
}
