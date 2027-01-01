import { createCanvas } from '@napi-rs/canvas'
import {
  control, defaultEngine, FileResponse, font, InsecureRedirect, paint, redirectURL, typedURL, webURL,
  type AgentMode, type Engine, type NavigationOptions, type Page,
} from '@luma/engine'
import { Find } from './find.ts'
import { Editor } from './editor.ts'
import { home, loadArticle, startPage } from './library.ts'
import { barHeight, commandAt, inAddress, statusNotice, toolbar, type Action } from './toolbar.ts'
import { tabHeight, type TabStrip } from './tabs.ts'
import { redirectNotice } from './redirect.ts'

const levels = [25, 33, 50, 67, 75, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300, 400, 500]
export type TabState = { history: string[]; index: number; scroll: number; zoom: number }

export function addressInput(input: string, forceSearch = false) {
  const value = input.trim()
  if (!value || !forceSearch && (/^[a-z][a-z0-9+.-]*:|^localhost\b|^\[/i.test(value) ||
    (!/\s/.test(value) && /[.。/@]/.test(value)))) return value
  return 'https://www.baidu.com/s?' + new URLSearchParams({ wd: value })
}

export class Browser {
  page: Page
  width: number
  height: number
  scroll = 0
  zoom = 100
  find?: Find
  onVisit?: (url: string, title: string) => void
  onDownload?: (file: FileResponse) => void
  onNewTab?: (url: string) => void
  #history: string[]
  #index = 0
  editor?: Editor
  onUpdate?: () => void
  status = ''
  #request?: AbortController
  #addressPressed = false
  #pressed?: Action
  #hover?: Action | number
  #closed = false
  #redirect?: URL
  readonly #agentMode: AgentMode
  readonly #engine: Engine
  readonly #session = {}

  private constructor(page: Page, width: number, height: number, agentMode: AgentMode, engine: Engine, initial: string) {
    this.#history = [initial]
    this.#agentMode = agentMode
    this.#engine = engine
    this.page = page
    this.width = width
    this.height = height
    this.#connect()
  }

  static async start(width: number, height: number, agentMode: AgentMode = 'desktop',
    engine: Engine = defaultEngine, initial = home) {
    const page = await loadArticle(initial, width, engine, Math.max(1, height - barHeight))
    return new Browser(page, width, height, agentMode, engine, initial)
  }

  get scale() { return this.zoom / 100 }
  get viewportWidth() { return Math.max(1, Math.round(this.width / this.scale)) }
  get viewportHeight() { return Math.max(1, Math.round((this.height - barHeight) / this.scale)) }
  get password() {
    const id = this.editor?.fieldId
    return !!id && this.page.doc.node(id).attrs.type?.toLowerCase() === 'password'
  }
  get title() { return this.page.doc.title }
  get address() { return this.#history[this.#index]! }
  get loading() { return !!this.#request }

  snapshot(): TabState {
    return { history: this.#history.slice(), index: this.#index, scroll: this.scroll, zoom: this.zoom }
  }

  async restore(state: TabState) {
    const previous = this.page
    this.zoom = state.zoom
    this.resize(this.width, this.height)
    await this.open(state.history[state.index]!)
    // If loading failed, don't associate an unrelated address with the current document.
    if (this.page === previous || this.#closed || this.#redirect) return
    const address = this.address
    this.#history = state.history.slice()
    this.#record(address, state.index)
    this.scrollBy(state.scroll - this.scroll)
  }

  focusAddress(search = false) {
    this.cancel()
    this.editor = new Editor(search ? '? ' : this.address === startPage ? '' : this.address)
    if (search) this.editor.key('end')
  }

  edit(key: string, text = '', shift = false) {
    const editor = this.editor
    if (!editor) return
    if (!this.loading) this.status = ''
    const before = editor.text
    if (key === 'insert') editor.insert(text)
    else editor.key(key, shift)
    if (editor.fieldId && before !== editor.text) {
      const inputType = key === 'backspace' ? 'deleteContentBackward' : key === 'delete' ? 'deleteContentForward'
        : key === 'undo' ? 'historyUndo' : key === 'redo' ? 'historyRedo' : 'insertText'
      this.page.input(editor.fieldId, editor.text, inputType, key === 'insert' ? text : null)
    }
  }

  cancel() {
    this.#request?.abort()
    this.#request = undefined
    this.editor = undefined
    this.status = ''
  }

  async enter() {
    if (!this.editor) return
    if (this.editor.fieldId) {
      const id = this.editor.fieldId
      const page = this.page
      if (!page.key(id, 'keydown', 'Enter') && this.editor?.fieldId === id) await this.#submit(id)
      if (this.page === page) page.key(this.editor?.fieldId ?? 0, 'keyup', 'Enter')
      return
    }
    const url = this.typedAddress()
    if (url) await this.open(url)
  }

  typedAddress() {
    const value = this.editor?.text.trim() ?? ''
    return value.startsWith('?') ? addressInput(value.slice(1), true) : addressInput(value)
  }

  async open(input: string) {
    let address: string
    try {
      address = input.startsWith('luma://') ? input : typedURL(input)
    } catch {
      this.status = '请输入有效的 HTTP 或 HTTPS 网址'
      return
    }
    return this.#navigate(address, address === this.address ? this.#index : undefined)
  }

  async #submit(id: number, fromButton = false) {
    try {
      if (this.address === startPage) {
        const value = this.page.doc.getElementById('query')?.value?.trim()
        if (value) return this.open(addressInput(value))
        return
      }
      if (this.page.submit(id, fromButton)) return
      const form = this.page.doc.submission(id, this.address)
      const url = form?.url ?? this.page.searchURL?.(id)
      if (!url && !this.page.doc.hasForm(id)) return
      if (!url || url.origin !== new URL(this.address).origin) {
        this.status = '仅支持向当前网站提交 GET 或 POST 表单'
        return
      }
      if (form?.body && url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) {
        this.status = '提交表单需要 HTTPS 连接'
        return
      }
      return this.#navigate(webURL(url.href).href, undefined, { body: form?.body })
    } catch {
      this.status = '无效的表单地址'
    }
  }

  get maxScroll() { return Math.max(0, this.page.frame.height - this.viewportHeight) }

  can(action: Action) {
    if (action === 'back') return this.#index > 0
    if (action === 'forward') return this.#index + 1 < this.#history.length
    return true
  }

  async go(action: Action) {
    if (!this.can(action)) return
    if (action === 'home') return this.open(this.#history[0]!)
    const index = this.#index + (action === 'back' ? -1 : action === 'forward' ? 1 : 0)
    if (index !== this.#index) {
      this.cancel()
      if (this.page.traverse(index - this.#index)) return
    }
    return this.#navigate(this.#history[index]!, index)
  }

  #scrollToFragment(address: string) {
    this.scroll = 0
    this.page.setScroll?.(0)
    const hash = new URL(address).hash.slice(1)
    if (!hash) return
    let id: string
    try { id = decodeURIComponent(hash) } catch { return }
    const target = this.page.frame.boxes.find(box => box.node.attrs.id === id)
    if (target) this.scrollBy(target.y)
  }

  async saveLink(address: string) {
    if (!this.onDownload) return
    return this.#navigate(webURL(address).href, undefined, { download: 'save' })
  }

  async #navigate(address: string, index?: number, options: NavigationOptions = {}) {
    if (this.#closed) return
    this.cancel()
    if (index === undefined && !options.body && !options.download && this.page.address &&
        address.split('#')[0] === this.address.split('#')[0] && (address !== this.address || address.includes('#'))) {
      this.page.setFragment(new URL(address).hash)
      this.#scrollToFragment(address)
      return
    }
    const request = this.#request = new AbortController()
    let next: Page
    let redirect: URL | undefined
    try {
      if (options.source) redirectURL(address, options.source)
      if (address.startsWith('luma://')) {
        next = await loadArticle(address, this.viewportWidth, this.#engine, this.viewportHeight)
      } else {
        this.status = '正在打开 ' + new URL(address).host + '…'
        next = await this.#engine.openURL(address, this.viewportWidth, this.viewportHeight, request.signal, this.#agentMode, {
          session: this.#session, source: this.page.address, download: this.onDownload && !options.source ? 'auto' : undefined, ...options,
        })
        address = next.address ?? address
      }
    } catch (error) {
      if (error instanceof FileResponse) {
        if (request.signal.aborted) return error.response.body?.cancel()
        this.#request = undefined
        this.status = ''
        if (this.onDownload) this.onDownload(error)
        else await error.response.body?.cancel()
        return
      }
      if (request.signal.aborted) return
      if (!(error instanceof InsecureRedirect)) {
        this.status = error instanceof Error && error.name === 'TimeoutError' ? '连接超时，请重试'
          : error instanceof Error && error.message === 'HTTP 429' ? '网站暂时限制了请求次数，请稍后重试（HTTP 429）'
          : error instanceof Error && error.message === 'Response too large' ? '页面超过了加载大小限制'
          : '无法打开该页面，请检查网址或网络'
        this.#request = undefined
        return
      }
      redirect = error.target
      if (options.source) address = options.source
      next = await redirectNotice(redirect, this.viewportWidth, this.#engine)
    }
    if (request.signal.aborted) {
      next.close()
      return
    }
    this.#request = undefined
    this.status = ''
    const entries = next.historyEntries
    this.#record(entries.length > 1 ? entries[0]! : address, index)
    for (const url of entries.slice(1)) this.#record(url)
    this.page.close()
    this.find = undefined
    next.resize(this.viewportWidth, this.viewportHeight)
    this.page = next
    this.#redirect = redirect
    if (!redirect && address !== startPage) this.onVisit?.(address, this.title)
    this.#connect()
    // The new document may have scrolled during load or snapped at first layout.
    if (new URL(address).hash) this.#scrollToFragment(address)
    else this.scroll = next.scrollY ?? 0
    this.#hover = undefined
    this.#pressed = undefined
    this.editor = undefined
  }

  #checkFocus() {
    const id = this.editor?.fieldId
    if (!id) return
    const field = this.page.frame.targets.find(box => box.field && box.node.nodeId === id)?.node
    if (!field || 'readonly' in field.attrs) this.editor = undefined
    else if (this.editor?.text !== (field.value ?? '')) this.editor = new Editor(field.value ?? '', id)
  }

  #connect() {
    this.page.onScroll = y => { this.scroll = y }
    this.page.onUpdate = () => {
      this.#checkFocus()
      this.scrollBy(0)
      this.onUpdate?.()
    }
    this.page.onTraverse = delta => {
      const index = this.#index + delta
      const url = this.#history[index]
      if (url) void this.#navigate(url, index).then(() => this.onUpdate?.())
    }
    this.page.onHistory = (url, replace, delta) => {
      const oldHash = new URL(this.address).hash
      this.#record(url, delta ? this.#index + delta : replace ? this.#index : undefined)
      this.onVisit?.(url, this.title)
      if (oldHash !== new URL(url).hash) this.#scrollToFragment(url)
    }
    this.page.onNavigate = ({ address, replace }) => {
      const request = this.#navigate(address, replace ? this.#index : undefined, { source: this.address })
      this.onUpdate?.()
      void request.then(() => this.onUpdate?.())
    }
  }

  #record(address: string, index?: number) {
    if (index === undefined) {
      this.#history.splice(this.#index + 1, Infinity, address)
      this.#index++
    } else {
      this.#index = index
      this.#history[index] = address
    }
  }

  resize(width: number, height: number) {
    this.width = width
    this.height = height
    this.page.resize(this.viewportWidth, this.viewportHeight)
    this.#checkFocus()
    this.scrollBy(0)
  }

  changeZoom(step: -1 | 0 | 1) {
    const next = step ? levels[levels.indexOf(this.zoom) + step] : 100
    if (!next || next === this.zoom) return
    this.zoom = next
    this.resize(this.width, this.height)
  }

  search(query: string, step = 0) {
    this.find ??= new Find()
    const match = this.find.select(this.page.frame, query, step)
    if (match && (match.y < this.scroll + 54 / this.scale || match.y + match.height > this.scroll + this.viewportHeight)) {
      this.scrollBy(match.y - this.scroll - this.viewportHeight / 2)
    }
  }

  scrollBy(dy: number) {
    this.scroll = Math.min(this.maxScroll, Math.max(this.scroll + dy, 0))
    this.page.setScroll?.(this.scroll)
    this.#hover = undefined
  }

  #pageY(y: number) { return (y - barHeight) / this.scale + this.scroll }

  wheel(x: number, y: number, dx: number, dy: number) {
    if (y < barHeight || !this.page.wheel?.(x / this.scale, this.#pageY(y), dx / this.scale, dy / this.scale)) {
      this.scrollBy(dy / this.scale)
    }
  }

  linkAt(x: number, y: number) {
    if (y < barHeight) return
    let node = this.page.hitTest(x / this.scale, this.#pageY(y))
    while (node && node.tag !== 'a') node = node.parent
    const href = node?.attrs.href
    if (!href) return
    if (this.address.startsWith('luma://') && href.startsWith('luma://')) return href
    try { return webURL(href, this.address).href } catch { return }
  }

  point(x: number, y: number) {
    const action = commandAt(this.width, x, y)
    const node = y >= barHeight ? this.page.hitTest(x / this.scale, this.#pageY(y)) : undefined
    const next = y < barHeight ? (action && this.can(action) ? action : undefined)
      : node?.nodeId
    const changed = next !== this.#hover
    this.#hover = next
    const text = inAddress(this.width, x, y) || node && control(node) === 'text'
    return { changed, cursor: text ? 'ibeam' as const : next !== undefined ? 'hand' as const : 'arrow' as const }
  }

  down(x: number, y: number) {
    this.#addressPressed = inAddress(this.width, x, y)
    this.editor = undefined
    if (!this.loading) this.status = ''
    this.#pressed = commandAt(this.width, x, y)
    this.page.pointerDown(x / this.scale, y < barHeight ? -1 : this.#pageY(y))
  }

  async up(x: number, y: number) {
    const action = this.#pressed
    this.#pressed = undefined
    if (this.#addressPressed && inAddress(this.width, x, y)) return this.focusAddress()
    if (action && action === commandAt(this.width, x, y)) {
      if (action === 'reload' && this.loading) return this.cancel()
      return this.go(action)
    }
    const node = this.page.pointerUp(x / this.scale, y < barHeight ? -1 : this.#pageY(y))
    if (this.#redirect && node?.tag === 'button') {
      if (node.attrs.id === 'back') return this.go('back')
      if (node.attrs.id === 'continue') return this.#navigate(this.#redirect.href, this.#index)
    }
    if (node?.tag === 'a' && node.attrs.href) {
      const href = node.attrs.href
      if (this.address.startsWith('luma://')) return this.open(href)
      try {
        const url = webURL(href, this.address).href
        if (this.onDownload && 'download' in node.attrs && new URL(url).origin === new URL(this.address).origin) {
          return this.saveLink(url)
        }
        if (this.onNewTab && node.attrs.target?.toLowerCase() === '_blank') return this.onNewTab(url)
        return this.#navigate(url)
      } catch {
        this.status = '暂不支持这种链接'
      }
    } else if (node && control(node) === 'text' && !('readonly' in node.attrs)) {
      this.editor = new Editor(node.value ?? '', node.nodeId)
      this.#checkFocus()
    } else if (node && control(node) === 'submit') {
      return this.#submit(node.nodeId, true)
    }
    this.scrollBy(0)
  }

  draw(pixelWidth = this.width, pixelHeight = this.height, strip?: TabStrip) {
    const canvas = createCanvas(pixelWidth, pixelHeight)
    const ctx = canvas.getContext('2d')
    const top = strip ? tabHeight : 0
    ctx.scale(pixelWidth / this.width, pixelHeight / (this.height + top))
    ctx.translate(0, top)
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, this.width, this.height)
    ctx.save()
    ctx.translate(0, barHeight)
    ctx.scale(this.scale, this.scale)
    ctx.translate(0, -this.scroll)
    paint(ctx, this.page.frame, typeof this.#hover === 'number' ? this.#hover : undefined, this.editor,
      { top: this.scroll, bottom: this.scroll + this.viewportHeight, width: this.viewportWidth })
    this.find?.paint(ctx, this.page.frame)
    if (!this.page.frame.surface && !this.page.frame.drawings.some(item => 'text' in item || item.image || item.field || item.background)) {
      ctx.fillStyle = '#526570'
      ctx.font = font(16)
      ctx.fillText('当前页面没有可显示的内容', 30, 56)
    }
    ctx.restore()
    toolbar(ctx, this.width, this.address, typeof this.#hover === 'string' ? this.#hover : undefined,
      a => this.can(a), this.editor?.fieldId ? undefined : this.editor, this.loading)
    if (this.status) statusNotice(ctx, this.status, this.loading, this.width, this.height)
    if (this.maxScroll > 0 && this.height > barHeight) {
      const area = this.height - barHeight
      const thumb = area * this.viewportHeight / this.page.frame.height
      ctx.fillStyle = '#172f3640'
      ctx.fillRect(this.width - 6, barHeight + this.scroll / this.maxScroll * (area - thumb), 4, thumb)
    }
    if (strip) {
      ctx.translate(0, -top)
      strip.paint(ctx)
    }
    return canvas
  }

  close() {
    this.#closed = true
    this.cancel()
    this.page.close()
  }
}
