import postcss from 'postcss'
import { expandFont, type Props } from './style.ts'

export type FontSpec = { family: string; src: string; weight: string; style: string; unicodeRange: string }
export type FontInfo = Omit<FontSpec, 'src'> & { id: number; status: 'unloaded' | 'loading' | 'loaded' | 'error' }
type Face = FontInfo & {
  url?: string
  from: number
  to: number
  ranges: [number, number][]
  alias?: string
}

function ranges(input: string) {
  const result: [number, number][] = []
  for (const piece of input.split(',')) {
    const range = /^u\+([a-f\d]{1,6})(?:-([a-f\d]{1,6}))?$/i.exec(piece.trim())
    const wildcard = /^u\+([a-f\d]*\?+)$/i.exec(piece.trim())?.[1]
    if (!range && (!wildcard || wildcard.length > 6)) return
    const begin = parseInt(range?.[1] ?? wildcard!.replaceAll('?', '0'), 16)
    const end = parseInt(range?.[2] ?? range?.[1] ?? wildcard!.replaceAll('?', 'f'), 16)
    if (end < begin || end > 0x10ffff) return
    result.push([begin, end])
  }
  return result
}
const weight = (value: string) => value === 'bold' ? 700 : value === 'normal' ? 400 : Number(value)
const familyName = (name: string) => name.trim().replace(/^['"]|['"]$/g, '').toLowerCase()

// CSS Fonts §5.2. Between 400 and 500 search up to 500 first, then
// lighter faces, then heavier ones. Ranges are zero-distance matches.
function distance(face: Face, wanted: number) {
  if (wanted >= face.from && wanted <= face.to) return 0
  if (wanted < 400) return wanted > face.to ? wanted - face.to : 1000 + face.from - wanted
  if (wanted > 500) return wanted < face.from ? face.from - wanted : 1000 + wanted - face.to
  if (wanted <= face.from && face.from <= 500) return face.from - wanted
  return wanted > face.to ? 1000 + wanted - face.to : 2000 + face.from - wanted
}

export function fontCollection() {
  const faces = new Map<number, Face>()
  const active = new Map<string, Face[]>()
  const connected = new Map<string, Face>()
  const added = new Set<Face>()
  const selections = new Map<string, Face[]>()

  function register(spec: FontSpec, base: string, css = false) {
    const key = css ? JSON.stringify([spec, base]) : ''
    const known = connected.get(key)
    if (known) return known
    if (faces.size >= 1024) return
    const { family, src, weight: range, style, unicodeRange } = spec
    const [from, to = from] = range.toLowerCase().split(/\s+/).map(weight)
    const coverage = ranges(unicodeRange)
    if (!family || !src || !coverage || !from || !to || from < 1 || to > 1000 || from > to) return
    const face: Face = { family, style, weight: range, unicodeRange, from, to, ranges: coverage,
      status: 'unloaded', id: faces.size + 1 }
    // The loader validates the response type and the font header. Never
    // resolve local() against an arbitrary path supplied by a page.
    for (const entry of postcss.list.comma(src)) {
      const url = /url\(\s*['"]?([^'")\s]+)['"]?\s*\)/i.exec(entry)?.[1]
      if (!url || /format\(/i.test(entry) && !/format\(\s*['"]?(?:woff2|truetype|opentype)['"]?\s*\)/i.test(entry)) continue
      try { face.url = new URL(url, base).href; break } catch { /* Try the next source. */ }
    }
    faces.set(face.id, face)
    if (css) connected.set(key, face)
    return face
  }

  function include(face: Face) {
    const key = familyName(face.family)
    const list = active.get(key) ?? []
    if (!list.includes(face)) list.push(face)
    active.set(key, list)
    selections.clear()
  }
  function attach(id: number, enabled: boolean) {
    const face = faces.get(id)
    if (!face || added.has(face) === enabled) return false
    if (enabled) { added.add(face); include(face) }
    else {
      added.delete(face)
      const key = familyName(face.family)
      active.set(key, active.get(key)!.filter(f => f !== face))
      selections.clear()
    }
    return true
  }
  function select(name: string, style: string, wanted: number) {
    const list = active.get(name)
    if (!list?.length) return []
    if (list.length === 1) return list
    const key = JSON.stringify([name, style, wanted])
    const cached = selections.get(key)
    if (cached) return cached
    let best = Infinity
    const result: Face[] = []
    for (const face of list) {
      const italic = /^(oblique|italic)/.test(face.style)
      const penalty = style === face.style ? 0 : italic === /^(oblique|italic)/.test(style) ? 3000 : 6000
      const rank = penalty + distance(face, wanted)
      if (rank < best) { result.length = 0; best = rank }
      if (rank === best) result.push(face)
    }
    // Within a composite face, later declarations take priority for each glyph.
    result.reverse()
    if (selections.size >= 1024) selections.clear()
    selections.set(key, result)
    return result
  }

  function match(css: Props, text: string) {
    const result = new Set<Face>()
    if (!active.size || !text || !css['font-family']) return result
    const families = postcss.list.comma(css['font-family']).map(familyName)
    for (const name of families) {
      const list = select(name, css['font-style'] ?? 'normal', weight(css['font-weight'] ?? 'normal') || 400)
      if (!list.length) continue
      if (list.length === 1 && list[0]!.unicodeRange === 'U+0-10FFFF') { result.add(list[0]!); continue }
      for (const char of new Set(text)) {
        const code = char.codePointAt(0)!
        const face = list.find(f => f.ranges.some(([low, high]) => code >= low && code <= high))
        if (face) result.add(face)
      }
    }
    return result
  }
  function list(font?: string, text = ' '): FontInfo[] | null {
    const css = font === undefined ? undefined : expandFont(font)
    if (font !== undefined && !css) return null
    const selected = css ? match(css, text) : [...active.values()].flat()
    return Array.from(selected, ({ id, family, weight, style, unicodeRange, status }) =>
      ({ id, family, weight, style, unicodeRange, status }))
  }
  return { faces, register, include, attach, match, list,
    reset() { active.clear(); selections.clear() },
    restore() { for (const face of added) include(face) },
  }
}
