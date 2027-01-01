// Constructed sheets can be shared by several roots. Replacing their contents
// updates all adopters without creating artificial nodes in the document.
((bridge, ids, privateSlot) => {
  const adopted = privateSlot()
  const sheets = privateSlot()
  const owners = privateSlot()
  const handles = new WeakMap()
  const contents = new WeakMap()

  function publish(sheet) {
    const id = bridge.sheet(handles.get(sheet) ?? 0, sheet.disabled ? '' : contents.get(sheet))
    handles.set(sheet, id)
    return id
  }
  function update(sheet, text) {
    if (sheet.ownerNode) sheet.ownerNode.textContent = text
    else {
      contents.set(sheet, text)
      if (handles.has(sheet)) publish(sheet)
    }
  }
  function parse(text) {
    try {
      const list = JSON.parse(bridge.rules(String(text))).map(([cssText, selectorText]) =>
        Object.assign(Object.create(selectorText ? CSSStyleRule.prototype : CSSRule.prototype), { cssText, selectorText }))
      return Object.assign(list, { item(i) { return this[i] ?? null } })
    } catch { throw new DOMException('Invalid CSS rule', 'SyntaxError') }
  }

  class CSSRule {}
  class CSSStyleRule extends CSSRule {}
  class CSSStyleSheet {
    #disabled = false
    constructor(options) {
      contents.set(this, '')
      this.#disabled = !!options?.disabled
    }
    get ownerNode() { return owners.get(this) ?? null }
    get disabled() { return this.ownerNode?.disabled ?? this.#disabled }
    set disabled(disabled) {
      if (this.ownerNode) this.ownerNode.disabled = disabled
      else {
        this.#disabled = !!disabled
        if (handles.has(this)) publish(this)
      }
    }
    get cssRules() { return parse(this.ownerNode?.textContent ?? contents.get(this)) }
    get rules() { return this.cssRules }
    replaceSync(text) {
      if (this.ownerNode) throw new DOMException('Not a constructed sheet', 'NotAllowedError')
      update(this, String(text))
    }
    async replace(text) { this.replaceSync(text); return this }
    insertRule(rule, index = 0) {
      const list = this.cssRules
      if (!Number.isInteger(index) || index < 0 || index > list.length) throw new DOMException('Invalid index', 'IndexSizeError')
      const parsed = parse(rule)
      if (parsed.length !== 1) throw new DOMException('Expected one rule', 'SyntaxError')
      list.splice(index, 0, parsed[0])
      update(this, list.map(rule => rule.cssText).join('\n'))
      return index
    }
    deleteRule(index) {
      const list = this.cssRules
      if (!Number.isInteger(index) || index < 0 || index >= list.length) throw new DOMException('Invalid index', 'IndexSizeError')
      list.splice(index, 1)
      update(this, list.map(rule => rule.cssText).join('\n'))
    }
  }
  Object.defineProperty(HTMLStyleElement.prototype, 'sheet', {
    get() {
      if (!this.isConnected) return null
      if (!sheets.has(this)) {
        const sheet = new CSSStyleSheet()
        sheets.set(this, sheet)
        owners.set(sheet, this)
      }
      return sheets.get(this)
    },
  })
  for (const proto of [Document.prototype, ShadowRoot.prototype]) {
    Object.defineProperty(proto, 'styleSheets', {
      get() { return Array.from(this.querySelectorAll('style'), node => node.sheet).filter(Boolean) },
    })
    Object.defineProperty(proto, 'adoptedStyleSheets', {
      get() { return adopted.get(this)?.slice() ?? [] },
      set(value) {
        const list = Array.from(value)
        if (list.some(sheet => !contents.has(sheet) || sheet.ownerNode)) throw new DOMException('Invalid stylesheet', 'NotAllowedError')
        const keys = list.map(sheet => handles.get(sheet) ?? publish(sheet))
        bridge.write(ids.get(this), 'adoptedStyle', JSON.stringify(keys.join(',')))
        adopted.set(this, list)
      },
    })
  }
  Object.assign(globalThis, { CSSRule, CSSStyleRule, CSSStyleSheet })
})
