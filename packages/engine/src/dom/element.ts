export type Attribute = { name: string; namespace: string | null; value: string }

export function attributes(node: Element): Attribute[] {
  return node.attributeList ?? Object.entries(node.attrs).map(([name, value]) => ({ name, namespace: null, value }))
}

// HTML reserves the hyphenated names already assigned by SVG and MathML.
const reserved = new Set(['annotation-xml', 'color-profile', 'font-face', 'font-face-src', 'font-face-uri',
  'font-face-format', 'font-face-name', 'missing-glyph'])
export function customName(name: string) {
  return name.includes('-') && /^[a-z][^A-Z\0\t\n\f\r />]*$/.test(name) && !reserved.has(name)
}

export function canAttachShadow(node: Element) {
  return node.namespace === 'http://www.w3.org/1999/xhtml' &&
    (customName(node.tag) || /^(?:article|aside|blockquote|body|div|footer|h[1-6]|header|main|nav|p|section|span)$/.test(node.tag))
}

// Only the first slot of each name in tree order receives light DOM children.
// Layout keeps text as strings. The script bridge supplies the same text as nodes.
export function slotAssignments(root: Element, children: Element[]): Map<Element, Element[]>
export function slotAssignments(root: Element, children: Element['children']): Map<Element, Element['children']>
export function slotAssignments(root: Element, children: Element['children']) {
  const slots = new Map<Element, Element['children']>()
  const byName = new Map<string, Element['children']>()
  function visit(parent: Element) {
    for (const child of parent.children) {
      if (typeof child === 'string') continue
      if (child.tag === 'slot') {
        const name = child.attrs.name ?? ''
        const assigned: Element['children'] = []
        if (root.manual) for (const node of child.assigned ?? []) {
          if (node.parent === root.host) assigned.push(node)
        }
        slots.set(child, assigned)
        if (!byName.has(name)) byName.set(name, assigned)
      }
      visit(child)
    }
  }
  visit(root)
  if (root.manual) return slots
  for (const child of children) {
    if (typeof child !== 'string' && child.tag === '#comment') continue
    byName.get(typeof child === 'string' ? '' : child.attrs.slot ?? '')?.push(child)
  }
  return slots
}

export type Element = {
  nodeId: number
  tag: string
  namespace?: string
  prefix?: string
  // The render tree starts at <html>. Keep preceding comments and the
  // document type in source order for the document's childNodes.
  prolog?: (string | [string, string, string])[]
  attrs: Record<string, string>
  // Normal HTML only needs the null-namespace lookup above. Keep an ordered
  // list when names in different namespaces can alias the same qualified name.
  attributeList?: Attribute[]
  // Optional. Backends that expose live native views opt out of style caching.
  styleRevision?: number
  childStyleRevision?: number
  subtreeRevision?: number
  scroll?: { x: number; y: number }
  parent?: Element
  shadowRoot?: Element
  host?: Element
  manual?: boolean
  manualSlot?: Element
  assigned?: Element[]
  style?: Record<string, string>
  animated?: Record<string, Record<string, string>>
  defined?: boolean
  linkedStyle?: string
  adoptedStyles?: { css: string }[]
  children: (string | Element)[]
  value?: string
  xmlName?: string
  focused?: boolean
  checked?: boolean
  selected?: boolean
  noSelection?: boolean
  picture?: { src: string; complete: boolean; pending?: boolean; empty?: boolean; width: number; height: number; density?: number }
}

export function lazyImage(node: Element) {
  return node.tag === 'img' && node.attrs.loading?.toLowerCase() === 'lazy'
}

export function isCheckable(node: Element) {
  return node.tag === 'input' && /^(checkbox|radio)$/i.test(node.attrs.type ?? '')
}

export function checked(node: Element) {
  return node.checked ?? 'checked' in node.attrs
}

export function control(node: Element) {
  if (!('disabled' in node.attrs)) return controlKind(node)
}

// Disabled controls still have a value and a box but cannot take input.
export function controlKind(node: Element) {
  const type = node.attrs.type?.toLowerCase()
  if (node.tag === 'select') return 'select'
  if (node.tag === 'textarea') return 'text'
  if (node.tag === 'button' && (!type || type === 'submit')) return 'submit'
  if (node.tag !== 'input') return
  if (type === 'submit') return 'submit'
  if (isCheckable(node)) return 'check'
  if (!type || ['text', 'search', 'email', 'password', 'tel', 'url'].includes(type)) return 'text'
}

export function textOf(element: Element): string {
  if (element.tag === '#text' || element.tag === '#comment') return element.value ?? ''
  return element.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
}

export function selectOptions(select: Element) {
  const options: Element[] = []
  for (const child of select.children) {
    if (typeof child === 'string') continue
    if (child.tag === 'option') options.push(child)
    if (child.tag === 'optgroup') for (const row of child.children) {
      if (typeof row !== 'string' && row.tag === 'option') options.push(row)
    }
  }
  return options
}

export function optionText(option: Element) {
  return textOf(option).replace(/[ \t\n\r\f]+/g, ' ').trim()
}

export function optionDisabled(option: Element) {
  return 'disabled' in option.attrs || option.parent?.tag === 'optgroup' && 'disabled' in option.parent.attrs
}

export function selectedOptions(select: Element) {
  const options = selectOptions(select)
  const selected = options.filter(node => node.selected ?? 'selected' in node.attrs)
  if ('multiple' in select.attrs) return selected
  if (selected.length) return selected.slice(-1)
  // An explicit selectedIndex of -1 must stay empty. Only untouched single-line
  // selects default to the first enabled option.
  if (Number(select.attrs.size) > 1 || select.noSelection) return []
  const first = options.find(node => !optionDisabled(node))
  return first ? [first] : []
}

export function optionSelected(option: Element) {
  const parent = option.parent?.tag === 'optgroup' ? option.parent.parent : option.parent
  return parent?.tag === 'select' ? selectedOptions(parent).includes(option) : option.selected ?? 'selected' in option.attrs
}
