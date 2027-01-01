import { textOf, type Element } from '../dom/index.ts'
import type { Props } from './style.ts'
import { transformCase } from './text.ts'

const hidden = /^(?:template|noscript|#comment)$/
const blockTags = /^(?:address|article|aside|blockquote|body|caption|center|dd|details|dialog|dir|div|dl|dt|fieldset|figcaption|figure|footer|form|h[1-6]|header|hgroup|hr|html|legend|li|main|menu|nav|ol|optgroup|option|p|pre|section|summary|table|ul)$/
const neverPainted = /^(?:clipPath|clippath|defs|desc|marker|mask|metadata|pattern|stop|symbol|title)$/
const tableGroup = /^(?:thead|tbody|tfoot)$/
const replaced = /^(?:img|textarea|input|audio|video|canvas|iframe|embed|object|progress|meter)$/

// HTML §3.2.7. Required breaks between blocks collapse to their maximum;
// actual line feeds (<br> and preserved newlines) do not. Soft wraps and
// generated content never become part of an element's DOM text.
export function innerText(root: Element, style: (node: Element) => Props) {
  for (let node: Element | undefined = root; node; node = node.parent ?? node.host) {
    if (node === root && node.tag === 'iframe') return ''
    if (hidden.test(node.tag) || style(node).display === 'none' || node !== root && replaced.test(node.tag)) return textOf(root)
  }
  let result = '', breaks = 0, space = false, inLine = false
  function boundary(count: number) {
    space = false
    inLine = false
    breaks = Math.max(breaks, count)
  }
  function append(value: string) {
    if (!value) return
    if (result && breaks) result += '\n'.repeat(breaks)
    else if (space && inLine) result += ' '
    breaks = 0
    space = false
    result += value
    inLine = !value.endsWith('\n')
  }
  function text(value: string, css: Props) {
    const mode = css['white-space']
    const input = transformCase(value, css, space || breaks ? '' : result)
    if (mode === 'pre' || mode === 'pre-wrap' || mode === 'break-spaces') return append(input)
    const lines = mode === 'pre-line' ? input.split('\n') : [input]
    for (let i = 0; i < lines.length; i++) {
      if (i) { space = false; append('\n') }
      const line = lines[i]!.replace(/[\t\n\f\r ]+/g, ' ')
      if (line.startsWith(' ')) space = true
      append(line.replace(/^ | $/g, ''))
      if (line.endsWith(' ')) space = true
    }
  }
  function collect(node: Element) {
    const css = style(node)
    if (hidden.test(node.tag) || css.display === 'none') return
    if (node.namespace === 'http://www.w3.org/2000/svg' && neverPainted.test(node.tag)) return
    const visible = css.visibility !== 'hidden' && css.visibility !== 'collapse'
    if (node.tag === 'br') {
      if (visible && node !== root) { space = false; append('\n') }
      return
    }
    const display = node.tag === 'tr' ? 'table-row' : css.display ?? (blockTags.test(node.tag) ? 'block' : 'inline')
    const block = /^(?:block|list-item|flow-root|flex|grid|table|table-caption)$/.test(display)
    const count = visible && node !== root ? node.tag === 'p' ? 2 : block ? 1 : 0 : 0
    const atomic = visible && !block && (replaced.test(node.tag) || /^inline-(block|flex|grid|table)$/.test(display))
    if (count) boundary(count)
    if (atomic) {
      // Spaces on opposite sides of a replaced box never collapse together.
      if (space && inLine) { space = false; append(' ') }
      inLine = space = false
    }
    let last = ''
    const closed = node.tag === 'details' && !('open' in node.attrs)
    for (const child of replaced.test(node.tag) ? [] : node.children) {
      if (typeof child === 'string') {
        if (!child.trim() && (node.tag === 'table' || node.tag === 'tr' || tableGroup.test(node.tag))) continue
        if (visible && !closed && !node.shadowRoot && node.tag !== 'select' &&
            !(node.tag === 'optgroup' && node.parent?.tag === 'select') &&
            (node.namespace !== 'http://www.w3.org/2000/svg' || /^(text|tspan|textPath)$/.test(node.tag))) text(child, css)
        continue
      }
      if (closed && child.tag !== 'summary') continue
      if (node.tag === 'optgroup' && node.parent?.tag === 'select' && child.tag !== 'option') continue
      const childStyle = style(child)
      if (childStyle.display === 'none' || hidden.test(child.tag)) continue
      const kind = child.tag === 'tr' || tableGroup.test(child.tag) && child.children.some(c => typeof c !== 'string' && c.tag === 'tr')
        ? 'table-row' : child.tag === 'td' || child.tag === 'th' ? 'table-cell' : childStyle.display
      if (kind && kind === last && (kind === 'table-cell' || kind === 'table-row')) {
        space = false
        append(kind === 'table-cell' ? '\t' : '\n')
      }
      collect(child)
      last = kind ?? ''
    }
    if (atomic) { space = false; inLine = true }
    if (count) boundary(count)
  }
  collect(root)
  return result
}
