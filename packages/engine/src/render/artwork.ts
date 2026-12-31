import { GlobalFonts, loadImage, type Image } from '@napi-rs/canvas'
import type { ChildNode } from 'postcss'
import type { Element } from '../dom/index.ts'
import type { Artwork } from './index.ts'
import type { Props, styleSheet } from './style.ts'

let nextAlias = 0

function family(value?: string) {
  return value?.split(',')[0]?.trim().replace(/^['"]|['"]$/g, '').toLowerCase() ?? ''
}

// Register only faces used by visible content, under private names for the lifetime of this page.
export function pageArtwork(resources: Artwork, images: Map<string, Image>) {
  const faces = new Map<string, string>()
  const aliases = new Map<string, string>()
  const keys: NonNullable<ReturnType<typeof GlobalFonts.register>>[] = []

  function onFont(nodes: ChildNode[], index: number) {
    let name = '', src: string | undefined
    for (const node of nodes) {
      if (node.type !== 'decl') continue
      if (node.prop === 'font-family') name = family(node.value)
      if (node.prop === 'src') {
        src = /url\(\s*['"]?([^'")\s]+\.woff2(?:\?[^'")\s]*)?)['"]?\s*\)/i.exec(node.value)?.[1] ?? src
      }
    }
    if (!name || !src || faces.has(name)) return
    try {
      const base = new URL(resources.styleBases[index] ?? '', resources.address)
      faces.set(name, new URL(src, base).href)
    } catch { /* Malformed URLs have no usable face. */ }
  }

  async function prepare(body: Element, style: ReturnType<ReturnType<typeof styleSheet>>) {
    const sources = new Set<string>()
    const names = new Set<string>()
    function visit(node: Element, parent: Props) {
      if ('hidden' in node.attrs || ['script', 'style', 'noscript', 'template'].includes(node.tag)) return
      const css = style(node, parent)
      if (css.display === 'none' || css.visibility === 'hidden') return
      const src = node.tag === 'img' ? node.picture?.src ?? node.attrs.src : node.tag === 'video' ? node.attrs.poster : undefined
      if (src && !images.has(src)) sources.add(src)
      const name = family(css['font-family'])
      if (faces.has(name) && node.children.some(child => typeof child === 'string' && child.trim())) names.add(name)
      for (const child of node.children) if (typeof child !== 'string') visit(child, css)
    }
    visit(body, body.parent ? style(body.parent, {}) : {})
    const pictures = [...sources].slice(0, 16).map(async src => {
      try {
        const data = await resources.load(src, 'image')
        if (data) images.set(src, await loadImage(data))
      } catch { /* Keep the fallback content. */ }
    })
    const fonts = [...names].slice(0, 3).map(async name => {
      try {
        const data = await resources.load(faces.get(name)!, 'font')
        if (!data) return
        const alias = 'LumaWeb' + ++nextAlias
        const key = GlobalFonts.register(data, alias)
        if (key) {
          keys.push(key)
          aliases.set(name, alias)
        }
      } catch { /* The system font remains available. */ }
    })
    await Promise.all([...pictures, ...fonts])
  }

  return {
    onFont, prepare,
    apply(css: Props) {
      const alias = aliases.get(family(css['font-family']))
      if (alias) css.fontAlias = alias
      return css
    },
    dispose() { if (keys.length) GlobalFonts.removeBatch(keys.splice(0)) },
  }
}
