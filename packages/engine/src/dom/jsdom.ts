import { createRequire } from 'node:module'
import type { JSDOM } from 'jsdom'
import type { CreateDocument, Element, PageDocument } from './index.ts'
import { ElementTree } from './tree.ts'

const require = createRequire(import.meta.url)
type Native = globalThis.Element

// Loading jsdom is opt-in. Its window never executes page code or loads subresources.
export const createJsdomDocument: CreateDocument = html => {
  const { JSDOM, VirtualConsole } = require('jsdom') as typeof import('jsdom')
  const dom = new JSDOM(html, { virtualConsole: new VirtualConsole() })
  try { return new JsdomDocument(dom) } catch (error) { dom.window.close(); throw error }
}

class JsdomDocument extends ElementTree implements PageDocument {
  readonly #dom: JSDOM
  readonly #native = new Map<number, Native>()
  readonly #views = new WeakMap<Native, Element>()
  readonly documentElement: Element
  readonly body: Element

  constructor(dom: JSDOM) {
    super()
    this.#dom = dom
    const { document } = dom.window
    if (!document.body || document.body.localName !== 'body') throw new Error('Missing document body')
    this.documentElement = this.#register(document.documentElement, 0)
    this.body = this.#view(document.body)
  }

  get title() { return this.#dom.window.document.title }
  set title(value) { this.#dom.window.document.title = value }

  #view(native: Native) {
    return this.#views.get(native) ?? this.#register(native, 0)
  }

  #element(id: number) {
    const node = this.#native.get(id)
    if (!node) throw new Error('Unknown node')
    return node
  }

  // The renderer gets a stable view, not a second mutable tree.
  #register(native: Native, depth: number): Element {
    if (depth > 128 || this.nodes.size >= 12000) throw new Error('Document too complex')
    const nodeId = this.nodes.size + 1
    const owner = this
    const view: Element = {
      nodeId, tag: native.localName,
      get parent() { return native.parentElement ? owner.#view(native.parentElement) : undefined },
      get attrs() { return Object.fromEntries(Array.from(native.attributes, attr => [attr.name, attr.value])) },
      get children() {
        const result: (Element | string)[] = []
        for (const child of native.childNodes) {
          if (child.nodeType === 1) result.push(owner.#view(child as Native))
          if (child.nodeType === 3) result.push(child.nodeValue ?? '')
        }
        return result
      },
      get value() { if ('value' in native) return String(native.value) },
      set value(value) { if ('value' in native) native.value = value ?? '' },
    }
    this.#native.set(nodeId, native)
    this.#views.set(native, view)
    this.nodes.set(nodeId, view)
    for (const child of native.children) this.#register(child, depth + 1)
    return view
  }

  override getElementById(id: string) {
    const el = this.#dom.window.document.getElementById(id)
    return el ? this.#view(el) : null
  }

  #scope(scope?: Element) {
    return scope ? this.#element(scope.nodeId) : this.#dom.window.document
  }

  querySelector(selector: string, scope?: Element) {
    const el = this.#scope(scope).querySelector(selector)
    return el ? this.#view(el) : null
  }

  querySelectorAll(selector: string, scope?: Element) {
    return Array.from(this.#scope(scope).querySelectorAll(selector), el => this.#view(el))
  }

  createElement(name: string) {
    if (!/^[a-z][\w-]{0,80}$/i.test(name)) throw new Error('Invalid element')
    return this.#register(this.#dom.window.document.createElement(name), 0)
  }

  clone(node: Element, deep: boolean) {
    return this.#register(this.#element(node.nodeId).cloneNode(deep) as Native, 0)
  }

  insert(parent: Element, child: Element | string, before?: Element) {
    const target = this.#element(parent.nodeId)
    const part = typeof child === 'string' ? this.#dom.window.document.createTextNode(child) : this.#element(child.nodeId)
    if (typeof child !== 'string') {
      let depth = 1
      for (let n = target.parentElement; n; n = n.parentElement) depth++
      const check = (node: Element, level: number) => {
        if (level > 128) throw new Error('Document too complex')
        for (const item of node.children) if (typeof item !== 'string') check(item, level + 1)
      }
      check(child, depth)
    }
    target.insertBefore(part, before ? this.#element(before.nodeId) : null)
    this.revision++
  }

  setText(id: number, value: string) {
    this.#element(id).textContent = value
    this.revision++
  }

  inlineStyle(id: number, property: string) {
    return (this.#element(id) as HTMLElement).style?.getPropertyValue(property) ?? ''
  }

  change(id: number, name: string, value: string) {
    const node = this.#element(id)
    if (name === 'textContent') return this.setText(id, value)
    if (name === 'value') this.node(id).value = value
    else if (name.startsWith('style.')) (node as HTMLElement).style.setProperty(name.slice(6), value)
    else if (name.startsWith('remove.')) node.removeAttribute(name.slice(7))
    else if (name === 'hidden') node.toggleAttribute('hidden', !!value)
    else if (/^[a-z][\w-]{0,80}$/i.test(name) && !/^on/i.test(name)) node.setAttribute(name, value)
    else return
    this.revision++
  }

  dispose() {
    this.#dom.window.close()
    this.#native.clear()
    this.nodes.clear()
  }
}
