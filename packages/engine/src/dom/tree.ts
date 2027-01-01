import { selector } from './selectors.ts'
import { canAttachShadow, checked, control, textOf, selectedOptions, optionDisabled, optionText, type Element } from './element.ts'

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
  #nextCollection = 8192
  #nodeLimit = 32768
  #elementLimit = 12000
  protected readonly templateOwners = new WeakMap<Element, Element>()

  // Text, comments and fragments have identities as well as elements.
  protected checkCapacity(element: boolean) {
    if (this.nodes.size >= this.#nodeLimit || element && this.#elements >= this.#elementLimit) throw new Error('Document too complex')
    if (element) this.#elements++
  }

  get needsCollection() { return this.nodes.size >= this.#nextCollection }

  // A disconnected root can be retained by a reference to any descendant.
  // Mark whole trees, including inert template contents and closed shadows.
  collect(handles: number[]) {
    const roots = new Map<Element, Element>()
    const root = (node: Element): Element => {
      const known = roots.get(node)
      if (known) return known
      const parent = node.parent ?? node.host ?? this.templateOwners.get(node)
      // A detached template can itself be placed inside its inert content.
      roots.set(node, node)
      const top = parent ? root(parent) : node
      roots.set(node, top)
      return top
    }
    const keep = new Set([this.documentElement])
    for (const id of handles) {
      const node = this.nodes.get(id)
      if (node) keep.add(root(node))
    }
    for (const node of this.nodes.values()) {
      if (node.picture?.pending) keep.add(root(node))
    }
    let detached = 0, detachedElements = 0
    for (const node of this.nodes.values()) {
      const owner = root(node)
      if (!keep.has(owner)) {
        if (!node.tag.startsWith('#')) this.#elements--
        this.parserOwners.delete(node)
        this.release(node)
      } else if (owner !== this.documentElement) {
        detached++
        if (!node.tag.startsWith('#')) detachedElements++
      }
    }
    // During client navigation a page can retain old trees while building
    // the next one. Give those trees a separate, bounded allowance only
    // after tracing them. Initial parsing keeps the smaller limits.
    this.#nodeLimit = 32768 + Math.min(detached, 65536)
    this.#elementLimit = 12000 + Math.min(detachedElements, 24000)
    this.#nextCollection = Math.max(8192, this.nodes.size + 4096)
  }
  protected release(node: Element) {
    if (node.picture) node.picture = undefined
    this.nodes.delete(node.nodeId)
  }
  #styles: string[] = []
  #dependencies?: Set<string>
  #styled = -1
  readonly scripts: string[] = []
  readonly declarativeRoots: [number, number, string][] = []
  abstract templateContent(node: Element): Element
  abstract remove(node: Element): void

  // Only the document parser enables declarative roots. A template inserted
  // by innerHTML stays inert, and a second template cannot replace a root.
  protected attachDeclarativeRoots(root = this.documentElement) {
    for (const child of root.children) {
      if (typeof child === 'string') continue
      const mode = child.attrs.shadowrootmode?.toLowerCase()
      if (child.tag === 'template' && (mode === 'open' || mode === 'closed') && !root.shadowRoot && canAttachShadow(root)) {
        const content = this.templateContent(child)
        this.remove(child)
        content.host = root
        root.shadowRoot = content
        this.declarativeRoots.push([root.nodeId, content.nodeId, mode])
        this.attachDeclarativeRoots(content)
      } else this.attachDeclarativeRoots(child)
    }
  }
  #revision = 0
  get revision() { return this.#revision }
  // Images, adopted stylesheets and other changes without a local owner
  // invalidate the whole tree. Ordinary writes dirty only the ancestor path.
  set revision(value: number) {
    this.#revision = value
    if (this.documentElement.styleRevision != null) this.documentElement.styleRevision = value
  }

  protected invalidate(node: Element) {
    this.invalidateLayout(node)
    if (node.styleRevision != null) node.styleRevision = this.#revision
    if (node.parent) node.parent.childStyleRevision = this.#revision
  }

  invalidateLayout(node: Element) {
    const version = ++this.#revision
    if (node.styleRevision == null) return
    const dirty = (start: Element) => {
      for (let at: Element | undefined = start; at && at.subtreeRevision !== version; at = at.parent ?? at.host) {
        at.subtreeRevision = version
        // A light child also participates in the layout of the slot's
        // ancestors. A slot can itself be passed through a nested host.
        if (at.shadowRoot) for (const child of this.descendants(at.shadowRoot)) {
          if (child.tag === 'slot') dirty(child)
        }
      }
    }
    dirty(node)
  }

  protected *descendants(root: Element): Generator<Element> {
    for (const child of root.children) {
      if (typeof child === 'string') continue
      yield child
      yield* this.descendants(child)
    }
  }

  protected *matching(query: string, scope?: Element) {
    const rules = selectors(query)
    if (!rules.length) return
    const root = scope ?? this.documentElement
    if (!scope && rules.some(rule => rule.matches(root))) yield root
    for (const node of this.descendants(root)) if (rules.some(rule => rule.matches(node))) yield node
  }

  matches(node: Element, query: string) {
    return selectors(query).some(rule => rule.matches(node))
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
    if (sources.length !== this.#styles.length || sources.some((s, i) => s !== this.#styles[i])) {
      this.#styles = sources
      this.#dependencies = undefined
    }
    this.#styled = this.revision
    return this.#styles
  }

  // Only skip invalidation for a current light-DOM cascade. Scan once per
  // stylesheet change, including both selectors and generated attr() content.
  protected changed(node: Element, name: string) {
    const key = name === 'focused' ? ':focus' : /^(?:attr|remove)\.(data-[\w-]+)$/.exec(name)?.[1]
    if (key && this.#styled === this.revision) {
      let root = node
      while (root.parent) root = root.parent
      if (root === this.documentElement && !node.shadowRoot) {
        if (!this.#dependencies) {
          this.#dependencies = new Set()
          for (const css of this.#styles) {
            for (const [token] of css.matchAll(/:focus|data-[\w-]+/gi)) this.#dependencies.add(token.toLowerCase())
          }
        }
        if (!this.#dependencies.has(key.toLowerCase())) return
      }
    }
    // Checkedness and selectedness can affect a peer outside this subtree.
    if (name === 'checked' || name === 'selected' || name === 'selectedIndex') this.revision++
    else this.invalidate(node)
  }

  // A script can move or clone entire subtrees, so resolve ownership from the live document.
  protected readonly parserOwners = new Map<Element, Element>()
  #owner(node?: Element) {
    if (!node || !['input', 'textarea', 'button', 'select', 'fieldset', 'object', 'output', 'img'].includes(node.tag)) return
    let root = node
    let form: Element | undefined
    while (root.parent) {
      root = root.parent
      if (!form && root.tag === 'form') form = root
    }
    if ((root === this.documentElement || root.host) && node.tag !== 'img' && node.attrs.form !== undefined) {
      if (!node.attrs.form) return
      const explicit = root === this.documentElement ? this.getElementById(node.attrs.form)
        : [...this.descendants(root)].find(el => el.attrs.id === node.attrs.form)
      return explicit?.tag === 'form' ? explicit : undefined
    }
    return this.parserOwners.get(node) ?? form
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
      if (!node.attrs.name || 'disabled' in node.attrs || !['input', 'textarea', 'button', 'select'].includes(node.tag)) continue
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

  abstract getElementById(id: string): Element | null

  node(id: number) {
    const item = this.nodes.get(id)
    if (!item) throw new Error('Unknown node')
    return item
  }
}

function selectors(query: string) {
  const single = selector(query)
  if (single) return [single]
  return query.split(',').map(part => selector(part)).filter(rule => rule !== undefined)
}
