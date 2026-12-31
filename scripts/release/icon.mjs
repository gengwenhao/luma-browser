import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { appIcon } from '../../apps/desktop/src/mark.ts'

function icon(size) {
  return appIcon(size).toBuffer('image/png')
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
