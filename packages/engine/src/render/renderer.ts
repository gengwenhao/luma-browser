import { loadImage, type Image } from '@napi-rs/canvas'
import { slotAssignments, styleSources, type Element } from '../dom/index.ts'
import type { CreateRenderer, ImageFiles } from './index.ts'
import { pageArtwork } from './artwork.ts'
import { createCanvases } from './canvas.ts'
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
  span, strong, em, b, i, small, label, time, code, mark, abbr, bdi, bdo, cite, del, dfn, ins,
  kbd, q, s, samp, sub, sup, u, var, data, font, big, tt, strike, wbr { display: inline; }
  bdo { unicode-bidi: isolate-override; }
  b, strong { font-weight: bolder; }
  em, i, cite, var, dfn { font-style: italic; }
  pre { white-space: pre; }
  pre, code, kbd, samp, tt { font-family: monospace; }
  ul, ol { margin-block: 1em; padding-inline-start: 40px; }
  ul { list-style-type: disc; }
  ol { list-style-type: decimal; }
  li { display: list-item; }
  slot { display: contents; }
  input { text-align: left; }
  input:where([type=submit]) { display: inline-flex; justify-content: center; align-items: center; white-space: nowrap; background: #295cbd; color: white; text-align: center; border-radius: 8px; }
  textarea { display: inline-block; text-align: left; padding: 5px 8px; background: white; border: 1px solid #a6b2c8; }
  select { display: inline-block; min-width: 96px; white-space: nowrap; padding: 4px 8px; background: white; border: 1px solid #a6b2c8; border-radius: 4px; }
  canvas { display: inline-block; }
  head, title, base, script, style, meta, link, datalist, rp, iframe, object, audio, [hidden] { display: none; }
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
  const assets = pageArtwork(artwork, images)
  let sources = doc.styles
  const bases = new Map<string, string>()
  if (artwork) for (const [i, base] of artwork.styleBases.entries()) {
    if (!sources[i]) continue
    try { bases.set(sources[i]!, new URL(base, artwork.address).href) } catch { /* Invalid stylesheet URL. */ }
  }
  let sheet = styleSheet(sources, defaults, assets.onFont, bases)
  if (artwork) await assets.prepare(doc.body, sheet(artwork.width, artwork.height, doc.revision))
  const measure = createMeasurer()
  // Shared component styles often appear on every item in a list.
  const compiled = new Map<string, typeof sheet>()
  let tree: ReturnType<typeof createLayoutTree> | undefined
  let reusable: ReturnType<typeof sheet>['reusable'] | undefined
  function refreshSheets() {
    if (sources !== doc.styles) {
      sources = doc.styles
      assets.fonts.reset()
      sheet = styleSheet(sources, defaults, assets.onFont, bases)
      assets.fonts.restore()
      reusable = undefined
    }
  }
  function cascade(width: number, height: number) {
    refreshSheets()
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
    const assigned = new WeakMap<Element, Element>()
    const distributed = new WeakSet<Element>()
    const occupied = new WeakSet<Element>()
    function distribute(root: Element) {
      if (!distributed.has(root)) {
        for (const [slot, list] of slotAssignments(root, root.host!.children)) {
          if (list.length) occupied.add(slot)
          for (const child of list) if (typeof child !== 'string') assigned.set(child, slot)
        }
        distributed.add(root)
      }
    }
    function slotFor(node: Element) {
      const root = node.parent?.shadowRoot
      if (!root) return
      distribute(root)
      return assigned.get(node)
    }
    const styled = (node: Element, parent: Props) => {
      let context = node.shadowRoot && scope(node.shadowRoot).hostRules(node.shadowRoot)
      // A slot can itself be assigned to a slot in a nested component.
      // Each ::slotted() selector sees the flattened list of elements.
      for (let slot = slotFor(node); slot; slot = slotFor(slot)) {
        context = scope(slot).slotRules(slot, node, context)
      }
      let exposed
      if (node.attrs.part) {
        let root = node
        while (root.parent) root = root.parent
        if (root.host) exposed = scope(root.host).partRules(root.host, node.attrs.part)
      }
      const css = scope(node)(node, parent, context, exposed)
      return assets.apply(node, css)
    }
    // Geometry-independent reads only need the node's ancestor chain.
    const computed = new WeakMap<Element, Props>()
    function computedStyle(node: Element): Props | undefined {
      const cached = computed.get(node)
      if (cached) return cached
      // Unassigned children and replaced fallback content leave the flat
      // tree. Descendants of display:none still inherit computed values.
      const parent = node.parent?.shadowRoot ? slotFor(node) : node.parent?.host ?? node.parent
      if (!parent && node !== doc.body.parent && node !== doc.body) return
      if (parent?.tag === 'slot' && parent === node.parent) {
        let root = parent
        while (root.parent) root = root.parent
        if (root.host) distribute(root)
        if (occupied.has(parent)) return
      }
      const inherited = parent ? computedStyle(parent) : {}
      if (!inherited) return
      const css = styled(node, inherited)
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
  const render = (width: number, height = 0, scrollY = 0) => {
    const styles = stylesFor(width, height)
    if (!tree || !reusable?.(width, height, doc.revision)) {
      tree ??= createLayoutTree(doc.body, images, measure, artwork)
      try { tree.update(styles.styled) } catch (error) {
        tree.dispose()
        tree = undefined
        throw error
      }
      reusable = styles.canReuse
    }
    return { ...tree.compute(width, height, scrollY), computedStyle: (node: Element) => styles.computedStyle(node) ?? {} }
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
  function fontFaces(font?: string, text?: string) {
    refreshSheets()
    return assets.fonts.list(font, text)
  }
  return Object.assign(render, { computedStyle, imageSize, addImage, fontFaces,
    observedSize: (node: Element) => tree?.observedSize(node),
    canvas: createCanvases(images, artwork?.address),
    createFont: assets.createFont, attachFont: assets.fonts.attach, loadFont: assets.loadFont, dispose() {
    tree?.dispose()
    assets.dispose()
  } })
}
