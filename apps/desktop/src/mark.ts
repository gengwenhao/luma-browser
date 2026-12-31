import { readFile } from 'node:fs/promises'
import { createCanvas, Image, type SKRSContext2D } from '@napi-rs/canvas'

const logo = new Image(1024, 1024)
logo.src = await readFile(new URL('luma.svg', import.meta.url))
await logo.decode()

export function mark(ctx: SKRSContext2D, size: number) {
  ctx.drawImage(logo, 0, 0, size, size)
}

// The desktop window and both installers use the same artwork.
export function appIcon(size: number) {
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  const tile = ctx.createLinearGradient(0, 0, 0, size)
  tile.addColorStop(0, '#ffffff')
  tile.addColorStop(1, '#e7ebff')
  ctx.fillStyle = tile
  ctx.beginPath()
  ctx.roundRect(0, 0, size, size, size * 0.23)
  ctx.fill()
  const pad = Math.round(size * 0.10)
  ctx.translate(pad, pad)
  mark(ctx, size - 2 * pad)
  return canvas
}
