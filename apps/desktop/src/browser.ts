import { createCanvas } from '@napi-rs/canvas'
import {
  control, defaultEngine, font, InsecureRedirect, paint, redirectURL, typedURL, webURL,
  type AgentMode, type Engine, type Page,
} from '@luma/engine'
import { Editor } from './editor.ts'
import { home, loadArticle } from './library.ts'
import { barHeight, commandAt, inAddress, toolbar, type Action } from './toolbar.ts'
import { redirectNotice } from './redirect.ts'

export class Browser {
  page: Page
  width: number
  height: number
  scroll = 0
  #history = [home]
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

  private constructor(page: Page, width: number, height: number, agentMode: AgentMode, engine: Engine) {
    this.#agentMode = agentMode
    this.#engine = engine
    this.page = page
    this.width = width
    this.height = height
    this.#connect()
  }

  static async start(width: number, height: number, agentMode: AgentMode = 'desktop', engine: Engine = defaultEngine) {
    return new Browser(await loadArticle(home, width, engine), width, height, agentMode, engine)
  }

  get title() { return this.page.doc.title }
  get address() { return this.#history[this.#index]! }
  get loading() { return !!this.#request }

  focusAddress() {
    this.cancel()
    this.editor = new Editor(this.address)
  }

  edit(key: string, text = '') {
    const editor = this.editor
    if (!editor) return
    const before = editor.text
    if (key === 'insert') editor.insert(text)
    else editor.key(key)
    if (editor.fieldId && before !== editor.text) this.page.input(editor.fieldId, editor.text)
  }

  cancel() {
    this.#request?.abort()
    this.#request = undefined
    this.editor = undefined
    this.status = ''
  }

  async enter() {
    if (!this.editor) return
    if (this.editor.fieldId) return this.#submit(this.editor.fieldId)
    return this.open(this.editor.text)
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
      const url = this.page.doc.formURL(id, this.address) ?? this.page.searchURL?.(id)
      if (!url && fromButton && !this.page.doc.hasForm(id)) return
      if (!url || url.origin !== new URL(this.address).origin) {
        this.status = '仅支持向当前网站提交 GET 表单'
        return
      }
      return this.#navigate(webURL(url.href).href)
    } catch {
      this.status = '无效的表单地址'
    }
  }

  get maxScroll() { return Math.max(0, this.page.frame.height + barHeight - this.height) }

  can(action: Action) {
    if (action === 'back') return this.#index > 0
    if (action === 'forward') return this.#index + 1 < this.#history.length
    return true
  }

  async go(action: Action) {
    if (!this.can(action)) return
    if (action === 'home' && this.address !== home) return this.#navigate(home)
    const index = this.#index + (action === 'back' ? -1 : action === 'forward' ? 1 : 0)
    return this.#navigate(this.#history[index]!, index)
  }

  #scrollToFragment(address: string) {
    this.scroll = 0
    const hash = new URL(address).hash.slice(1)
    if (!hash) return
    let id: string
    try { id = decodeURIComponent(hash) } catch { return }
    const target = this.page.frame.boxes.find(box => box.node.attrs.id === id)
    if (target) this.scrollBy(target.y)
  }

