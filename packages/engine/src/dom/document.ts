import safeParse from 'postcss-safe-parser'
import { ElementTree } from './tree.ts'
import { defaultTreeAdapter, html, parse, parseFragment, type DefaultTreeAdapterTypes as HTML } from 'parse5'
import { attributes, checked, controlKind, textOf, selectOptions, type Element } from './element.ts'
import type { CreateDocument, PageDocument } from './index.ts'

export const createDocument: CreateDocument = html => new Document(html)

// Keep one node per element. The JS engine only knows the corresponding number.
class Document extends ElementTree implements PageDocument {
  readonly body: Element
  readonly documentElement: Element
  readonly compatMode: string
  title: string
  #nextId = 1
  #ids?: Map<string, Element>
  #parsed = new WeakMap<HTML.Element, Element>()
  // Rendering keeps strings inline. Materialize stable Text/Comment IDs only when the DOM needs them.
  #parts = new WeakMap<Element, Element[]>()
  #templates = new WeakMap<Element, Element>()
  #dirtyValues = new WeakSet<Element>()
  #parsing = false

  constructor(html: string) {
    super()
    // A form opened inside a table can be popped before the controls it
    // owns are parsed. Preserve parse5's form pointer for those controls.
    const links = new Map<HTML.Element, HTML.Element>()
    const parsed = parse(html, { treeAdapter: {
      ...defaultTreeAdapter,
      onElementCreated(node, { formElement, isInTemplate }) {
        if (formElement && !isInTemplate && /^(button|fieldset|img|input|object|output|select|textarea)$/.test(node.tagName) &&
          !node.attrs.some(a => a.name === 'form')) links.set(node, formElement)
      },
    } })
    this.compatMode = parsed.mode === 'quirks' ? 'BackCompat' : 'CSS1Compat'
    this.documentElement = this.#root(parsed)
    for (const [source, owner] of links) {
      const node = this.#parsed.get(source), form = this.#parsed.get(owner)
      if (node && form && !this.formOwner(node.nodeId)) this.parserOwners.set(node, form)
    }
    const elements = [...this.nodes.values()]
    this.body = elements.find(node => node.tag === 'body')!
    if (!this.body) throw new Error('Only documents with a body are supported')
    if (/shadowrootmode/i.test(html)) this.attachDeclarativeRoots()
    const title = elements.find(node => node.tag === 'title')
    this.title = title ? textOf(title).replace(/\s+/g, ' ').trim().slice(0, 180) : ''
  }

  parseHTML(markup: string) { return this.#root(parse(markup)) }

  #root(document: HTML.Document) {
    const root = document.childNodes.find((n): n is HTML.Element => 'tagName' in n)
    if (!root) throw new Error('Missing document element')
    const node = this.#convert(root, 0)
    for (const child of document.childNodes) {
      if ('tagName' in child) break
      if ('publicId' in child) (node.prolog ??= []).push([child.name, child.publicId, child.systemId])
      else if ('data' in child) (node.prolog ??= []).push(child.data)
    }
    return node
  }

  #register(tag: string): Element {
    this.checkCapacity(!tag.startsWith('#'))
    const node: Element = { nodeId: this.#nextId++, tag, attrs: {}, children: [], styleRevision: 0, subtreeRevision: 0 }
    this.nodes.set(node.nodeId, node)
    return node
  }

  #convert(source: HTML.Element, depth: number): Element {
    if (depth > 128) throw new Error('Document too complex')
    const node = this.#register(source.tagName)
    this.#parsed.set(source, node)
    node.namespace = source.namespaceURI
    node.attrs = Object.fromEntries(source.attrs.filter(attr => !attr.namespace).map(attr => [attr.name, attr.value]))
    if (source.attrs.some(attr => attr.namespace || /^\d+$/.test(attr.name))) {
      node.attributeList = source.attrs.map(attr => ({
        name: attr.prefix ? attr.prefix + ':' + attr.name : attr.name, namespace: attr.namespace ?? null, value: attr.value,
      }))
    }
    this.#populate(node, source.childNodes, depth)
    if ('content' in source) this.#populate(this.templateContent(node), (source as HTML.Template).content.childNodes, depth)
    if (node.tag === 'textarea') node.value = textOf(node)
    else if (controlKind(node) === 'text') node.value = node.attrs.value ?? ''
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

