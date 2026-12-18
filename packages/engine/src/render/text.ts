import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

function chooseFamily() {
  const installed = new Set(GlobalFonts.families.map(face => face.family))
  if (installed.has('PingFang SC')) return '"Helvetica Neue", "PingFang SC"'
  if (installed.has('Microsoft YaHei')) return '"Segoe UI", "Microsoft YaHei"'
  if (installed.has('Heiti SC')) return '"Helvetica Neue", "Heiti SC"'

  const dir = fileURLToPath(new URL('./files/', import.meta.resolve('@fontsource-variable/noto-sans-sc/package.json')))
  for (const file of readdirSync(dir).sort()) {
    if (file.endsWith('.woff2')) GlobalFonts.registerFromPath(join(dir, file), 'Luma Sans')
  }
  return '"Luma Sans"'
}

const family = chooseFamily()

export function font(size: number, weight: string = '400', alias?: string) {
  return weight + ' ' + size + 'px ' + (alias ? '"' + alias + '", ' : '') + family
}

const probe = createCanvas(1, 1).getContext('2d')
probe.lang = 'zh-CN'

export function createMeasurer() {
  const widths = new Map<string, number>()
  return (value: string, typeface: string, spacing: string) => {
    const key = typeface + '|' + spacing + '|' + value
    const cached = widths.get(key)
    if (cached !== undefined) return cached
    probe.font = typeface
    probe.letterSpacing = spacing
    const width = probe.measureText(value).width
    if (widths.size >= 4096) widths.clear()
    if (value.length <= 80) widths.set(key, width)
    return width
  }
}

export type MeasureText = ReturnType<typeof createMeasurer>
