import { createRequire } from 'node:module'
import type { JSDOM } from 'jsdom'
import type { CreateDocument, Element, PageDocument } from './index.ts'
import { ElementTree } from './tree.ts'

const require = createRequire(import.meta.url)
type Native = globalThis.Element | Text | Comment | ProcessingInstruction | DocumentFragment

// A template document has no browsing context. Use only its public CSS parser,
// never attach a page or expose its objects to the script VM.
export function createDeclaration() {
  const { JSDOM } = require('jsdom') as typeof import('jsdom')
  return JSDOM.fragment('').ownerDocument.createElement('span').style
}

// The full jsdom document is opt-in. Its window never executes page code or loads subresources.
export const createJsdomDocument: CreateDocument = html => {
  const { JSDOM, VirtualConsole } = require('jsdom') as typeof import('jsdom')
  const dom = new JSDOM(html, { virtualConsole: new VirtualConsole() })
  try { return new JsdomDocument(dom, /shadowrootmode/i.test(html)) } catch (error) { dom.window.close(); throw error }
}

class JsdomDocument extends ElementTree implements PageDocument {
  readonly #dom: JSDOM
  readonly #native = new Map<number, Native>()
  readonly #views = new WeakMap<Native, Element>()
  #nextId = 1
  readonly documentElement: Element
  readonly compatMode: string
  readonly body: Element

  constructor(dom: JSDOM, declarative: boolean) {
    super()
    this.#dom = dom
    const { document } = dom.window
    this.compatMode = document.compatMode
    if (!document.body || document.body.localName !== 'body') throw new Error('Missing document body')
    this.documentElement = this.#register(document.documentElement, 0)
    this.body = this.#view(document.body)
    if (declarative) this.attachDeclarativeRoots()
  }

  get title() { return this.#dom.window.document.title }
  set title(value) { this.#dom.window.document.title = value }

  #view(native: Native) {
    return this.#views.get(native) ?? this.#register(native, 0)
  }

  #node(id: number) {
    const node = this.#native.get(id)
    if (!node) throw new Error('Unknown node')
    return node
  }

