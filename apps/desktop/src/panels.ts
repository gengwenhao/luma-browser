import type { SKRSContext2D } from '@napi-rs/canvas'
import { contains, drawTextField, font, type Rect } from '@luma/engine'
import type { Browser } from './browser.ts'
import type { Panel } from './commands.ts'
import type { Downloads } from './downloads.ts'
import { Editor } from './editor.ts'
import type { MenuItem } from './menu.ts'
import type { Collection, Profile } from './profile.ts'
import { tabHeight } from './tabs.ts'
import { barHeight } from './toolbar.ts'

const ink = '#1e2946', muted = '#68758f', accent = '#4858db', line = '#e5e9f3', focus = '#edf0ff'
const titles = { bookmarks: '书签', history: '历史记录', downloads: '下载内容', source: '网页源代码', console: '控制台' }
const top = tabHeight + barHeight
type Button = Rect & { run: () => void }
type Menu = { x: number; y: number; items: MenuItem[] }
type Context = {
  profile: Profile
  downloads: Downloads
  copy(value: string): void
  open(name: Collection, value: string): void
  zoom(step: -1 | 0 | 1): void
}

function rounded(ctx: SKRSContext2D, box: Rect, radius: number, color: string) {
  ctx.beginPath()
  ctx.roundRect(box.x, box.y, box.width, box.height, radius)
  ctx.fillStyle = color
  ctx.fill()
}

function label(ctx: SKRSContext2D, text: string, x: number, y: number, width: number, color = ink, size = 14, weight = '400') {
  if (width <= 0) return
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y - size, width, size * 2)
  ctx.clip()
  ctx.font = font(size, weight)
  ctx.fillStyle = color
  ctx.fillText(text, x, y)
  ctx.restore()
}

function field(ctx: SKRSContext2D, input: Editor, x: number, y: number, width: number, hint: string) {
  rounded(ctx, { x, y, width, height: 34 }, 9, '#f2f4fa')
  ctx.font = font(14)
  drawTextField(ctx, input.text, x + 11, y + 17, width - 22, input, hint, ink)
}

function divider(ctx: SKRSContext2D, x: number, y: number, width: number) {
  ctx.fillStyle = line
  ctx.fillRect(x, y, width, 1)
}

function fileSize(bytes: number) {
  if (bytes < 1024) return bytes + ' B'
  return bytes < 1048576 ? (bytes / 1024).toFixed(1) + ' KB' : (bytes / 1048576).toFixed(1) + ' MB'
}

// Chrome controls live outside the document and share drawing and hit geometry.
export class Panels {
  readonly kind: Panel | 'menu'
  readonly tab: Browser
  readonly editor: Editor
  readonly menu?: Menu
  readonly #context: Context
  #buttons: Button[] = []
  #hover?: Button
  #area?: Rect
  #offset = 0
  #limit = 0
  #index = -1
  #confirm = false
  #source?: { width: number; query: string; lines: string[] }
  #rows = 1
  dismiss?: () => void

  constructor(tab: Browser, context: Context, view: Panel | Menu, query = '') {
    this.tab = tab
    this.#context = context
    this.kind = typeof view === 'string' ? view : 'menu'
    this.menu = typeof view === 'string' ? undefined : view
    this.editor = new Editor(query)
    if (this.kind === 'find') tab.search(query)
    if (this.kind === 'console') this.#offset = Infinity
  }