  // Resource discovery can look ahead, but a parser-blocking script cannot
  // see its following siblings or the next ancestor's siblings yet. Split in
  // reverse so each continuation owns just the nodes up to the next script.
  stageScripts(ids: number[]) {
    this.#parsing = ids.length > 0
    const pending = new Map<number, [Element, Element[]][]>()
    for (const id of ids.reverse()) {
      const tails: [Element, Element[]][] = []
      for (let at = this.node(id); at.parent; at = at.parent) {
        const parent = at.parent
        const parts = this.childNodes(parent)
        const tail = parts.splice(parts.indexOf(at) + 1)
        if (!tail.length) continue
        for (const node of tail) node.parent = undefined
        this.#refresh(parent)
        tails.push([parent, tail])
      }
      if (tails.length) pending.set(id, tails)
    }
    return (id: number) => {
      const changes = []
      for (const [parent, tail] of pending.get(id) ?? []) {
        const parts = this.childNodes(parent)
        const previous = parts.at(-1)?.nodeId ?? 0
        for (const node of tail) {
          node.parent = parent
          parts.push(node)
        }
        this.#refresh(parent)
        changes.push([parent.nodeId, previous, ...tail.map(node => node.nodeId)])
      }
      pending.delete(id)
      this.#parsing = pending.size !== 0
      return changes
    }
  }

  override get needsCollection() { return !this.#parsing && super.needsCollection }

  #refresh(parent: Element) {
    this.#ids = undefined
    const empty = !parent.children.length
    parent.children = this.childNodes(parent).filter(n => n.tag !== '#comment')
      .map(n => n.tag === '#text' ? n.value! : n)
    // :empty can change the parent's own cascade. Positional selectors are
    // checked against the old and new sibling lists by the style resolver.
    if (empty !== !parent.children.length || parent.tag === 'select') this.invalidate(parent)
    else this.invalidateLayout(parent)
  }

