// HTML interfaces shared by the parser, createElement and cloning.
// Tags with identical Web IDL interfaces must share a prototype.
((HTMLElement, reflect, cached) => {
  class HTMLUnknownElement extends HTMLElement {}
  class HTMLAreaElement extends HTMLElement {
    toString() { return this.href }
  }
  class HTMLDataListElement extends HTMLElement {
    get options() { return cached(this, 'options', this.getElementsByTagName('option')) }
  }
  class HTMLMapElement extends HTMLElement {
    get areas() { return cached(this, 'areas', this.getElementsByTagName('area')) }
  }
  class HTMLLegendElement extends HTMLElement {
    get form() { return this.parentElement?.localName === 'fieldset' ? this.parentElement.form : null }
  }
  class HTMLTableCellElement extends HTMLElement {
    get cellIndex() {
      const row = this.parentElement
      return row?.localName === 'tr' ? Array.prototype.indexOf.call(row.cells, this) : -1
    }
  }
  class HTMLMetaElement extends HTMLElement {
    get httpEquiv() { return this.getAttribute('http-equiv') ?? '' }
    set httpEquiv(value) { this.setAttribute('http-equiv', value) }
  }
  class HTMLDialogElement extends HTMLElement {
    show() { this.open = true }
    close(value) {
      if (!this.open) return
      this.open = false
      if (value !== undefined) this.returnValue = String(value)
      setTimeout(() => this.dispatchEvent(new Event('close')), 0)
    }
  }
  HTMLDialogElement.prototype.returnValue = ''
  // The number parsing rules accept a numeric prefix, unlike Number().
  function number(node, key, fallback) {
    const n = parseFloat(node.getAttribute(key))
    return Number.isFinite(n) ? n : fallback
  }
  const clamp = (n, min, max) => Math.min(max, Math.max(min, n))
  class HTMLProgressElement extends HTMLElement {
    get max() { const n = number(this, 'max', 1); return n > 0 ? n : 1 }
    get value() { return clamp(number(this, 'value', 0), 0, this.max) }
    get position() { return this.hasAttribute('value') ? this.value / this.max : -1 }
  }
  class HTMLMeterElement extends HTMLElement {
    get min() { return number(this, 'min', 0) }
    get max() { return Math.max(this.min, number(this, 'max', 1)) }
    get low() { return clamp(number(this, 'low', this.min), this.min, this.max) }
    get high() { return clamp(number(this, 'high', this.max), this.low, this.max) }
    get value() { return clamp(number(this, 'value', 0), this.min, this.max) }
    get optimum() { return clamp(number(this, 'optimum', (this.min + this.max) / 2), this.min, this.max) }
  }
  for (const type of [HTMLMeterElement, HTMLProgressElement]) {
    const proto = type.prototype
    for (const name of type === HTMLMeterElement ? ['min', 'max', 'low', 'high', 'value', 'optimum'] : ['max', 'value']) {
      Object.defineProperty(proto, name, {
        enumerable: true,
        set(value) {
          const n = Number(value)
          if (!Number.isFinite(n)) throw new TypeError('Expected a finite number')
          if (type === HTMLProgressElement && name === 'max' && n <= 0) return
          this.setAttribute(name, n)
        },
      })
    }
  }

  const tags = { area: HTMLAreaElement, datalist: HTMLDataListElement, legend: HTMLLegendElement,
    map: HTMLMapElement, dialog: HTMLDialogElement, meta: HTMLMetaElement, meter: HTMLMeterElement,
    progress: HTMLProgressElement, th: HTMLTableCellElement, td: HTMLTableCellElement }
  reflect(HTMLAreaElement.prototype, ['alt', 'coords', 'shape', 'target', 'download', 'rel', 'referrerPolicy'])
  reflect(HTMLMetaElement.prototype, ['content', 'media', 'scheme'])
  reflect(HTMLDialogElement.prototype, ['open'], true)
  reflect(HTMLTableCellElement.prototype, ['abbr', 'headers', 'scope', 'align', 'vAlign', 'width', 'height', 'bgColor'])
  function register(names, name, strings = [], flags = []) {
    const type = { [name]: class extends HTMLElement {} }[name]
    reflect(type.prototype, strings)
    reflect(type.prototype, flags, true)
    for (const tag of names.split(' ')) tags[tag] = type
  }
  register('base', 'HTMLBaseElement', ['target'])
  register('br', 'HTMLBRElement', ['clear'])
  register('caption', 'HTMLTableCaptionElement', ['align'])
  register('col colgroup', 'HTMLTableColElement', ['align', 'vAlign', 'width'])
  register('data', 'HTMLDataElement', ['value'])
  register('del ins', 'HTMLModElement', ['dateTime'])
  register('details', 'HTMLDetailsElement', [], ['open'])
  register('dir', 'HTMLDirectoryElement', [], ['compact'])
  register('dl', 'HTMLDListElement', [], ['compact'])
  register('embed', 'HTMLEmbedElement', ['type', 'width', 'height'])
  register('font', 'HTMLFontElement', ['color', 'face', 'size'])
  register('frame', 'HTMLFrameElement', ['frameBorder', 'scrolling'], ['noResize'])
  register('frameset', 'HTMLFrameSetElement', ['cols', 'rows'])
  register('h1 h2 h3 h4 h5 h6', 'HTMLHeadingElement', ['align'])
  register('hr', 'HTMLHRElement', ['align', 'color', 'size', 'width'], ['noShade'])
  register('li', 'HTMLLIElement', ['type'])
  register('menu', 'HTMLMenuElement', [], ['compact'])
  register('ol', 'HTMLOListElement', ['type'], ['reversed', 'compact'])
  register('optgroup', 'HTMLOptGroupElement', ['label'], ['disabled'])
  register('p', 'HTMLParagraphElement', ['align'])
  register('param', 'HTMLParamElement', ['value', 'type', 'valueType'])
  register('pre listing xmp', 'HTMLPreElement')
  register('q blockquote', 'HTMLQuoteElement')
  register('time', 'HTMLTimeElement', ['dateTime'])
  register('track', 'HTMLTrackElement', ['kind', 'label', 'srclang'], ['default'])
  register('ul', 'HTMLUListElement', ['type'], ['compact'])

  function integer(type, name, fallback, min = -2147483648, max = 2147483647) {
    Object.defineProperty(type.prototype, name, {
      configurable: true, enumerable: true,
      get() {
        const n = parseInt(this.getAttribute(name), 10)
        return !Number.isFinite(n) || n < min || n > 2147483647 ? fallback : Math.min(n, max)
      },
      set(value) {
        const n = min < 0 ? value | 0 : value >>> 0
        this.setAttribute(name, n < min || n > 2147483647 ? fallback : n)
      },
    })
  }
  integer(tags.li, 'value', 0)
  integer(tags.ol, 'start', 1)
  integer(tags.pre, 'width', 0)
  integer(tags.td, 'colSpan', 1, 1, 1000)
  integer(tags.td, 'rowSpan', 1, 0, 65534)
  integer(tags.col, 'span', 1, 1, 1000)

  const generic = 'abbr acronym address article aside b basefont bdi bdo big center cite code dd dfn dt em figcaption figure footer header hgroup i kbd main mark nav nobr noembed noframes noscript plaintext rb rp rt rtc ruby s samp search section small strike strong sub summary sup tt u var wbr'
  for (const tag of generic.split(' ')) tags[tag] = HTMLElement
  return { tags, HTMLUnknownElement }
})
