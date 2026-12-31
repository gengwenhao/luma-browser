export type Element = {
  nodeId: number
  tag: string
  namespace?: string
  attrs: Record<string, string>
  parent?: Element
  shadowRoot?: Element
  host?: Element
  style?: Record<string, string>
  linkedStyle?: string
  adoptedStyles?: { css: string }[]
  children: (string | Element)[]
  value?: string
  checked?: boolean
  selected?: boolean
  noSelection?: boolean
  picture?: { src: string; complete: boolean; width: number; height: number }
}

export function isCheckable(node: Element) {
  return node.tag === 'input' && /^(checkbox|radio)$/i.test(node.attrs.type ?? '')
}

export function checked(node: Element) {
  return node.checked ?? 'checked' in node.attrs
}

export function control(node: Element) {
  if ('disabled' in node.attrs) return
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
