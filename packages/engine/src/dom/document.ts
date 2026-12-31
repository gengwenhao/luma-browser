import postcss from 'postcss'
import { ElementTree } from './tree.ts'
import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterTypes as HTML } from 'parse5'
import { checked, control, textOf, selectOptions, type Element } from './element.ts'
import { selector } from './selectors.ts'
import type { CreateDocument, PageDocument } from './index.ts'

export const createDocument: CreateDocument = html => new Document(html)

// Keep one node per element. The JS engine only knows the corresponding number.
class Document extends ElementTree implements PageDocument {
  readonly body: Element
  readonly documentElement: Element
  title: string
  #nextId = 1
  // Rendering keeps strings inline. Materialize stable Text/Comment IDs only when the DOM needs them.
  #parts = new WeakMap<Element, Element[]>()
  #templates = new WeakMap<Element, Element>()

  constructor(html: string) {
    super()
    this.documentElement = this.parseHTML(html)
    const elements = [...this.nodes.values()]
    this.body = elements.find(node => node.tag === 'body')!
    if (!this.body) throw new Error('Only documents with a body are supported')
    const title = elements.find(node => node.tag === 'title')
    this.title = title ? textOf(title).replace(/\s+/g, ' ').trim().slice(0, 180) : ''
  }

  parseHTML(markup: string) {
    const root = parse(markup).childNodes.find((n): n is HTML.Element => 'tagName' in n)
    if (!root) throw new Error('Missing document element')
    return this.#convert(root, 0)
  }

  #register(tag: string): Element {
    this.checkCapacity(!tag.startsWith('#'))
    const node: Element = { nodeId: this.#nextId++, tag, attrs: {}, children: [] }
    this.nodes.set(node.nodeId, node)
    return node
  }

