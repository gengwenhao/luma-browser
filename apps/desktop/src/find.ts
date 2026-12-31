import { createCanvas, type SKRSContext2D } from '@napi-rs/canvas'
import { contains, type Frame, type Rect } from '@luma/engine'

// Search painted text only. Do not index hidden inputs, scripts or form values.
export class Find {
  #frame?: Frame
  #query = ''
  #matches: Rect[] = []
  index = 0
  get count() { return this.#matches.length }

  select(frame: Frame, query: string, step = 0) {
    if (query !== this.#query) this.index = 0
    if (frame !== this.#frame || query !== this.#query) {
      this.#frame = frame
      this.#query = query
      this.#matches = query ? matches(frame, query) : []
    }
    this.index = this.count ? (this.index + step + this.count) % this.count : 0
    return this.#matches[this.index]
  }

  paint(ctx: SKRSContext2D, frame: Frame) {
    this.select(frame, this.#query)
    for (const [i, match] of this.#matches.entries()) {
      ctx.fillStyle = i === this.index ? '#ff8c0099' : '#ffd33472'
      ctx.fillRect(match.x, match.y, match.width, match.height)
    }
  }
}

function matches(frame: Frame, query: string) {
  const ctx = createCanvas(1, 1).getContext('2d')
  const result: Rect[] = []
  const pattern = new RegExp(query.replace(/[.*+?^$(){|}[\]\\]/g, '\\$&'), 'giu')
  for (const item of frame.drawings) {
    if (!('text' in item) || item.opacity === 0) continue
    for (const match of item.text.matchAll(pattern)) {
      ctx.font = item.font
      ctx.letterSpacing = item.spacing
      const x = item.x + ctx.measureText(item.text.slice(0, match.index)).width
      if (item.clip && !contains(item.clip, x, item.y)) continue
      const height = Number(/([\d.]+)px/.exec(item.font)?.[1] ?? 16) + 2
      result.push({ x, y: item.y - height / 2, width: ctx.measureText(match[0]).width, height })
      if (result.length === 5000) return result
    }
  }
  return result
}