  templateContent(node: Element) {
    let content = this.#templates.get(node)
    if (!content) {
      content = this.createData('#document-fragment', '')
      this.#templates.set(node, content)
      this.templateOwners.set(content, node)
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

  getElementById(id: string) {
    if (!id) return null
    // Index the connected light tree in document order, including duplicate IDs
    // moved by scripts. Style, geometry and form state changes keep this index.
    if (!this.#ids) {
      this.#ids = new Map()
      for (const node of this.elements()) {
        const key = node.attrs.id
        if (key && !this.#ids.has(key)) this.#ids.set(key, node)
      }
    }
    return this.#ids.get(id) ?? null
  }

  querySelector(query: string, scope?: Element) {
    if (!scope && /^#[a-z_][\w-]*$/i.test(query)) return this.getElementById(query.slice(1))
    return this.matching(query, scope).next().value ?? null
  }

  querySelectorAll(query: string, scope?: Element) {
    return [...this.matching(query, scope)]
  }

  createElement(name: string, namespace?: string, prefix?: string): Element {
    if (!name || name.length > 81 || /^[#\d.-]|[\0\t\n\f\r />]/.test(name)) throw new Error('Invalid element')
    const node = this.#register(namespace === undefined ? name.toLowerCase() : name)
    node.namespace = namespace ?? html.NS.HTML
    if (prefix) node.prefix = prefix
    return node
  }

  createData(tag: '#text' | '#comment' | '#document-fragment', data: string, xmlName?: string) {
    const node = this.#register(tag)
    node.value = data
    if (xmlName) node.xmlName = xmlName
    return node
  }

  clone(node: Element, deep: boolean): Element {
    if (node.tag === '#text' || node.tag === '#comment') return this.createData(node.tag, node.value!, node.xmlName)
    const copy = node.tag === '#document-fragment' ? this.createData(node.tag, '') : this.createElement(node.tag, node.namespace, node.prefix)
    copy.attrs = { ...node.attrs }
    if (node.attributeList) copy.attributeList = node.attributeList.map(attr => ({ ...attr }))
    if (node.value !== undefined) copy.value = node.value
    if (this.#dirtyValues.has(node)) this.#dirtyValues.add(copy)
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

  #resetForms(detached: Element) {
    function contains(node: Element | undefined): boolean {
      for (; node; node = node.parent) if (node === detached) return true
      return false
    }
    for (const [node, form] of this.parserOwners) {
      if (contains(node) || contains(form)) this.parserOwners.delete(node)
    }
  }

  remove(node: Element) {
    const parent = node.parent
    if (!parent) return
    if (this.parserOwners.size) this.#resetForms(node)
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
  change(id: number, name: string, value: string, namespace: string | null = null) {
    const target = this.node(id)
    if (name === 'textContent') return this.setText(id, value)
    if (name === 'innerHTML') return this.setHTML(target, value)
    const key = /^(attr|remove)\.(.+)$/.exec(name)?.[2]
    if (key && (namespace || target.attributeList || /^\d+$/.test(key))) {
      const list = target.attributeList ??= attributes(target)
      const local = (name: string) => namespace ? name.slice(name.indexOf(':') + 1) : name
      const index = list.findIndex(a => a.namespace === namespace && local(a.name) === local(key))
      if (name.startsWith('remove.')) {
        if (index >= 0) list.splice(index, 1)
      } else {
        const attr = { name: key, namespace, value }
        if (index < 0) list.push(attr)
        else list[index] = attr
      }
      if (namespace) return this.invalidate(target)
    }
    if (name.startsWith('attr.')) {
      const attr = name.slice(5)
      if (!attr || /[\0\t\n\f\r />=]/.test(attr)) return
      Object.defineProperty(target.attrs, attr, { value, enumerable: true, writable: true, configurable: true })
      if (attr === 'style') delete target.style
    } else if (name === 'value') {
      target.value = value
      if (target.tag === 'input') this.#dirtyValues.add(target)
    } else if (name === 'focused') target.focused = !!value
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
      if (target.attributeList) {
        const style = target.attributeList.find(a => !a.namespace && a.name === 'style')
        if (style) style.value = target.attrs.style
        else target.attributeList.push({ name: 'style', namespace: null, value: target.attrs.style })
      }
    } else if (name.startsWith('remove.')) {
      delete target.attrs[name.slice(7)]
      if (name === 'remove.style') delete target.style
    } else if (name === 'hidden') {
      if (value) target.attrs.hidden = ''
      else delete target.attrs.hidden
    } else if (/^[a-z][\w:-]{0,80}$/i.test(name) && !/^on/i.test(name)) target.attrs[name] = value
    else return
    if (name === 'id' || name === 'attr.id' || name === 'remove.id') this.#ids = undefined
    if (target.tag === 'input' && /^(attr|remove)\.(type|value)$/.test(name)) {
      if (target.attrs.type?.toLowerCase() === 'file') this.#dirtyValues.delete(target)
      if (!this.#dirtyValues.has(target)) target.value = controlKind(target) === 'text' ? target.attrs.value ?? '' : undefined
    }
    if (name === 'attr.form' || name === 'remove.form') this.parserOwners.delete(target)
    this.changed(target, name)
  }

  setText(id: number, value: string) {
    const target = this.node(id)
    if (target.tag === '#text' || target.tag === '#comment') {
      target.value = value
      if (target.parent) this.#refresh(target.parent)
      return
    }
    // Existing wrappers, observers and a dispatch in progress may still reference a detached subtree.
    this.#ids = undefined
    for (const child of this.#parts.get(target) ?? target.children) if (typeof child !== 'string') {
      if (this.parserOwners.size) this.#resetForms(child)
      child.parent = undefined
    }
    this.#parts.delete(target)
    target.children = value ? [value] : []
    this.invalidate(target)
  }
}

function inlineDeclarations(source?: string) {
  const declarations = new Map<string, { value: string; important: boolean }>()
  if (!source) return declarations
  try {
    const node = safeParse('x{' + source + '}').first
    if (node?.type === 'rule') for (const decl of node.nodes) {
      if (decl.type !== 'decl' || /[*_]$/.test(decl.raws.before ?? '')) continue
      const name = decl.prop.startsWith('--') ? decl.prop : decl.prop.toLowerCase()
      if (decl.important || !declarations.get(name)?.important) declarations.set(name, { value: decl.value, important: !!decl.important })
    }
  } catch { /* Ignore malformed inline CSS. */ }
  return declarations
}
