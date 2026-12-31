import { control, type Element } from './element.ts'

// Stable node numbers and form submission are shared by both DOM implementations.
export abstract class ElementTree {
  abstract readonly documentElement: Element
  protected readonly nodes = new Map<number, Element>()
  readonly styles: string[] = []
  readonly scripts: string[] = []
  revision = 0

  protected *descendants(root: Element): Generator<Element> {
    for (const child of root.children) {
      if (typeof child === 'string') continue
      yield child
      yield* this.descendants(child)
    }
  }

  elements() {
    return this.nodes.values()
  }

  // A script can move or clone entire subtrees, so resolve ownership from the live document.
  #owner(node?: Element) {
    if (!node || !['input', 'textarea', 'button'].includes(node.tag)) return
    let ancestor = node.parent
    let form: Element | undefined
    while (ancestor && ancestor !== this.documentElement) {
      if (!form && ancestor.tag === 'form') form = ancestor
      ancestor = ancestor.parent
    }
    if (!ancestor) return
    if (node.attrs.form !== undefined) {
      if (!node.attrs.form) return
      const explicit = this.getElementById(node.attrs.form)
      return explicit?.tag === 'form' ? explicit : undefined
    }
    return form
  }

  hasForm(id: number) { return !!this.#owner(this.nodes.get(id)) }

  formURL(id: number, base: string) {
    const result = this.submission(id, base)
    if (!result?.body) return result?.url
  }

  submission(id: number, base: string) {
    const form = this.#owner(this.nodes.get(id))
    if (!form) return
    const method = (form.attrs.method ?? 'get').toLowerCase()
    if (method !== 'get' && method !== 'post') return
    if (method === 'post' && form.attrs.enctype && form.attrs.enctype !== 'application/x-www-form-urlencoded') return
    const url = new URL(form.attrs.action || base, base)
    const query = new URLSearchParams()
    const formId = form.attrs.id && this.getElementById(form.attrs.id) === form ? form.attrs.id : undefined
    for (const node of this.descendants(this.documentElement)) {
      if (!node.attrs.name || 'disabled' in node.attrs) continue
      if (node.attrs.form !== undefined ? node.attrs.form !== formId : this.#owner(node) !== form) continue
      if (node.attrs.type?.toLowerCase() === 'password' && method !== 'post') return
      if (control(node) === 'text' || (node.tag === 'input' && node.attrs.type?.toLowerCase() === 'hidden') ||
        (node.nodeId === id && control(node) === 'submit')) {
        query.append(node.attrs.name, node.value ?? node.attrs.value ?? '')
      }
    }
    if (method === 'post') return { url, body: query }
    url.search = query.toString()
    return { url }
  }

  getElementById(id: string) {
    if (!id) return null
    if (this.documentElement.attrs.id === id) return this.documentElement
    for (const node of this.descendants(this.documentElement)) if (node.attrs.id === id) return node
    return null
  }

  node(id: number) {
    const item = this.nodes.get(id)
    if (!item) throw new Error('Unknown node')
    return item
  }
}
