import { hash } from 'node:crypto'
import { GlobalFonts, loadImage, type Image } from '@napi-rs/canvas'
import type { ChildNode } from 'postcss'
import { lazyImage, type Element } from '../dom/index.ts'
import type { Artwork } from './index.ts'
import { fontCollection, type FontSpec } from './fonts.ts'
import { generatedText } from './content.ts'
import { transformCase } from './text.ts'
import { pseudoStyle, type Props, type styleSheet } from './style.ts'

let nextAlias = 0
type FontKey = NonNullable<ReturnType<typeof GlobalFonts.register>>
// Skia removes all aliases of the same face together, even across documents.
const registered = new Map<string, { key: FontKey; alias: string; references: number }>()

export function pageArtwork(resources: Artwork | undefined, images: Map<string, Image>) {
  const fonts = fontCollection()
  const downloads = new Map<string, Promise<string | undefined>>()
  const used: string[] = []
  const address = resources?.address ?? 'about:blank'

  function onFont(nodes: ChildNode[], index: number) {
    const fields = new Map<string, string>()
    for (const node of nodes) if (node.type === 'decl') fields.set(node.prop.toLowerCase(), node.value.trim())
    const family = fields.get('font-family')?.replace(/^['"]|['"]$/g, '')
    const src = fields.get('src')
    if (!family || !src) return
    let base = address
    try { base = new URL(resources?.styleBases[index] ?? '', address).href } catch { /* Inline sheet */ }
    const face = fonts.register({ family, src, weight: fields.get('font-weight') ?? 'normal',
      style: fields.get('font-style') ?? 'normal', unicodeRange: fields.get('unicode-range') ?? 'U+0-10FFFF' }, base, true)
    if (face) fonts.include(face)
  }

  // The same selection drives initial preloading, later DOM writes and
  // document.fonts.load(). A rule with a disjoint unicode-range costs no I/O.
  function apply(node: Element, css: Props, preload?: Set<number>) {
    if (!fonts.faces.size || css.display === 'none' || css.visibility === 'hidden') return css
    function resolve(style: Props, text: string) {
      if (!text || !style['font-family']) return
      const aliases = new Set<string>()
      for (const face of fonts.match(style, transformCase(text, style))) {
        if (face.alias) aliases.add(face.alias)
        else if (face.status === 'unloaded') {
          if (preload) preload.add(face.id)
          else resources?.requestFont?.(face.id)
        }
      }
      if (aliases.size) style.fontAlias = [...aliases].join(',')
      else delete style.fontAlias
    }
    if (css['font-family'] && !['style', 'script', 'template', 'noscript'].includes(node.tag)) {
      const text = node.children.filter(child => typeof child === 'string').join('').trim()
      // Empty inlines still need metrics from the first available face.
      const emptyInline = css.display === 'inline' && !node.children.length
      resolve(css, text || node.value || node.attrs.placeholder || node.attrs.alt || (emptyInline ? ' ' : ''))
    }
    for (const pseudo of ['before', 'after'] as const) {
      const style = pseudoStyle(css, pseudo)
      if (style?.content && style.display !== 'none') resolve(style, generatedText(style.content, node) ?? '')
    }
    return css
  }

  async function prepare(body: Element, style: ReturnType<ReturnType<typeof styleSheet>>) {
    const sources = new Set<string>()
    const preload = new Set<number>()
    function visit(node: Element, parent: Props) {
      if (['script', 'style', 'noscript', 'template'].includes(node.tag)) return
      const css = style(node, parent)
      if (css.display === 'none' || css.visibility === 'hidden') return
      const src = node.tag === 'img' ? node.picture?.src ?? node.attrs.src : node.tag === 'video' ? node.attrs.poster : undefined
      if (src && !images.has(src) && !lazyImage(node)) sources.add(src)
      apply(node, css, preload)
      for (const child of node.children) if (typeof child !== 'string') visit(child, css)
    }
    visit(body, body.parent ? style(body.parent, {}) : {})
    const pictures = [...sources].slice(0, 52).map(async src => {
      try {
        const data = await resources?.load(src, 'image')
        if (data) images.set(src, await loadImage(data))
      } catch { /* Keep the fallback content. */ }
    })
    await Promise.all([...pictures, ...[...preload].slice(0, 3).map(id => loadFont(id))])
  }

  async function download(url: string, stop?: AbortSignal) {
    try {
      const data = await resources?.load(url, 'font', stop)
      if (!data || stop?.aborted) return
      const id = hash('sha256', data)
      let face = registered.get(id)
      if (!face) {
        const alias = 'LumaWeb' + ++nextAlias
        const key = GlobalFonts.register(data, alias)
        if (!key) return
        face = { key, alias, references: 0 }
        registered.set(id, face)
      }
      face.references++
      used.push(id)
      return face.alias
    } catch { return }
  }

  async function loadFont(id: number, stop?: AbortSignal) {
    const face = fonts.faces.get(id)
    if (!face) return false
    face.status = 'loading'
    if (face.url) {
      if (!downloads.has(face.url)) downloads.set(face.url, download(face.url, stop))
      face.alias = await downloads.get(face.url)
    }
    face.status = face.alias ? 'loaded' : 'error'
    return !!face.alias
  }

  return {
    onFont, prepare, apply, loadFont, fonts,
    createFont: (spec: FontSpec) => fonts.register(spec, address)?.id ?? 0,
    dispose() {
      const remove: FontKey[] = []
      for (const id of used.splice(0)) {
        const face = registered.get(id)!
        if (--face.references === 0) {
          registered.delete(id)
          remove.push(face.key)
        }
      }
      if (remove.length) GlobalFonts.removeBatch(remove)
    },
  }
}