  #convert(source: HTML.Element, depth: number): Element {
    if (depth > 128) throw new Error('Document too complex')
    const node = this.#register(source.tagName)
    node.namespace = source.namespaceURI
    node.attrs = Object.fromEntries(source.attrs.map(attr => [attr.name, attr.value]))
    this.#populate(node, source.childNodes, depth)
    if ('content' in source) this.#populate(this.templateContent(node), (source as HTML.Template).content.childNodes, depth)
    if (node.tag === 'textarea') node.value = textOf(node)
    else if (control(node) === 'text') node.value = node.attrs.value ?? ''
    return node
  }

  #populate(parent: Element, children: HTML.ChildNode[], depth: number) {
    for (const source of children) {
      if ('value' in source) parent.children.push(source.value)
      if ('tagName' in source) {
        const node = this.#convert(source, depth + 1)
        node.parent = parent
        parent.children.push(node)
      }
    }
    if (children.some(child => 'data' in child)) {
      const parts = this.childNodes(parent)
      children.forEach((child, index) => {
        if (!('data' in child)) return
        const comment = this.createData('#comment', child.data)
        comment.parent = parent
        parts.splice(index, 0, comment)
      })
    }
  }

  childNodes(parent: Element) {
    let parts = this.#parts.get(parent)
    if (!parts) {
      parts = parent.children.map(child => {
        if (typeof child !== 'string') return child
        const text = this.createData('#text', child)
        text.parent = parent
        return text
      })
      this.#parts.set(parent, parts)
    }
    return parts
  }

  #refresh(parent: Element) {
    parent.children = this.childNodes(parent).filter(n => n.tag !== '#comment')
      .map(n => n.tag === '#text' ? n.value! : n)
    this.revision++
  }

  templateContent(node: Element) {
    let content = this.#templates.get(node)
    if (!content) {
      content = this.createData('#document-fragment', '')
      this.#templates.set(node, content)
    }
    return content
  }

  setHTML(node: Element, markup: string) {
    const context = defaultTreeAdapter.createElement(node.tag, (node.namespace ?? html.NS.HTML) as html.NS, [])
    const fragment = parseFragment(context, markup, {})
    const target = node.tag === 'template' ? this.templateContent(node) : node
    let depth = 0
    for (let current = target.parent; current; current = current.parent) depth++
    this.setText(target.nodeId, '')
    this.#populate(target, fragment.childNodes, depth)
  }

  *#matches(query: string, scope?: Element) {
    const rules = selectors(query)
    if (!rules.length) return
    const root = scope ?? this.documentElement
    if (!scope && rules.some(rule => rule.matches(root))) yield root
    for (const node of this.descendants(root)) if (rules.some(rule => rule.matches(node))) yield node
  }

  matches(node: Element, query: string) {
    return selectors(query).some(rule => rule.matches(node))
  }

  querySelector(query: string, scope?: Element) {
    return this.#matches(query, scope).next().value ?? null
  }

  querySelectorAll(query: string, scope?: Element) {
    return [...this.#matches(query, scope)]
  }

  createElement(name: string, namespace = String(html.NS.HTML)): Element {
    if (!/^[a-z][\w:-]{0,80}$/i.test(name)) throw new Error('Invalid element')
    const node = this.#register(namespace === html.NS.HTML ? name.toLowerCase() : name)
    node.namespace = namespace
    return node
  }

  createData(tag: '#text' | '#comment' | '#document-fragment', data: string) {
    const node = this.#register(tag)
    node.value = data
    return node
  }

  clone(node: Element, deep: boolean): Element {
    if (node.tag === '#text' || node.tag === '#comment') return this.createData(node.tag, node.value!)
    const copy = node.tag === '#document-fragment' ? this.createData(node.tag, '') : this.createElement(node.tag, node.namespace)
    copy.attrs = { ...node.attrs }
    if (node.value !== undefined) copy.value = node.value
    if (node.selected !== undefined) copy.selected = node.selected
    if (node.checked !== undefined) copy.checked = node.checked
    if (node.style) copy.style = { ...node.style }
    if (deep) {
      const template = node.tag === 'template'
      const parent = template ? this.templateContent(copy) : copy
      const children = this.childNodes(template ? this.templateContent(node) : node)
      this.#parts.set(parent, children.map(child => {
        const clone = this.clone(child, true)
        clone.parent = parent
        return clone
      }))
      this.#refresh(parent)
    }
    return copy
  }

  remove(node: Element) {
    const parent = node.parent
    if (!parent) return
    const parts = this.childNodes(parent)
    parts.splice(parts.indexOf(node), 1)
    node.parent = undefined
    this.#refresh(parent)
  }

  insert(parent: Element, child: Element | string, before?: Element) {
    if (before && before.parent !== parent) throw new Error('Unknown insertion point')
    if (typeof child === 'string') child = this.createData('#text', child)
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
    this.remove(child)
    const parts = this.childNodes(parent)
    parts.splice(before ? parts.indexOf(before) : parts.length, 0, child)
    child.parent = parent
    this.#refresh(parent)
  }

  inlineStyle(id: number, property: string) {
    return inlineDeclarations(this.node(id).attrs.style).get(property)?.value ?? ''
  }

  // Radio buttons form a group only within the same tree and form owner.
  #check(node: Element, value: boolean) {
    node.checked = value
    if (!value || node.attrs.type?.toLowerCase() !== 'radio' || !node.attrs.name) return
    let root = node
    while (root.parent) root = root.parent
    const owner = this.formOwner(node.nodeId)
    for (const peer of this.descendants(root)) {
      if (peer !== node && peer.tag === 'input' && peer.attrs.type?.toLowerCase() === 'radio' &&
        peer.attrs.name === node.attrs.name && checked(peer) && this.formOwner(peer.nodeId) === owner) peer.checked = false
    }
  }

  // Keep mutations synchronous so the next line of page JS sees the new value.
  change(id: number, name: string, value: string) {
    const target = this.node(id)
    if (name === 'textContent') return this.setText(id, value)
    if (name === 'innerHTML') return this.setHTML(target, value)
    if (name.startsWith('attr.')) {
      const attr = name.slice(5)
      if (!/^[a-z][\w:-]{0,80}$/i.test(attr) || /^on/i.test(attr)) return
      target.attrs[attr] = value
      if (attr === 'value' && target.value == null) target.value = value
      if (attr === 'style') delete target.style
    } else if (name === 'value') target.value = value
    else if (name === 'checked') this.#check(target, !!value)
    else if (name === 'selectedIndex' && target.tag === 'select') {
      const options = selectOptions(target)
      target.noSelection = !options[Number(value)]
      options.forEach((option, i) => { option.selected = i === Number(value) })
    } else if (name === 'selected' && target.tag === 'option') {
      const select = target.parent?.tag === 'optgroup' ? target.parent.parent : target.parent
      if (value && select?.tag === 'select' && !('multiple' in select.attrs)) {
        select.noSelection = false
        for (const option of selectOptions(select)) option.selected = false
      }
      target.selected = !!value
    } else if (name.startsWith('style.') && /^style\.[\w-]{1,100}$/.test(name)) {
      const key = name.slice(6)
      const rules = inlineDeclarations(target.attrs.style)
      if (value) rules.set(key, { value, important: false })
      else rules.delete(key)
      target.attrs.style = [...rules].map(([name, rule]) =>
        name + ': ' + rule.value + (rule.important ? ' !important' : '') + ';').join(' ')
    } else if (name.startsWith('remove.')) {
      delete target.attrs[name.slice(7)]
      if (name === 'remove.style') delete target.style
    } else if (name === 'hidden') {
      if (value) target.attrs.hidden = ''
      else delete target.attrs.hidden
    } else if (/^[a-z][\w:-]{0,80}$/i.test(name) && !/^on/i.test(name)) target.attrs[name] = value
    else return
    this.revision++
  }

  setText(id: number, value: string) {
    const target = this.node(id)
    if (target.tag === '#text' || target.tag === '#comment') {
      target.value = value
      if (target.parent) this.#refresh(target.parent)
      return
    }
    // Existing wrappers, observers and a dispatch in progress may still reference a detached subtree.
    for (const child of this.#parts.get(target) ?? target.children) if (typeof child !== 'string') child.parent = undefined
    this.#parts.delete(target)
    target.children = value ? [value] : []
    this.revision++
  }
}

function inlineDeclarations(source?: string) {
  const declarations = new Map<string, { value: string; important: boolean }>()
  if (!source) return declarations
  try {
    const node = postcss.parse('x{' + source + '}').first
    if (node?.type === 'rule') for (const decl of node.nodes) {
      if (decl.type === 'decl') declarations.set(decl.prop, { value: decl.value, important: !!decl.important })
    }
  } catch { /* Ignore malformed inline CSS. */ }
  return declarations
}

function selectors(query: string) {
  const single = selector(query)
  if (single) return [single]
  return query.split(',').map(selector).filter(rule => rule !== undefined)
}