  async #navigate(address: string, index?: number, scriptSource?: string) {
    if (this.#closed) return
    this.cancel()
    if (this.page.address && address.split('#')[0] === this.address.split('#')[0] &&
        (address !== this.address || index === undefined && address.includes('#'))) {
      if (address !== this.address) this.#record(address, index)
      this.page.setFragment(new URL(address).hash)
      this.#scrollToFragment(address)
      return
    }
    const request = this.#request = new AbortController()
    let next: Page
    let redirect: URL | undefined
    try {
      if (scriptSource) redirectURL(address, scriptSource)
      if (address.startsWith('luma://')) {
        next = await loadArticle(address, this.width, this.#engine)
      } else {
        this.status = '正在打开 ' + new URL(address).host + '…'
        next = await this.#engine.openURL(address, this.width, this.height - barHeight, request.signal, this.#agentMode)
        address = next.address ?? address
      }
    } catch (error) {
      if (request.signal.aborted) return
      if (!(error instanceof InsecureRedirect)) {
        this.status = error instanceof Error && error.name === 'TimeoutError' ? '连接超时，请重试'
          : '无法打开该页面，请检查网址或网络'
        this.#request = undefined
        return
      }
      redirect = error.target
      if (scriptSource) address = scriptSource
      next = await redirectNotice(redirect, this.width, this.#engine)
    }
    if (request.signal.aborted) {
      next.close()
      return
    }
    this.#request = undefined
    this.status = ''
    this.#record(address, index)
    this.page.close()
    next.resize(this.width, next.address ? this.height - barHeight : 0)
    this.page = next
    this.#redirect = redirect
    this.#connect()
    this.#scrollToFragment(address)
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
    this.page.onUpdate = () => {
      this.#checkFocus()
      this.scrollBy(0)
      this.onUpdate?.()
    }
    this.page.onHistory = (url, replace) => {
      this.#record(url, replace ? this.#index : undefined)
      if (new URL(url).hash) this.#scrollToFragment(url)
    }
    this.page.onNavigate = ({ address, replace }) => {
      const request = this.#navigate(address, replace ? this.#index : undefined, this.address)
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
    this.page.resize(width, this.page.address ? height - barHeight : 0)
    this.#checkFocus()
    this.scrollBy(0)
  }

  scrollBy(dy: number) {
    this.scroll = Math.min(this.maxScroll, Math.max(this.scroll + dy, 0))
    this.#hover = undefined
  }

  #pageY(y: number) { return y - barHeight + this.scroll }

  point(x: number, y: number) {
    const action = commandAt(x, y)
    const node = y >= barHeight ? this.page.hitTest(x, this.#pageY(y)) : undefined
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
    this.#pressed = commandAt(x, y)
    this.page.pointerDown(x, y < barHeight ? -1 : this.#pageY(y))
  }

  async up(x: number, y: number) {
    const action = this.#pressed
    this.#pressed = undefined
    if (this.#addressPressed && inAddress(this.width, x, y)) return this.focusAddress()
    if (action && action === commandAt(x, y)) return this.go(action)
    const node = this.page.pointerUp(x, y < barHeight ? -1 : this.#pageY(y))
    if (this.#redirect && node?.tag === 'button') {
      if (node.attrs.id === 'back') return this.go('back')
      if (node.attrs.id === 'continue') return this.#navigate(this.#redirect.href, this.#index)
    }
    if (node?.tag === 'a' && node.attrs.href) {
      const href = node.attrs.href
      if (this.address.startsWith('luma://')) return this.open(href)
      try {
        return this.#navigate(webURL(href, this.address).href)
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

  draw(pixelWidth = this.width, pixelHeight = this.height) {
    const canvas = createCanvas(pixelWidth, pixelHeight)
    const ctx = canvas.getContext('2d')
    ctx.scale(pixelWidth / this.width, pixelHeight / this.height)
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, this.width, this.height)
    ctx.save()
    ctx.translate(0, barHeight - this.scroll)
    paint(ctx, this.page.frame, typeof this.#hover === 'number' ? this.#hover : undefined, this.editor,
      { top: this.scroll, bottom: this.scroll + this.height - barHeight })
    if (!this.page.frame.drawings.some(item => 'text' in item || item.image || item.field || item.background)) {
      ctx.fillStyle = '#526570'
      ctx.font = font(16)
      ctx.fillText('当前页面没有可显示的内容', 30, 56)
    }
    ctx.restore()
    toolbar(ctx, this.width, this.address, typeof this.#hover === 'string' ? this.#hover : undefined,
      a => this.can(a), this.editor?.fieldId ? undefined : this.editor, this.loading)
    if (this.status) {
      ctx.font = font(13)
      ctx.fillStyle = '#edf3f5'
      ctx.fillRect(0, this.height - 32, ctx.measureText(this.status).width + 26, 32)
      ctx.fillStyle = '#24434c'
      ctx.textBaseline = 'middle'
      ctx.fillText(this.status, 13, this.height - 16)
    }
    if (this.maxScroll > 0 && this.height > barHeight) {
      const area = this.height - barHeight
      const thumb = area * area / this.page.frame.height
      ctx.fillStyle = '#172f3640'
      ctx.fillRect(this.width - 6, barHeight + this.scroll / this.maxScroll * (area - thumb), 4, thumb)
    }
    return canvas
  }

  close() {
    this.#closed = true
    this.cancel()
    this.page.close()
  }
}