  inside(x: number, y: number) { return this.#area && contains(this.#area, x, y) }
  hit(x: number, y: number) { return this.#buttons.findLast(button => contains(button, x, y)) }
  hover(x: number, y: number) {
    const next = this.hit(x, y)
    const changed = next !== this.#hover
    this.#hover = next
    if (changed) this.#index = -1
    return changed
  }

  scroll(rows: number) {
    const offset = Math.max(0, Math.min(this.#limit, Math.min(this.#limit, this.#offset) + rows))
    this.#offset = this.kind === 'console' && offset === this.#limit ? Infinity : offset
    this.#hover = undefined
  }

  edit(key: string, value = '', shift = false) {
    if (this.menu) return
    if (key === 'insert') this.editor.insert(value)
    else this.editor.key(key, shift)
    if (this.kind === 'find') this.tab.search(this.editor.text)
    if (this.kind !== 'console') this.#offset = 0
    this.#index = -1
    this.#confirm = false
  }

  #entries(name: Collection) {
    const query = this.editor.text.trim().toLowerCase()
    return this.#context.profile.library[name].filter(row => (row.title + ' ' + row.url).toLowerCase().includes(query))
  }

  key(key: string, shift: boolean) {
    const step = key === 'up' ? -1 : key === 'down' ? 1 : 0
    if (key === 'pageUp' || key === 'pageDown') this.scroll(key === 'pageUp' ? -this.#rows : this.#rows)
    if (step) {
      const count = this.menu?.items.length ??
        (this.kind === 'history' || this.kind === 'bookmarks' ? this.#entries(this.kind).length : 0)
      if (!count) return this.scroll(step)
      this.#hover = undefined
      do {
        this.#index = this.#index < 0 && step < 0 ? count - 1 : (this.#index + step + count) % count
      } while (this.menu?.items[this.#index]?.disabled)
      this.#offset = Math.max(this.#index - this.#rows + 1, Math.min(this.#index, this.#offset))
    }
    if (key !== 'return' && key !== 'enter') return
    if (this.menu) return this.menu.items[this.#index]?.run()
    if (this.kind === 'find') return this.tab.search(this.editor.text, shift ? -1 : 1)
    if (this.kind === 'console') {
      const command = this.editor.text
      this.editor.key('selectAll')
      this.editor.insert('')
      this.#offset = Infinity
      void this.tab.page.evaluate(command)
    } else if (this.kind === 'history' || this.kind === 'bookmarks') {
      const entry = this.#entries(this.kind)[Math.max(0, this.#index)]
      if (entry) this.#context.open(this.kind, entry.url)
    } else this.scroll(shift ? -1 : 1)
  }

  #button(ctx: SKRSContext2D, box: Rect, run: () => void, text?: string, selected = false) {
    const button = { ...box, run }
    this.#buttons.push(button)
    const hot = this.#hover?.x === box.x && this.#hover.y === box.y
    if (hot) this.#hover = button
    if (selected || hot) rounded(ctx, box, 7, focus)
    if (!text) return
    ctx.font = font(text === '×' ? 20 : 13, '500')
    ctx.fillStyle = hot ? accent : '#445473'
    ctx.textAlign = 'center'
    ctx.fillText(text, box.x + box.width / 2, box.y + box.height / 2)
    ctx.textAlign = 'left'
  }

  #card(ctx: SKRSContext2D, box: Rect) {
    this.#area = box
    ctx.save()
    ctx.shadowColor = '#16255226'
    ctx.shadowBlur = 22
    ctx.shadowOffsetY = 6
    rounded(ctx, box, 14, 'white')
    ctx.restore()
    ctx.strokeStyle = '#1a2e5b1b'
    ctx.lineWidth = 1
    ctx.stroke()
    ctx.clip()
  }

  #range(length: number, rows: number) {
    this.#rows = Math.max(1, Math.floor(rows))
    this.#limit = Math.max(0, length - this.#rows)
    if (this.kind !== 'console' || this.#offset !== Infinity) this.#offset = Math.min(this.#offset, this.#limit)
    return Math.min(this.#offset, this.#limit)
  }

  paint(ctx: SKRSContext2D) {
    this.#buttons = []
    const width = this.tab.width, height = this.tab.height + tabHeight
    if (width < 160 || height < 100) return
    ctx.save()
    ctx.textBaseline = 'middle'
    ctx.textAlign = 'left'
    if (this.kind === 'menu') this.#paintMenu(ctx, this.menu!, width, height)
    else if (this.kind === 'find') this.#paintFind(ctx, width)
    else {
      const wide = this.kind === 'source' || this.kind === 'console'
      const w = Math.min(wide ? width : 420, width - 20)
      const y = this.kind === 'console' ? Math.max(top + 6, Math.floor(height * 0.53)) : top + 6
      const x = width - w - 10, h = Math.max(1, height - y - 10)
      this.#card(ctx, { x, y, width: w, height: h })
      label(ctx, titles[this.kind], x + 18, y + 25, w - 154, ink, 16, '600')
      this.#button(ctx, { x: x + w - 41, y: y + 8, width: 34, height: 34 }, () => this.dismiss?.(), '×')
      if (this.kind === 'source' || this.kind === 'console') this.#paintCode(ctx, x, y, w, h)
      else this.#paintList(ctx, this.kind, x, y, w, h)
    }
    ctx.restore()
  }

  #paintMenu(ctx: SKRSContext2D, menu: Menu, width: number, height: number) {
    const w = Math.min(286, width - 16)
    const groupCount = menu.items.filter(item => item.group).length
    const row = Math.max(29, Math.min(35, Math.floor((height - 32 - groupCount * 9) / menu.items.length)))
    const first = this.#range(menu.items.length, (height - 32 - groupCount * 9) / row)
    const items = menu.items.slice(first, first + this.#rows)
    const h = 16 + row * items.length + items.filter(item => item.group).length * 9
    const x = Math.min(width - w - 8, menu.x)
    const y = Math.max(6, Math.min(menu.y, height - h - 8))
    this.#card(ctx, { x, y, width: w, height: h })
    let dy = y + 8
    items.forEach((item, i) => {
      if (item.group) {
        divider(ctx, x + 16, dy + 4, w - 32)
        dy += 9
      }
      const box = { x: x + 8, y: dy, width: w - 16, height: row }
      if (!item.disabled) this.#button(ctx, box, item.run, undefined, first + i === this.#index)
      const color = item.disabled ? '#a9b2c4' : ink
      const mid = dy + row / 2
      label(ctx, item.label, x + 20, mid, w - (item.key ? 117 : 38), color)
      if (item.zoom) {
        for (const step of [-1, 0, 1] as const) {
          const left = x + w - 95 + step * 46
          this.#button(ctx, { ...box, x: left, width: 46 }, () => this.#context.zoom(step),
            step < 0 ? '−' : step > 0 ? '+' : this.tab.zoom + '%')
        }
      } else if (item.key) {
        ctx.textAlign = 'right'
        ctx.font = font(12, '500')
        ctx.fillStyle = item.disabled ? color : muted
        ctx.fillText(item.key, x + w - 20, mid)
        ctx.textAlign = 'left'
      }
      dy += row
    })
  }

  #paintFind(ctx: SKRSContext2D, width: number) {
    const w = Math.min(376, width - 20), x = width - w - 10, y = top + 6
    this.#card(ctx, { x, y, width: w, height: 50 })
    field(ctx, this.editor, x + 8, y + 8, w - 175, '在网页中查找')
    const find = this.tab.find
    const count = find?.count ?? 0
    label(ctx, (count ? find!.index + 1 : 0) + ' / ' + count, x + w - 156, y + 25, 62, muted, 12)
    for (const step of [-1, 1]) {
      this.#button(ctx, { x: x + w - (step === -1 ? 104 : 72), y: y + 8, width: 32, height: 34 },
        () => this.tab.search(this.editor.text, step), step === -1 ? '↑' : '↓')
    }
    this.#button(ctx, { x: x + w - 40, y: y + 8, width: 32, height: 34 }, () => this.dismiss?.(), '×')
  }

  #paintList(ctx: SKRSContext2D, name: Collection, x: number, y: number, w: number, h: number) {
    const { profile, downloads, open } = this.#context
    const entries = this.#entries(name)
    const active = name === 'downloads' ? [...downloads.active] : []
    if (entries.length && !this.editor.text && name !== 'bookmarks') {
      this.#button(ctx, { x: x + w - 138, y: y + 8, width: 90, height: 34 }, () => {
        if (this.#confirm) profile.remove(name)
        this.#confirm = !this.#confirm
      }, this.#confirm ? '确认清空' : '清空记录')
    }
    field(ctx, this.editor, x + 14, y + 50, w - 28, '搜索' + titles[name])
    const length = active.length + entries.length
    if (!length) label(ctx, this.editor.text ? '没有匹配的记录' : '暂无' + titles[name], x + 20, y + 126, w - 40, muted)
    const first = this.#range(length, (h - 102) / 58)
    for (let i = first; i < Math.min(length, first + this.#rows); i++) {
      const dy = y + 94 + (i - first) * 58
      const box = { x: x + 8, y: dy, width: w - 16, height: 56 }
      const remove = { x: x + w - 52, y: dy + 10, width: 40, height: 36 }
      const transfer = active[i]
      if (transfer) {
        label(ctx, transfer.name, x + 20, dy + 17, w - 78, ink, 14, '500')
        const total = transfer.total ? ' / ' + fileSize(transfer.total) : ''
        label(ctx, transfer.failed ? '保存失败' : fileSize(transfer.received) + total, x + 20, dy + 38, w - 78, muted, 12)
        this.#button(ctx, remove, () => {
          if (transfer.failed) downloads.active.delete(transfer)
          else transfer.stop.abort()
        }, transfer.failed ? '移除' : '取消')
        continue
      }
      const row = entries[i - active.length]!
      this.#button(ctx, box, () => open(name, row.url), undefined, i === this.#index)
      label(ctx, row.title, x + 20, dy + 17, w - 78, ink, 14, '500')
      const time = new Date(row.time).toLocaleDateString('zh-CN')
      label(ctx, name === 'bookmarks' ? row.url : time + '   ' + row.url, x + 20, dy + 38, w - 78, muted, 12)
      this.#button(ctx, remove, () => profile.remove(name, row.url), '×')
    }
    if (this.#limit) {
      ctx.fillStyle = '#c6cfe4'
      ctx.fillRect(x + w - 5, y + 94 + (h - 136) * first / this.#limit, 3, 30)
    }
  }

  #paintCode(ctx: SKRSContext2D, x: number, y: number, w: number, h: number) {
    const page = this.tab.page
    const source = this.kind === 'source'
    const query = this.editor.text.toLowerCase()
    const limit = Math.max(8, Math.floor((w - 90) / 8))
    const wrap = new RegExp('.{1,' + limit + '}', 'gsu')
    const rows: { text: string; prefix: string; color: string }[] = []
    if (source) {
      if (this.#source?.width !== w || this.#source.query !== query) {
        const lines: string[] = []
        for (const [i, line] of page.source.split(/\r?\n/).entries()) {
          if (query && !line.toLowerCase().includes(query)) continue
          const chunks = line.match(wrap) ?? ['']
          chunks.forEach((chunk, j) => lines.push((j ? '' : String(i + 1)) + '\t' + chunk))
        }
        this.#source = { width: w, query, lines }
      }
      field(ctx, this.editor, x + 14, y + 50, w - 28, '按行查找源代码')
    } else {
      const labels: Record<string, string> = { input: '›', result: '‹', error: '错误', warn: '警告' }
      for (const { level, message } of page.messages) {
        const color = level === 'error' ? '#b43343' : level === 'warn' ? '#956318' : level === 'result' ? accent : ink
        const chunks = message.match(wrap) ?? ['']
        chunks.forEach((text, i) => rows.push({ prefix: i ? '' : labels[level] ?? level, text, color }))
      }
      divider(ctx, x + 14, y + 48, w - 28)
      field(ctx, this.editor, x + 14, y + h - 46, w - 28, '在当前页面执行 JavaScript')
    }
    this.#button(ctx, { x: x + w - 138, y: y + 8, width: 90, height: 34 }, () => {
      if (source) this.#context.copy(page.source)
      else { page.clearConsole(); this.#offset = Infinity }
    }, source ? '复制源码' : '清空控制台')
    const length = source ? this.#source!.lines.length : rows.length
    const first = this.#range(length, (h - (source ? 104 : 112)) / 22)
    const start = y + (source ? 105 : 68)
    if (!length) label(ctx, source ? '没有匹配的行' : '暂无控制台消息', x + 18, start, w - 36, muted)
    for (let i = first; i < Math.min(length, first + this.#rows); i++) {
      const dy = start + (i - first) * 22
      const line = this.#source?.lines[i]
      const prefix = line ? line.slice(0, line.indexOf('\t')) : rows[i]!.prefix
      const text = line ? line.slice(line.indexOf('\t') + 1) : rows[i]!.text
      label(ctx, prefix, x + 16, dy, 50, muted, 12, '500')
      ctx.font = '13px Menlo, Consolas, monospace'
      ctx.fillStyle = rows[i]?.color ?? ink
      ctx.fillText(text, x + 70, dy)
    }
  }
}
