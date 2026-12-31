import { checked, control, textOf, selectedOptions, optionDisabled, optionText, type Element } from './element.ts'

// A shadow tree has its own cascade. Traverse light children only, in document order.
export function styleSources(root: Element) {
  const sources: string[] = []
  function visit(node: Element) {
    if ((node.tag === 'style' || node.tag === 'link') && !('disabled' in node.attrs)) {
      const css = node.tag === 'style' ? textOf(node) : node.linkedStyle
      const media = node.attrs.media
      if (css) sources.push(media ? '@media ' + media + '{' + css + '}' : css)
    }
    for (const child of node.children) if (typeof child !== 'string') visit(child)
  }
  visit(root)
  for (const sheet of root.adoptedStyles ?? []) if (sheet.css) sources.push(sheet.css)
  return sources
}

// Stable node numbers and form submission are shared by both DOM implementations.
export abstract class ElementTree {
  abstract readonly documentElement: Element
  protected readonly nodes = new Map<number, Element>()
  #elements = 0

  // Text, comments and fragments now have identities too. Keep the original element
  // budget and a second limit covering all handles, including detached nodes.
  protected checkCapacity(element: boolean) {
    if (this.nodes.size >= 32768 || (element && ++this.#elements > 12000)) throw new Error('Document too complex')
  }
  #styles: string[] = []
  #styled = -1
  readonly scripts: string[] = []
  revision = 0

  protected *descendants(root: Element): Generator<Element> {
    for (const child of root.children) {
      if (typeof child === 'string') continue
      yield child
      yield* this.descendants(child)
    }
  }

  *elements() {
    yield this.documentElement
    yield* this.descendants(this.documentElement)
  }

  // Follow document order, including styles injected or removed after the first render.
  // Keep the array stable when an unrelated DOM change didn't affect the cascade.
  get styles() {
    if (this.#styled === this.revision) return this.#styles
    const sources = styleSources(this.documentElement)
    if (sources.length !== this.#styles.length || sources.some((s, i) => s !== this.#styles[i])) this.#styles = sources
    this.#styled = this.revision
    return this.#styles
  }

  // A script can move or clone entire subtrees, so resolve ownership from the live document.
  #owner(node?: Element) {
    if (!node || !['input', 'textarea', 'button', 'select'].includes(node.tag)) return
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

  formOwner(id: number) { return this.#owner(this.nodes.get(id)) }
  hasForm(id: number) { return !!this.formOwner(id) }

  formURL(id: number, base: string) {
    const result = this.submission(id, base)
    if (!result?.body) return result?.url
  }

  submission(id: number, base: string) {
    const trigger = this.nodes.get(id)
    const form = trigger?.tag === 'form' ? trigger : this.formOwner(id)
    if (!form) return
    let root = form
    while (root.parent) root = root.parent
    if (root !== this.documentElement) return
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
      if (node.tag === 'select') {
        for (const option of selectedOptions(node)) {
          if (!optionDisabled(option)) query.append(node.attrs.name, option.attrs.value ?? optionText(option))
        }
        continue
      }
      if (control(node) === 'check' && checked(node)) query.append(node.attrs.name, node.value ?? node.attrs.value ?? 'on')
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
