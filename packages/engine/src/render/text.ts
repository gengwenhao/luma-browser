import { createCanvas, GlobalFonts } from '@napi-rs/canvas'
import { readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import type { Props } from './style.ts'

// Keep linguistic context out of the page's CSS property list.
const languages = new WeakMap<Props, string>()
export function inheritLanguage(style: Props, parent: Props, lang?: string) {
  const language = lang === undefined ? languages.get(parent) : /^(az|el|lt|nl|tr)(?:-|$)/i.exec(lang)?.[1]?.toLowerCase()
  if (language) languages.set(style, language)
}

const words = new Intl.Segmenter('und', { granularity: 'word' })
export function transformCase(value: string, style: Props, previous = '') {
  const kind = style['text-transform']
  if (!kind || kind === 'none' || !value) return value
  const locale = languages.get(style)
  if (kind === 'uppercase') return locale ? value.toLocaleUpperCase(locale) : value.toUpperCase()
  if (kind === 'lowercase') return locale ? value.toLocaleLowerCase(locale) : value.toLowerCase()
  if (kind !== 'capitalize') return value
  // An inline boundary in the middle of a word must not titlecase it twice.
  const prefix = /[\p{L}\p{N}\p{M}]$/u.test(previous) ? 'a' : ''
  let text = ''
  for (const { segment, isWordLike } of words.segment(prefix + value)) {
    text += isWordLike ? segment.replace(locale === 'nl' ? /^ij|^\p{L}/iu : /^\p{L}/u,
      c => locale ? c.toLocaleUpperCase(locale) : c.toUpperCase()) : segment
  }
  return text.slice(prefix.length)
}

const installed = new Map(GlobalFonts.families.map(face => [face.family.toLowerCase(), face.family]))
function chooseFamily() {
  if (installed.has('pingfang sc')) return '"Helvetica Neue", "PingFang SC"'
  if (installed.has('microsoft yahei')) return '"Segoe UI", "Microsoft YaHei"'
  if (installed.has('heiti sc')) return '"Helvetica Neue", "Heiti SC"'

  const dir = fileURLToPath(new URL('./files/', import.meta.resolve('@fontsource-variable/noto-sans-sc/package.json')))
  for (const file of readdirSync(dir).sort()) {
    if (file.endsWith('.woff2')) GlobalFonts.registerFromPath(join(dir, file), 'Luma Sans')
  }
  return '"Luma Sans"'
}

const family = chooseFamily()
const families = new Map<string, string>()
const generic = new Map([['sans-serif', 'arial'], ['serif', 'times new roman'], ['monospace', 'courier new']])

function fallback(names: string) {
  if (!names) return family
  const cached = families.get(names)
  if (cached) return cached
  const matched = new Set<string>()
  for (const item of names.split(',')) {
    const key = item.trim().toLowerCase()
    const face = installed.get(generic.get(key) ?? key.replace(/^['"]|['"]$/g, ''))
    if (face) matched.add('"' + face + '"')
  }
  const value = [...matched, family].join(', ')
  if (families.size >= 256) families.clear()
  families.set(names, value)
  return value
}

export function font(size: number, weight: string = '400', alias?: string, names = '') {
  return weight + ' ' + size + 'px ' + (alias ? '"' + alias.replaceAll(',', '", "') + '", ' : '') + fallback(names)
}

const probe = createCanvas(1, 1).getContext('2d')
probe.lang = 'zh-CN'

// Use the same resolved face for advances and baseline alignment. Ink
// bounds depend on the glyphs, so only the x-height uses actual ink.
const metrics = new Map<string, { ascent: number; descent: number; xHeight: number }>()
export function fontMetrics(typeface: string) {
  let result = metrics.get(typeface)
  if (!result) {
    probe.font = typeface
    const m = probe.measureText('x')
    result = { ascent: m.fontBoundingBoxAscent, descent: m.fontBoundingBoxDescent, xHeight: m.actualBoundingBoxAscent }
    if (metrics.size >= 256) metrics.clear()
    metrics.set(typeface, result)
  }
  return result
}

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
