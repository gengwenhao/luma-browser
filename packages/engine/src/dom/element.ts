export type Element = {
  nodeId: number
  tag: string
  attrs: Record<string, string>
  parent?: Element
  style?: Record<string, string>
  children: (string | Element)[]
  value?: string
}

export function control(node: Element) {
  if ('disabled' in node.attrs) return
  const type = node.attrs.type?.toLowerCase()
  if (node.tag === 'textarea') return 'text'
  if (node.tag === 'button' && (!type || type === 'submit')) return 'submit'
  if (node.tag !== 'input') return
  if (type === 'submit') return 'submit'
  if (!type || ['text', 'search', 'email', 'password', 'tel', 'url'].includes(type)) return 'text'
}

export function textOf(element: Element): string {
  return element.children.map(child => typeof child === 'string' ? child : textOf(child)).join('')
}
