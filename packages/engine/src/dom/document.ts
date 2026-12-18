import { parse, type DefaultTreeAdapterTypes as HTML } from 'parse5'
import { control, textOf, type Element } from './element.ts'
import { selector } from './selectors.ts'
import type { CreateDocument, PageDocument } from './index.ts'

export const createDocument: CreateDocument = html => new Document(html)

// Keep one node per element. The JS engine only knows the corresponding number.
class Document implements PageDocument {
  readonly body: Element
  readonly documentElement: Element
  title: string
  readonly styles: string[] = []
  readonly scripts: string[] = []
  readonly #nodes = new Map<number, Element>()
  #nextId = 1
  revision = 0

  constructor(html: string) {
    const convert = (source: HTML.Element, depth = 0, parent?: Element): Element => {
      if (depth > 128 || this.#nodes.size >= 12000) throw new Error('Document too complex')
      const node: Element = {
        nodeId: this.#nextId++,
        tag: source.tagName,
        parent,
        attrs: Object.fromEntries(source.attrs.map(attr => [attr.name, attr.value])),
        children: [],
      }
      this.#nodes.set(node.nodeId, node)
      for (const child of source.childNodes) {
        if ('tagName' in child) node.children.push(convert(child, depth + 1, node))
        else if ('value' in child) node.children.push(child.value)
      }
      if (node.tag === 'textarea') node.value = textOf(node)
      else if (control(node) === 'text') node.value = node.attrs.value ?? ''
      return node
    }
    const root = parse(html).childNodes.find((n): n is HTML.Element => 'tagName' in n)
    if (!root) throw new Error('Missing document element')
    this.documentElement = convert(root)
    const elements = [...this.#nodes.values()]
    this.body = elements.find(node => node.tag === 'body')!
    if (!this.body) throw new Error('Only documents with a body are supported')
    const title = elements.find(node => node.tag === 'title')
    this.title = title ? textOf(title).replace(/\s+/g, ' ').trim().slice(0, 180) : ''
  }

  *#descendants(root: Element): Generator<Element> {
    for (const child of root.children) {
      if (typeof child === 'string') continue
      yield child
      yield* this.#descendants(child)
    }
  }

  *#matches(query: string, scope?: Element) {
    const rule = selector(query)
    if (!rule) return
    const root = scope ?? this.documentElement
    if (!scope && rule.matches(root)) yield root
    for (const node of this.#descendants(root)) if (rule.matches(node)) yield node
  }

  querySelector(query: string, scope?: Element) {
    return this.#matches(query, scope).next().value ?? null
  }

  querySelectorAll(query: string, scope?: Element) {
    return [...this.#matches(query, scope)]
  }

  createElement(name: string): Element {
    if (!/^[a-z][\w-]{0,80}$/i.test(name) || this.#nextId > 12000) throw new Error('Invalid or excessive element')
    const node: Element = { tag: name.toLowerCase(), nodeId: this.#nextId++, attrs: {}, children: [] }
    this.#nodes.set(node.nodeId, node)
    return node
  }

  clone(node: Element, deep: boolean): Element {
    const copy = this.createElement(node.tag)
    copy.attrs = { ...node.attrs }
    if (node.value !== undefined) copy.value = node.value
    if (node.style) copy.style = { ...node.style }
    if (deep) for (const child of node.children) {
      if (typeof child === 'string') copy.children.push(child)
      else {
        const nested = this.clone(child, true)
        nested.parent = copy
        copy.children.push(nested)
      }
    }
    return copy
  }

  insert(parent: Element, child: Element | string, before?: Element) {
    if (before && before.parent !== parent) throw new Error('Unknown insertion point')
    if (typeof child !== 'string') {
      if (child === before) return
      let depth = 0
      for (let ancestor: Element | undefined = parent; ancestor; ancestor = ancestor.parent) {
        if (ancestor === child) throw new Error('Cannot insert an ancestor')
        depth++
      }
      function checkDepth(node: Element, level: number) {
        if (level > 128) throw new Error('Document too complex')
        for (const part of node.children) if (typeof part !== 'string') checkDepth(part, level + 1)
      }
      checkDepth(child, depth)
      if (child.parent) {
        const siblings = child.parent.children
        siblings.splice(siblings.indexOf(child), 1)
      }
      child.parent = parent
    }
    parent.children.splice(before ? parent.children.indexOf(before) : parent.children.length, 0, child)
    this.revision++
  }

  // Keep mutations synchronous so the next line of page JS sees the new value.
  change(id: number, name: string, value: string) {
    const target = this.node(id)
    if (name === 'textContent') return this.setText(id, value)
    if (name === 'value') target.value = value
    else if (name.startsWith('style.') && /^style\.[a-z-]{1,50}$/.test(name)) {
      target.style ??= Object.create(null) as Record<string, string>
      if (value) target.style[name.slice(6)] = value
      else delete target.style[name.slice(6)]
    } else if (name.startsWith('remove.')) delete target.attrs[name.slice(7)]
    else if (['class', 'id', 'style', 'title', 'src', 'alt', 'type', 'open', 'name', 'form', 'action', 'method', 'disabled', 'readonly'].includes(name) ||
      /^(data|aria)-[a-z0-9-]{1,80}$/.test(name)) target.attrs[name] = value
    else if (name === 'hidden') {
      if (value) target.attrs.hidden = ''
      else delete target.attrs.hidden
    } else return
    this.revision++
  }

  elements() {
    return this.#nodes.values()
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

  hasForm(id: number) { return !!this.#owner(this.#nodes.get(id)) }

  formURL(id: number, base: string) {
    const form = this.#owner(this.#nodes.get(id))
    if (!form || (form.attrs.method ?? 'get').toLowerCase() !== 'get') return
    const url = new URL(form.attrs.action || base, base)
    const query = new URLSearchParams()
    const formId = form.attrs.id && this.getElementById(form.attrs.id) === form ? form.attrs.id : undefined
    for (const node of this.#descendants(this.documentElement)) {
      if (!node.attrs.name || 'disabled' in node.attrs) continue
      if (node.attrs.form !== undefined ? node.attrs.form !== formId : this.#owner(node) !== form) continue
      if (control(node) === 'text' || (node.tag === 'input' && node.attrs.type?.toLowerCase() === 'hidden') ||
        (node.nodeId === id && control(node) === 'submit')) {
        query.append(node.attrs.name, node.value ?? node.attrs.value ?? '')
      }
    }
    url.search = query.toString()
    return url
  }

  getElementById(id: string) {
    if (!id) return null
    if (this.documentElement.attrs.id === id) return this.documentElement
    for (const node of this.#descendants(this.documentElement)) if (node.attrs.id === id) return node
    return null
  }

  node(id: number) {
    const item = this.#nodes.get(id)
    if (!item) throw new Error('Unknown node')
    return item
  }

  setText(id: number, value: string) {
    const target = this.node(id)
    const detach = (child: Element | string) => {
      if (typeof child === 'string') return
      this.#nodes.delete(child.nodeId)
      child.children.forEach(detach)
    }
    target.children.forEach(detach)
    target.children = value ? [value] : []
    this.revision++
  }
}