  #element(id: number) {
    const node = this.#node(id)
    if (node.nodeType !== 1) throw new Error('Expected an element')
    return node as globalThis.Element
  }

  // The renderer gets a stable view, not a second mutable tree.
  #register(native: Native, depth: number): Element {
    if (depth > 128) throw new Error('Document too complex')
    this.checkCapacity(native.nodeType === 1)
    const nodeId = this.#nextId++
    const owner = this
    const element = 'localName' in native ? native : undefined
    const view: Element = {
      nodeId, tag: native.nodeType === 4 ? '#text' : native.nodeType === 7 ? '#comment' : element?.localName ?? native.nodeName,
      xmlName: native.nodeType === 4 || native.nodeType === 7 ? native.nodeName : undefined,
      namespace: element?.namespaceURI ?? undefined,
      prefix: element?.prefix ?? undefined,
      get parent() {
        const parent = native.parentNode
        return parent && parent.nodeType !== 9 ? owner.#view(parent as Native) : undefined
      },
      get attrs() {
        return element ? Object.fromEntries(Array.from(element.attributes).filter(attr => !attr.namespaceURI).map(attr => [attr.name, attr.value])) : {}
      },
      get attributeList() {
        return element && Array.from(element.attributes, a => ({ name: a.name, namespace: a.namespaceURI, value: a.value }))
      },
      get children() {
        const result: (Element | string)[] = []
        for (const child of native.childNodes) {
          if (child.nodeType === 1) result.push(owner.#view(child as Native))
          if (child.nodeType === 3 || child.nodeType === 4) result.push(child.nodeValue ?? '')
        }
        return result
      },
      get noSelection() { return 'selectedIndex' in native && native.selectedIndex === -1 },
      get focused() { return element?.matches(':focus') },
      get selected() { if ('selected' in native) return !!native.selected },
      get checked() { if ('checked' in native) return !!native.checked },
      set checked(value) { if ('checked' in native) native.checked = !!value },
      get value() {
        if ('data' in native && native.nodeType !== 1) return String(native.data)
        if ('value' in native) return String(native.value)
      },
      set value(value) { if ('value' in native) native.value = value ?? '' },
    }
    if (element && element === element.ownerDocument.documentElement) {
      for (const child of Array.from(element.ownerDocument.childNodes)) {
        if (child === element) break
        if (child.nodeType === 10) {
          const type = child as DocumentType
          view.prolog ??= []
          view.prolog.push([type.name, type.publicId, type.systemId])
        } else if (child.nodeType === 8) (view.prolog ??= []).push(child.nodeValue ?? '')
      }
    }
    this.#native.set(nodeId, native)
    this.#views.set(native, view)
    this.nodes.set(nodeId, view)
    if ('children' in native) for (const child of native.children) this.#register(child, depth + 1)
    return view
  }

  override getElementById(id: string) {
    const el = this.#dom.window.document.getElementById(id)
    return el ? this.#view(el) : null
  }

  #scope(scope?: Element) {
    return scope ? this.#node(scope.nodeId) as ParentNode : this.#dom.window.document
  }

  matches(node: Element, query: string) {
    // The custom element registry belongs to QuickJS, never jsdom's window.
    if (query.includes(':defined')) return super.matches(node, query)
    return this.#element(node.nodeId).matches(query)
  }

  querySelector(selector: string, scope?: Element) {
    if (selector.includes(':defined')) return this.matching(selector, scope).next().value ?? null
    const el = this.#scope(scope).querySelector(selector)
    return el ? this.#view(el) : null
  }

  querySelectorAll(selector: string, scope?: Element) {
    if (selector.includes(':defined')) return [...this.matching(selector, scope)]
    return Array.from(this.#scope(scope).querySelectorAll(selector), el => this.#view(el))
  }

  parseHTML(markup: string) {
    const parser = new this.#dom.window.DOMParser()
    return this.#register(parser.parseFromString(markup, 'text/html').documentElement, 0)
  }

  createElement(name: string, namespace?: string, prefix?: string) {
    if (name.length > 81) throw new Error('Invalid element')
    const doc = this.#dom.window.document
    const qualified = prefix ? prefix + ':' + name : name
    return this.#register(namespace === undefined ? doc.createElement(name) : doc.createElementNS(namespace, qualified), 0)
  }

  createData(tag: '#text' | '#comment' | '#document-fragment', data: string, xmlName?: string) {
    const doc = this.#dom.window.document
    if (xmlName && tag === '#comment') return this.#register(doc.createProcessingInstruction(xmlName, data), 0)
    if (xmlName && tag === '#text') return this.#register(doc.implementation.createDocument(null, '').createCDATASection(data), 0)
    if (tag === '#text') return this.#register(doc.createTextNode(data), 0)
    if (tag === '#comment') return this.#register(doc.createComment(data), 0)
    return this.#register(doc.createDocumentFragment(), 0)
  }

  templateContent(node: Element) {
    const content = this.#view((this.#element(node.nodeId) as HTMLTemplateElement).content)
    this.templateOwners.set(content, node)
    return content
  }

  protected override release(node: Element) {
    this.#views.delete(this.#node(node.nodeId))
    this.#native.delete(node.nodeId)
    super.release(node)
  }

  childNodes(node: Element) {
    return Array.from(this.#node(node.nodeId).childNodes, child => this.#view(child as Native))
  }

  remove(node: Element) {
    const child = this.#node(node.nodeId)
    child.parentNode?.removeChild(child)
    this.revision++
  }

  setHTML(node: Element, markup: string) {
    const target = this.#element(node.nodeId)
    const template = this.#dom.window.document.createElement('template')
    template.innerHTML = markup
    const dest = target.localName === 'template' ? (target as HTMLTemplateElement).content : target
    let depth = 1
    for (let n = target.parentElement; n; n = n.parentElement) depth++
    for (const child of template.content.children) this.#register(child, depth)
    dest.replaceChildren(template.content)
    this.revision++
  }

  clone(node: Element, deep: boolean) {
    return this.#register(this.#node(node.nodeId).cloneNode(deep) as Native, 0)
  }

  insert(parent: Element, child: Element | string, before?: Element) {
    const target = this.#node(parent.nodeId)
    const part = typeof child === 'string' ? this.#dom.window.document.createTextNode(child) : this.#node(child.nodeId)
    if (typeof child !== 'string') {
      let depth = 1
      for (let n = target.parentElement; n; n = n.parentElement) depth++
      const check = (node: Element, level: number) => {
        if (level > 128) throw new Error('Document too complex')
        for (const item of node.children) if (typeof item !== 'string') check(item, level + 1)
      }
      check(child, depth)
    }
    target.insertBefore(part, before ? this.#node(before.nodeId) : null)
    this.revision++
  }

  setText(id: number, value: string) {
    this.#node(id).textContent = value
    this.revision++
  }

  inlineStyle(id: number, property: string) {
    return (this.#element(id) as HTMLElement).style?.getPropertyValue(property) ?? ''
  }

  change(id: number, name: string, value: string, namespace?: string | null) {
    if (name === 'textContent') return this.setText(id, value)
    if (name === 'innerHTML') return this.setHTML(this.node(id), value)
    const node = this.#element(id)
    if (name.startsWith('attr.')) {
      const attr = name.slice(5)
      if (!attr || /[\0\t\n\f\r />=]/.test(attr)) return
      if (namespace === undefined || !namespace && attr.includes(':')) node.setAttribute(attr, value)
      else node.setAttributeNS(namespace, attr, value)
    } else if (name === 'value') this.node(id).value = value
    else if (name === 'focused' && node instanceof this.#dom.window.HTMLElement) value ? node.focus() : node.blur()
    else if (name === 'checked') this.node(id).checked = !!value
    else if (name === 'selectedIndex' && node.localName === 'select') (node as HTMLSelectElement).selectedIndex = Number(value)
    else if (name === 'selected' && node.localName === 'option') (node as HTMLOptionElement).selected = !!value
    else if (name.startsWith('style.')) (node as HTMLElement).style.setProperty(name.slice(6), value)
    else if (name.startsWith('remove.')) {
      const key = name.slice(7)
      if (namespace === undefined) node.removeAttribute(key)
      else node.removeAttributeNS(namespace, namespace ? key.slice(key.indexOf(':') + 1) : key)
    }
    else if (name === 'hidden') node.toggleAttribute('hidden', !!value)
    else if (/^[a-z][\w-]{0,80}$/i.test(name) && !/^on/i.test(name)) node.setAttribute(name, value)
    else return
    this.changed(this.node(id), name)
  }

  dispose() {
    this.#dom.window.close()
    this.#native.clear()
    this.nodes.clear()
  }
}
