import { loadImage, type Image } from '@napi-rs/canvas'
import { styleSources, type Element } from '../dom/index.ts'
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
  slot { display: contents; }
  input { text-align: left; }
  input[type=submit] { display: inline-flex; justify-content: center; align-items: center; white-space: nowrap; background: #295cbd; color: white; text-align: center; border-radius: 8px; }
  textarea { display: inline-block; text-align: left; padding: 5px 8px; background: white; border: 1px solid #a6b2c8; }
  select { display: inline-block; min-width: 96px; white-space: nowrap; padding: 4px 8px; background: white; border: 1px solid #a6b2c8; border-radius: 4px; }
  iframe, object, canvas, audio { display: none; }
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
  let sources = doc.styles
  let sheet = styleSheet(sources, defaults, assets?.onFont)
  if (artwork && assets) await assets.prepare(doc.body, sheet(artwork.width, artwork.height, doc.revision))
  const measure = createMeasurer()
  // Shared component styles often appear on every item in a list.
  const compiled = new Map<string, typeof sheet>()
  let tree: ReturnType<typeof createLayoutTree> | undefined
  let reusable: ReturnType<typeof sheet>['reusable'] | undefined
  function cascade(width: number, height: number) {
    if (sources !== doc.styles) {
      sources = doc.styles
      sheet = styleSheet(sources, defaults)
      reusable = undefined
    }
    const styles = sheet(width, height, doc.revision)
    const scopes = new WeakMap<Element, typeof styles>()
    const shadowSheets = new Map<string, typeof styles>()
    function scope(node: Element): typeof styles {
      const cached = scopes.get(node)
      if (cached) return cached
      let result = styles
      if (node.host) {
        const css = styleSources(node).join('\n')
        const active = shadowSheets.get(css)
        if (active) result = active
        else {
          const rules = compiled.get(css) ?? styleSheet([css], defaults)
          if (!compiled.has(css) && compiled.size >= 32) compiled.delete(compiled.keys().next().value!)
          compiled.set(css, rules)
          result = rules(width, height, doc.revision)
          shadowSheets.set(css, result)
        }
      } else if (node.parent) result = scope(node.parent)
      scopes.set(node, result)
      return result
    }
    const styled = (node: Element, parent: Props) => {
      const css = scope(node)(node, parent)
      return assets ? assets.apply(css) : css
    }
    // Geometry-independent reads only need the node's ancestor chain.
    const computed = new WeakMap<Element, Props>()
    function computedStyle(node: Element): Props {
      const cached = computed.get(node)
      if (cached) return cached
      const parent = node.parent?.host ?? node.parent
      const css = styled(node, parent ? computedStyle(parent) : {})
      computed.set(node, css)
      return css
    }
    function canReuse(w: number, h: number, version: number) {
      return styles.reusable(w, h, version) &&
        [...shadowSheets.values()].every(sheet => sheet.reusable(w, h, version))
    }
    return { width, height, revision: doc.revision, styled, computedStyle, canReuse }
  }

  let current: ReturnType<typeof cascade> | undefined
  function stylesFor(width: number, height: number) {
    if (!current || current.revision !== doc.revision || current.width !== width || current.height !== height) {
      current = cascade(width, height)
    }
    return current
  }
  const render = (width: number, height = 0) => {
    const styles = stylesFor(width, height)
    if (!tree || !reusable?.(width, height, doc.revision)) {
      const next = createLayoutTree(doc.body, styles.styled, images, measure)
      tree?.dispose()
      tree = next
      reusable = styles.canReuse
    }
    return { ...tree.compute(width, height), computedStyle: styles.computedStyle }
  }
  function computedStyle(node: Element, width: number, height: number) {
    return stylesFor(width, height).computedStyle(node)
  }
  function imageSize(src: string) {
    const image = images.get(src)
    if (image) return { width: image.width, height: image.height }
  }
  async function addImage(src: string, bytes: Buffer) {
    images.set(src, await loadImage(bytes))
  }
  return Object.assign(render, { computedStyle, imageSize, addImage, dispose() {
    tree?.dispose()
    assets?.dispose()
  } })
}
