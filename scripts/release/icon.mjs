import { createRequire } from 'node:module'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const require = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))
const { createCanvas, Path2D } = require('@napi-rs/canvas')

function icon(size) {
  const canvas = createCanvas(size, size)
  const ctx = canvas.getContext('2d')
  ctx.scale(size / 128, size / 128)
  const sky = ctx.createLinearGradient(0, 0, 0, 128)
  sky.addColorStop(0, '#ffffff')
  sky.addColorStop(1, '#def1ef')
  ctx.fillStyle = sky
  ctx.beginPath()
  ctx.roundRect(6, 6, 116, 116, 27)
  ctx.fill()
  ctx.translate(64, 69)
  ctx.scale(4.3, 4.3)
  ctx.fillStyle = '#efa458'
  ctx.beginPath()
  ctx.arc(0, -3, 7, Math.PI, 2 * Math.PI)
  ctx.fill()
  ctx.strokeStyle = '#187771'
  ctx.lineWidth = 2.5
  ctx.lineCap = 'round'
  ctx.stroke(new Path2D('M-9 1Q-5 -1 0 1T9 1 M-7 6Q-4 5 0 6T7 6'))
  return canvas.toBuffer('image/png')
}

export function iconset(dir) {
  mkdirSync(dir)
  for (const n of [16, 32, 128, 256, 512]) {
    writeFileSync(join(dir, 'icon_' + n + 'x' + n + '.png'), icon(n))
    writeFileSync(join(dir, 'icon_' + n + 'x' + n + '@2x.png'), icon(n * 2))
  }
}

export function windowsIcon(file) {
  const sizes = [16, 32, 48, 64, 128, 256]
  const entries = Buffer.alloc(6 + 16 * sizes.length)
  entries.writeUInt16LE(1, 2)
  entries.writeUInt16LE(sizes.length, 4)
  let offset = entries.length
  const images = sizes.map((size, i) => {
    const png = icon(size)
    const pos = 6 + 16 * i
    entries[pos] = entries[pos + 1] = size % 256
    entries.writeUInt16LE(1, pos + 4)
    entries.writeUInt16LE(32, pos + 6)
    entries.writeUInt32LE(png.length, pos + 8)
    entries.writeUInt32LE(offset, pos + 12)
    offset += png.length
    return png
  })
  writeFileSync(file, Buffer.concat([entries, ...images]))
}
