import type { PageDocument } from '../dom/index.ts'
import type { Frame } from './frame.ts'

export { contains, type Box, type Drawing, type Frame, type Rect } from './frame.ts'
export { drawTextField, paint, rasterize, type Selection } from './skia.ts'
export { font } from './text.ts'

export type ImageFiles = ReadonlyMap<string, Buffer>
export type Renderer = (width: number, height: number) => Frame
export type CreateRenderer = (
  doc: Pick<PageDocument, 'body' | 'styles' | 'revision'>, images: ImageFiles, reading: boolean,
) => Promise<Renderer>

// Only the default renderer needs the Taffy WASM module.
export const createRenderer: CreateRenderer = async (doc, images, reading) => {
  const { createTaffyRenderer } = await import('./renderer.ts')
  return createTaffyRenderer(doc, images, reading)
}
