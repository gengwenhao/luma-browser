import { loadImage, type Image } from '@napi-rs/canvas'
import type { CreateRenderer, ImageFiles } from './index.ts'
import { pageArtwork } from './artwork.ts'
import { createLayoutTree } from './layout.ts'
import { styleSheet, type Props } from './style.ts'
import { createMeasurer } from './text.ts'

async function decodeImages(files: ImageFiles) {
  const images = new Map<string, Image>()
  for (const [src, data] of files) {
    try { images.set(src, await loadImage(data)) } catch { /* Use alt text for unreadable images. */ }
  }
  return images
}

const baseStyles = `
  img, video { max-width: 100%; }
  span, strong, em, b, i, small, label, time, code { display: inline; }
  input { text-align: left; }
  input[type=submit] { display: inline-flex; justify-content: center; align-items: center; white-space: nowrap; background: #295cbd; color: white; text-align: center; border-radius: 8px; }
  textarea { display: inline-block; text-align: left; padding: 5px 8px; background: white; border: 1px solid #a6b2c8; }
  iframe, object, select, canvas, audio { display: none; }
`
const readingStyles = `
  * { box-sizing: content-box; }
  button, input[type=submit], input[type=search] { box-sizing: border-box; }
  body { margin: 8px; font-size: 16px; color: #202b31; }
  a { display: inline; color: #2358ad; }
  img { display: inline-block; }
  center, [align=center] { text-align: center; }
  [align=left] { text-align: left; }
  [align=right] { text-align: right; }
  center img { margin-inline: auto; }
  tr { display: flex; align-items: center; }
  td:not([width]), th:not([width]) { flex: 1; min-width: 0; }
  p { margin-block: 1em; }
  h1, h2, h3 { margin-block: .67em; font-size: 1.25em; font-weight: 700; }
  h1 { font-size: 2em; }
  h2 { font-size: 1.5em; }
  button { display: inline-block; background: #2657ad; color: white; padding: 10px; border-radius: 6px; }
`

export const createTaffyRenderer: CreateRenderer = async (doc, files, reading, artwork) => {
  const images = await decodeImages(files)
  const defaults = baseStyles + (reading ? readingStyles : '')
  const assets = artwork && pageArtwork(artwork, images)
  const sheet = styleSheet(doc.styles, defaults, assets?.onFont)
  if (artwork && assets) await assets.prepare(doc.body, sheet(artwork.width, artwork.height, doc.revision))
  const measure = createMeasurer()
  let tree: ReturnType<typeof createLayoutTree> | undefined
  let reusable: ReturnType<typeof sheet>['reusable'] | undefined
  const render = (width: number, height = 0) => {
    const styles = sheet(width, height, doc.revision)
    const styled = (node: typeof doc.body, parent: Props) => {
      const css = styles(node, parent)
      return assets ? assets.apply(css) : css
    }
    if (!tree || !reusable?.(width, height, doc.revision)) {
      const next = createLayoutTree(doc.body, styled, images, measure)
      tree?.dispose()
      tree = next
      reusable = styles.reusable
    }
    const frame = tree.compute(width, height)
    function computedStyle(node: typeof doc.body): Record<string, string> {
      return styled(node, node.parent ? computedStyle(node.parent) : {})
    }
    return { ...frame, computedStyle }
  }
  return Object.assign(render, { dispose() {
    tree?.dispose()
    assets?.dispose()
  } })
}
