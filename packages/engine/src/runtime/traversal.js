// Live traversal. FILTER_SKIP keeps children visible, FILTER_REJECT prunes the subtree.
(rangeRects => {
  const NodeFilter = {
    FILTER_ACCEPT: 1, FILTER_REJECT: 2, FILTER_SKIP: 3, SHOW_ALL: 0xffffffff,
    SHOW_ELEMENT: 1, SHOW_ATTRIBUTE: 2, SHOW_TEXT: 4, SHOW_CDATA_SECTION: 8,
    SHOW_PROCESSING_INSTRUCTION: 64, SHOW_COMMENT: 128, SHOW_DOCUMENT: 256,
    SHOW_DOCUMENT_TYPE: 512, SHOW_DOCUMENT_FRAGMENT: 1024,
  }
  const { FILTER_ACCEPT, FILTER_REJECT, FILTER_SKIP } = NodeFilter
  class Traversal {
    #active = false
    constructor(root, whatToShow = NodeFilter.SHOW_ALL, filter = null) {
      if (!(root instanceof Node)) throw new TypeError('Expected a node')
      this.root = root
      this.whatToShow = whatToShow >>> 0
      this.filter = filter
    }
    accept(node) {
      if (this.#active) throw new DOMException('Recursive node filter', 'InvalidStateError')
      if (!(this.whatToShow & (1 << (node.nodeType - 1)))) return FILTER_SKIP
      if (!this.filter) return FILTER_ACCEPT
      this.#active = true
      try { return typeof this.filter === 'function' ? this.filter(node) : this.filter.acceptNode(node) }
      finally { this.#active = false }
    }
  }

  const iterators = new Set()
  const cleanup = new FinalizationRegistry(ref => iterators.delete(ref))
  function following(node, root) {
    for (; node && node !== root; node = node.parentNode) if (node.nextSibling) return node.nextSibling
    return null
  }
  function preceding(node) {
    let prev = node.previousSibling
    if (!prev) return node.parentNode
    while (prev.lastChild) prev = prev.lastChild
    return prev
  }

  // The cursor sits between nodes. Unlike TreeWalker, rejecting a node still visits its children.
  class NodeIterator extends Traversal {
    constructor(...args) {
      super(...args)
      this.referenceNode = this.root
      this.pointerBeforeReferenceNode = true
      const ref = new WeakRef(this)
      iterators.add(ref)
      cleanup.register(this, ref)
    }
    #move(forward) {
      let node = this.referenceNode
      let before = this.pointerBeforeReferenceNode
      while (node) {
        if (before === forward) before = !before
        else if (forward) node = node.firstChild ?? following(node, this.root)
        else node = node === this.root ? null : preceding(node)
        if (node && this.accept(node) === FILTER_ACCEPT) {
          this.referenceNode = node
          this.pointerBeforeReferenceNode = before
          return node
        }
      }
      return null
    }
    nextNode() { return this.#move(true) }
    previousNode() { return this.#move(false) }
    detach() {}
  }

  class TreeWalker extends Traversal {
    constructor(...args) { super(...args); this.currentNode = this.root }
    #child(node, reverse) {
      const child = reverse ? 'lastChild' : 'firstChild'
      const next = reverse ? 'previousSibling' : 'nextSibling'
      for (let n = node[child]; n; n = n[next]) {
        const result = this.accept(n)
        if (result === FILTER_ACCEPT) return n
        if (result !== FILTER_REJECT) {
          const found = this.#child(n, reverse)
          if (found) return found
        }
      }
      return null
    }
    #move(node) {
      if (node) this.currentNode = node
      return node
    }
    firstChild() { return this.#move(this.#child(this.currentNode, false)) }
    lastChild() { return this.#move(this.#child(this.currentNode, true)) }
    parentNode() {
      for (let n = this.currentNode; n && n !== this.root;) {
        n = n.parentNode
        if (n && this.accept(n) === FILTER_ACCEPT) return this.#move(n)
      }
      return null
    }
    #sibling(node, reverse, climb) {
      const next = reverse ? 'previousSibling' : 'nextSibling'
      for (let p = node; p && p !== this.root; p = p.parentNode) {
        if (!climb && p !== node && this.accept(p) === FILTER_ACCEPT) break
        for (let n = p[next]; n; n = n[next]) {
          const result = this.accept(n)
          if (result === FILTER_ACCEPT) return n
          if (result === FILTER_SKIP) {
            const found = this.#child(n, reverse)
            if (found) return found
          }
        }
      }
      return null
    }
    nextSibling() { return this.#move(this.#sibling(this.currentNode, false, false)) }
    previousSibling() { return this.#move(this.#sibling(this.currentNode, true, false)) }
    nextNode() { return this.firstChild() ?? this.#move(this.#sibling(this.currentNode, false, true)) }
    previousNode() {
      if (!this.previousSibling()) return this.parentNode()
      while (this.lastChild()) { /* descend to the last visible descendant */ }
      return this.currentNode
    }
  }

  class Range {
    constructor() { this.setStart(document, 0); this.collapse(true) }
    get collapsed() { return this.startContainer === this.endContainer && this.startOffset === this.endOffset }
    get commonAncestorContainer() {
      let node = this.startContainer
      while (node && !node.contains(this.endContainer)) node = node.parentNode
      return node
    }
    setStart(node, offset) { this.startContainer = node; this.startOffset = offset }
    setEnd(node, offset) { this.endContainer = node; this.endOffset = offset }
    collapse(toStart = false) {
      if (toStart) this.setEnd(this.startContainer, this.startOffset)
      else this.setStart(this.endContainer, this.endOffset)
    }
    selectNodeContents(node) {
      this.setStart(node, 0)
      this.setEnd(node, node instanceof CharacterData ? node.length : node.childNodes.length)
    }
    selectNode(node) {
      const index = Array.prototype.indexOf.call(node.parentNode.childNodes, node)
      this.setStart(node.parentNode, index)
      this.setEnd(node.parentNode, index + 1)
    }
    cloneRange() { return Object.assign(new Range(), this) }
    createContextualFragment(html) {
      const template = document.createElement('template')
      template.innerHTML = html
      return template.content
    }
    #offsets(root) {
      const offset = (node, index) => {
        let n = node instanceof Text ? index : Array.from(node.childNodes).slice(0, index).reduce((sum, child) => sum + length(child), 0)
        while (node !== root) {
          for (let prev = node.previousSibling; prev; prev = prev.previousSibling) n += length(prev)
          node = node.parentNode
        }
        return n
      }
      const length = node => node instanceof Comment ? 0 : (node.textContent ?? '').length
      return [offset(this.startContainer, this.startOffset), offset(this.endContainer, this.endOffset)]
    }
    toString() {
      const root = this.commonAncestorContainer
      return !root || this.collapsed ? '' : (root.textContent ?? '').slice(...this.#offsets(root))
    }
    getClientRects() {
      let root = this.commonAncestorContainer
      if (root instanceof Text) root = root.parentElement
      if (!(root instanceof Element) || !root.isConnected) return rangeRects()
      return rangeRects(root, ...this.#offsets(root))
    }
    getBoundingClientRect() {
      const rects = Array.from(this.getClientRects())
      if (!rects.length) return new DOMRect()
      const x = Math.min(...rects.map(r => r.left)), y = Math.min(...rects.map(r => r.top))
      return new DOMRect(x, y, Math.max(...rects.map(r => r.right)) - x, Math.max(...rects.map(r => r.bottom)) - y)
    }
  }
  class Selection {
    #range
    get rangeCount() { return this.#range ? 1 : 0 }
    get anchorNode() { return this.#range?.startContainer ?? null }
    get anchorOffset() { return this.#range?.startOffset ?? 0 }
    get focusNode() { return this.#range?.endContainer ?? null }
    get focusOffset() { return this.#range?.endOffset ?? 0 }
    get isCollapsed() { return this.#range?.collapsed ?? true }
    get type() { return this.#range ? this.isCollapsed ? 'Caret' : 'Range' : 'None' }
    addRange(range) { if (range instanceof Range) this.#range ??= range }
    removeAllRanges() { this.#range = null }
    getRangeAt(index) {
      if (index !== 0 || !this.#range) throw new RangeError('Invalid range index')
      return this.#range
    }
    collapse(node, offset = 0) {
      if (node === null) return this.removeAllRanges()
      this.#range = new Range()
      this.#range.setStart(node, offset)
      this.#range.collapse(true)
    }
    selectAllChildren(node) { this.#range = new Range(); this.#range.selectNodeContents(node) }
    toString() { return this.#range?.toString() ?? '' }
  }
  const selection = new Selection()
  Object.assign(globalThis, { NodeFilter, NodeIterator, TreeWalker, Range, Selection, getSelection: () => selection })
  Object.assign(Document.prototype, {
    createNodeIterator: (...args) => new NodeIterator(...args),
    createTreeWalker: (...args) => new TreeWalker(...args),
    createRange: () => new Range(),
    getSelection: () => selection,
  })

  // Adjust live cursors while the old siblings are still available.
  return (node, childrenOnly = false) => {
    for (const ref of iterators) {
      const it = ref.deref()
      if (!it || !node.contains(it.referenceNode) || !it.root.contains(node)) continue
      if (childrenOnly ? it.referenceNode === node : it.root === node) continue
      const next = !childrenOnly && it.pointerBeforeReferenceNode && following(node, it.root)
      it.referenceNode = next || (childrenOnly ? node : preceding(node))
      it.pointerBeforeReferenceNode = !!next
    }
  }
})
