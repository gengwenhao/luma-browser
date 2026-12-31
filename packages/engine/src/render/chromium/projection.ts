import { imageSize } from 'image-size'
import type { Element } from '../../dom/index.ts'
import type { ImageFiles } from '../index.ts'

const skip = new Set(['base', 'meta', 'link', 'style', 'script', 'noscript', 'iframe', 'frame', 'object', 'embed', 'template'])
const empty = new Set(['area', 'br', 'col', 'hr', 'img', 'input', 'source', 'track', 'wbr'])
const escape = (value: string) => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('"', '&quot;')

// A presentation-only copy. URLs are resolved by Luma's loader, never by the layout process.
export function project(body: Element, styles: string[], files: ImageFiles) {
  const elements = new Map<number, Element>()
  const pictures = new Map<string, string>()
  function picture(src: string) {
    if (pictures.has(src)) return pictures.get(src)
    const bytes = files.get(src)
    if (!bytes) return
    try {
      const type = imageSize(bytes).type
      const mime = type === 'svg' ? 'svg+xml' : type === 'jpg' ? 'jpeg' : type
      if (!mime || !['png', 'webp', 'jpeg', 'svg+xml'].includes(mime)) return
      const data = 'data:image/' + mime + ';base64,' + bytes.toString('base64')
      pictures.set(src, data)
      return data
    } catch { return }
  }

  function attrs(node: Element) {
    elements.set(node.nodeId, node)
    const values = { ...node.attrs }
    if (node.tag === 'input' && node.value != null) values.value = node.value
    if (node.style) values.style = (values.style ?? '') + ';' +
      Object.entries(node.style).map(([name, value]) => name + ':' + value).join(';')
    let markup = ' data-luma-node="' + node.nodeId + '"'
    for (const [key, raw] of Object.entries(values)) {
      if (!/^[a-z_:][\w:.-]*$/i.test(key) || /^(?:on|data-luma-node$|srcdoc$|srcset$|autofocus$|ping$)/i.test(key)) continue
      const value = /^(src|poster)$/i.test(key) ? picture(raw) : raw
      if (value !== undefined) markup += ' ' + key + '="' + escape(value) + '"'
    }
    return markup
  }

  function serialize(node: Element): string {
    const tag = node.tag
    if (skip.has(tag.toLowerCase()) || !/^[a-z][\w-]*$/i.test(tag)) return ''
    const open = '<' + tag + attrs(node) + '>'
    if (empty.has(tag)) return open
    const children = tag === 'textarea' && node.value != null ? [node.value] : node.children
    return open + children.map(child => typeof child === 'string' ? escape(child) : serialize(child)).join('') + '</' + tag + '>'
  }

  const policy = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; base-uri 'none'"
  const head = '<meta http-equiv="Content-Security-Policy" content="' + policy + '">'
  const css = styles.map(source => '<style>' + source.replace(/<\/style/gi, '<\\/style') + '</style>').join('')
  const html = '<!doctype html><html' + (body.parent ? attrs(body.parent) : '') + '><head>' + head +
    css + '</head>' + serialize(body) + '</html>'
  return { elements, html }
}
