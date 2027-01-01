import type { Element } from '../dom/index.ts'
import type { Box, Rect } from './frame.ts'
import { border } from './taffy.ts'
import { type MeasureText, font, fontMetrics, transformCase } from './text.ts'
import { px, writingAxes, type Props } from './style.ts'

type Override = { direction: 'rtl' | 'ltr'; outer?: Override }
function override(css: Props, outer?: Override): Override | undefined {
  const mode = css['unicode-bidi']
  return mode === 'bidi-override' || mode === 'isolate-override'
    ? { direction: css.direction === 'rtl' ? 'rtl' : 'ltr', outer } : outer
}

export type Inline = {
  override?: Override
  node: Element; css: Props; borders?: Box['borders']; parent?: Inline
  left: number; right: number; top: number; bottom: number; x: number; y: number; opacity: number
  start: number; end: number
}
export type Anchor = { x: number; y: number; base?: Rect }
export type Run = { text: string; css: Props; owner?: Inline; anchor?: Anchor; br?: boolean; atom?: { index: number; width: number; height: number; baseline?: number } }

export function opacityOf(css?: Props) {
  const value = Number(css?.opacity ?? 1)
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 1
}

export function inlineBox(node: Element, css: Props, parent?: Inline): Inline {
  const borders = [border(css, 'top'), border(css, 'right'), border(css, 'bottom'), border(css, 'left')]
  const edge = (i: number, side: string) => (borders[i]?.size ?? 0) + px(css['padding-' + side])
  const relative = css.position === 'relative'
  const dx = relative ? px(css.left, -px(css.right)) : 0
  const dy = relative ? px(css.top, -px(css.bottom)) : 0
  const { vertical, up, left } = writingAxes(css['writing-mode'])
  const start = !vertical ? 'left' : up ? 'bottom' : 'top'
  const end = !vertical ? 'right' : up ? 'top' : 'bottom'
  return {
    node, css, parent, override: override(css, parent?.override), borders: borders.some(Boolean) ? borders : undefined, opacity: (parent?.opacity ?? 1) * opacityOf(css),
    left: edge(!vertical ? 3 : up ? 2 : 0, start), right: edge(!vertical ? 1 : up ? 0 : 2, end),
    top: !vertical ? edge(0, 'top') : left ? edge(1, 'right') : edge(3, 'left'),
    bottom: !vertical ? edge(2, 'bottom') : left ? edge(3, 'left') : edge(1, 'right'),
    start: px(css['margin-' + start]), end: px(css['margin-' + end]),
    x: (parent?.x ?? 0) + (!vertical ? dx : up ? -dy : dy),
    y: (parent?.y ?? 0) + (!vertical ? dy : left ? -dx : dx),
  }
}

export function typography(style: Props) {
  const size = Math.min(160, Math.max(1, px(style['font-size'], 16)))
  const ratio = Number(style['line-height'])
  const height = Math.max(1, ratio > 0 && ratio < 10 ? size * ratio
    : px(style['line-height'], Math.ceil(size * 1.5), size))
  const weight = /^(?:[1-9]\d{0,2}|1000|bold|normal)$/.test(style['font-weight'] ?? '') ? style['font-weight'] : '400'
  const slant = /^(italic|oblique)$/.test(style['font-style'] ?? '') ? style['font-style'] + ' ' : ''
  return {
    font: slant + font(size, weight, style.fontAlias, style['font-family']), height, spacing: px(style['letter-spacing']) + 'px',
    color: style.color ?? '#202b31', hidden: style.visibility === 'hidden',
  }
}

type Fragment = ReturnType<typeof typography> & {
  align?: number | 'top' | 'bottom'
  lineBaseline?: number
  upright?: boolean
  override?: Override['direction']
  owner?: Inline; text: string; x: number; y: number; width: number; atom?: number; anchor?: Anchor; line?: number
}

// One border box per line and per ancestor, independent of how many text
// runs were needed. Absolute children use the inline's padding edges.
export function inlineRects(parts: Fragment[], x: number, y: number) {
  const boxes = new Map<Inline, Rect[]>()
  const end = new Map<Inline, Fragment>()
  const lastLine = new Map<Inline, number>()
  function record(box: Inline, part: Fragment) {
    if (box.parent) record(box.parent, part)
    if (!boxes.has(box)) boxes.set(box, [])
    end.set(box, part)
  }
  // Paint parents first. Their bounds include each child's in-flow margins
  // and padding, independent of a relative shift of that child.
  for (const part of parts) if (part.owner) record(part.owner, part)
  for (const part of parts) {
    if (!part.owner) continue
    let left = x + part.x - part.owner.x, right = left + part.width
    const mid = y + part.y - part.owner.y
    for (let box: Inline | undefined = part.owner; box; box = box.parent) {
      const lines = boxes.get(box)!
      const first = !lines.length, last = end.get(box) === part
      if (first) left -= box.left
      if (last) right += box.right
      if (lastLine.get(box) !== part.line) {
        const phantom = part.height === 0 && part.atom == null
        // Line-height includes leading. Only the font box contributes
        // to the inline's background, client rect and clickable area.
        const own = part.atom == null && part.owner === box
        const face = own ? part : typography(box.css)
        const { ascent, descent } = fontMetrics(face.font)
        const base = !own && part.lineBaseline != null ? y + part.lineBaseline : mid - face.height / 2 + baseline(face)
        lines.push(phantom ? { x: left + box.x, y: mid + box.y, width: 0, height: 0 }
          : { x: left + box.x, y: base + box.y - ascent - box.top,
            width: right - left, height: ascent + descent + box.top + box.bottom })
        lastLine.set(box, part.line!)
      } else {
        const line = lines.at(-1)!
        line.width = Math.max(line.width, right + box.x - line.x)
      }
      if (first) left -= box.start
      if (last) right += box.end
    }
  }
  for (const part of parts) if (part.anchor) {
    const anchor = part.anchor
    anchor.x = x + part.x
    anchor.y = y + part.y - part.height / 2
    let base = part.owner
    while (base && (!base.css.position || base.css.position === 'static')) base = base.parent
    if (!base) continue
    const lines = boxes.get(base)!, first = lines[0]!, last = lines.at(-1)!
    const left = first.x + (base.borders?.[3]?.size ?? 0), top = first.y + (base.borders?.[0]?.size ?? 0)
    anchor.base = { x: left, y: top, width: Math.max(0, last.x + last.width - (base.borders?.[1]?.size ?? 0) - left),
      height: Math.max(0, last.y + last.height - (base.borders?.[2]?.size ?? 0) - top) }
  }
  return boxes
}

// Taffy asks for min-content, max-content and constrained sizes before choosing the final width.
// CSS Writing Modes §2.2. Reorder the fragments of each override on its
// own line. Skia shapes the text inside each fragment. The DOM stays logical.
function orderLine(parts: Fragment[], start: number, base?: Override) {
  const spans = new Map<Override, { first: number; last: number }>()
  for (let i = start; i < parts.length; i++) {
    const part = parts[i]!
    const inner = part.owner?.override
    part.override = (inner ?? base)?.direction
    for (let run = inner; run; run = run.outer) {
      const span = spans.get(run)
      if (span) span.last = i
      else spans.set(run, { first: i, last: i })
    }
  }
  function reverse(first: number, last: number) {
    if (last <= first) return
    const edge = parts[first]!.x + parts[last]!.x + parts[last]!.width
    for (let i = first; i <= last; i++) parts[i]!.x = edge - parts[i]!.x - parts[i]!.width
    while (first < last) {
      const left = parts[first]!
      parts[first++] = parts[last]!
      parts[last--] = left
    }
  }
  // Undo the outer reversal for nested runs of the opposite direction.
  const insideOut = [...spans].sort(([, a], [, b]) => (a.last - a.first) - (b.last - b.first))
  for (const [run, span] of insideOut) {
    if (run.direction !== (run.outer?.direction ?? base?.direction ?? 'ltr')) reverse(span.first, span.last)
  }
  if (base?.direction === 'rtl') reverse(start, parts.length - 1)
}

type Face = ReturnType<typeof typography>
function lineFace(css: Props): Face {
  const face = typography(css)
  if (!css['line-height'] || css['line-height'] === 'normal') {
    const { ascent, descent } = fontMetrics(face.font)
    face.height = ascent + descent
  }
  return face
}

function baseline(face: Face) {
  const { ascent, descent } = fontMetrics(face.font)
  return Math.floor((face.height + ascent - descent) / 2)
}

export function fontBounds(face: Face) {
  const { ascent, descent } = fontMetrics(face.font)
  return { top: baseline(face) - face.height / 2 - ascent, height: ascent + descent }
}

// Distance from the top margin edge to the parent baseline. Top/bottom
// align to the completed line, so they don't move its baseline.
function alignment(run: Run, face: Face, parent: Face): Fragment['align'] {
  const value = run.css['vertical-align']
  const height = run.atom?.height ?? face.height
  const metrics = fontMetrics(parent.font)
  if (value === 'top' || value === 'bottom') return value
  if (value === 'middle') return (height + metrics.xHeight) / 2
  if (value === 'text-top') return metrics.ascent
  if (value === 'text-bottom') return height - metrics.descent
  const offset = value === 'super' ? metrics.xHeight : value === 'sub' ? -metrics.xHeight / 2 : px(value, 0, face.height)
  return offset + (run.atom ? run.atom.baseline ?? height : baseline(face))
}

// Latin words turn as a unit. Keep East Asian graphemes and emoji
// together and upright in mixed orientation.
const graphemes = new Intl.Segmenter('und', { granularity: 'grapheme' })
const uprightCharacter = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Extended_Pictographic}\u3000-\u303f\uff01-\uff60]/u

function verticalTokens(value: string, all: boolean) {
  const tokens: string[] = []
  let latin = ''
  for (const { segment } of graphemes.segment(value)) {
    if (!all && /^[A-Za-z0-9]$/.test(segment)) latin += segment
    else {
      if (latin) tokens.push(latin)
      latin = ''
      tokens.push(segment)
    }
  }
  if (latin) tokens.push(latin)
  return tokens
}

// Shape each token once so every measurement and the final drawing share the same advances.
export function paragraph(runs: Run[], measureText: MeasureText, style: Props, maxLines = Infinity, nowrap = false) {
  const vertical = style['writing-mode']?.startsWith('vertical-')
  const base = override(style)
  const reorder = base || runs.some(run => run.owner?.override)
  const declared = style['text-align']
  const align = writingAxes(style['writing-mode']).vertical && (!declared || declared === 'start' || declared === 'end')
    ? (declared === 'end') !== (style.direction === 'rtl') ? 'right' : 'left' : declared
  const strut = runs.some(r => r.atom || r.css['vertical-align'] || r.css['font-size'] !== style['font-size'] ||
    r.css['line-height'] !== style['line-height'] || r.css['font-family'] !== style['font-family']) ? lineFace(style) : undefined
  let previous = ''
  const tokens = runs.flatMap(run => {
    const face: Face & Pick<Fragment, 'align'> = strut ? lineFace(run.css) : typography(run.css)
    if (strut) face.align = alignment(run, face, strut)
    const mode = run.css['white-space']
    const tab = run.css['tab-size'] ?? '8'
    const preserve = mode === 'pre' || mode === 'pre-wrap' || mode === 'break-spaces'
    const value = transformCase(run.text, run.css, previous)
    if (run.br || run.atom) previous = ''
    else if (value) previous = value
    const content = preserve ? value : value.replace(mode === 'pre-line' ? /[ \t\r\f]+/g : /[ \n\r\t\f]+/g, ' ')
    const noBreak = nowrap || mode === 'nowrap' || mode === 'pre'
    const orientation = run.css['text-orientation']
    const upright = vertical && orientation !== 'sideways' && (orientation === 'upright' || uprightCharacter.test(content))
    const parts = run.atom || run.anchor ? [''] : run.br ? ['\n']
      : upright && content ? verticalTokens(content, orientation === 'upright') : noBreak ? content.match(/[^ \t\n]+|[ \t\n]/gu) ?? ['']
      : preserve || mode === 'pre-line' ? content.match(/[a-zA-Z0-9]+|./gsu) ?? (run.owner ? [''] : [])
      : content.match(/[a-zA-Z0-9]+|./gu) ?? (run.owner ? [''] : [])
    return parts.map(text => {
      const standing = upright && (orientation === 'upright' || uprightCharacter.test(text))
      return {
        text, face, owner: run.owner, atom: run.atom, anchor: run.anchor, noBreak, preserve, standing,
        width: run.atom?.width ?? (standing ? px(run.css['font-size'], 16) + px(face.spacing)
          : text !== '\t' ? measureText(text, face.font, face.spacing)
          : Number.isFinite(+tab) ? measureText(' ', face.font, face.spacing) * +tab : px(tab)),
        empty: !run.atom && run.owner && (content === '' || !preserve && content === ' '),
        left: 0, right: 0,
      }
    })
  })
  // Horizontal padding, borders and margins occur once per inline, even
  // across nested spans, atomic children and soft line breaks.
  const ends = new Map<Inline, typeof tokens[number]>()
  for (const token of tokens) for (let box = token.owner; box; box = box.parent) {
    if (!ends.has(box)) token.left += box.left + box.start
    ends.set(box, token)
  }
  for (const [box, token] of ends) token.right += box.right + box.end

  // Between two line-break thresholds, left-aligned fragments stay identical.
  // Centering, right alignment and ellipsis still depend on the exact width.
  let last: { available: number; min: number; max: number; result: { width: number; height: number; fragments: Fragment[]; baseline?: number } } | undefined
  return (width: number) => {
    const available = width + 0.5
    if (last && (last.available === available || available >= last.min && available < last.max)) return last.result
    let min = 0, max = align === 'center' || align === 'right' ? 0 : Infinity
    const fragments: Fragment[] = []
    let used = 0, widest = 0, y = 0, height = 0, space = 0
    let start = 0, lines = 0
    let lastBaseline: number | undefined
    function ellipsis() {
      max = 0
      // Trim only the final visible line. Its fragments also define the clickable area.
      while (fragments.length > start) {
        const last = fragments.at(-1)!
        const measure = (text: string) => measureText(text, last.font, last.spacing)
        if (last.atom != null || last.x + measure('…') > width && fragments.length > start + 1) {
          fragments.pop()
          continue
        }
        const chars = Array.from(last.text)
        let lo = 0, hi = chars.length
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if (last.x + measure(chars.slice(0, mid).join('') + '…') <= width) lo = mid
          else hi = mid - 1
        }
        last.text = chars.slice(0, lo).join('').trimEnd() + '…'
        last.width = measure(last.text)
        used = last.x + last.width
        break
      }
    }
    function finish() {
      lines++
      if (reorder) orderLine(fragments, start, base)
      let above = 0
      if (strut && height) {
        above = baseline(strut)
        let below = strut.height - above
        for (let i = start; i < fragments.length; i++) {
          const part = fragments[i]!
          if (typeof part.align !== 'number' || part.anchor) continue
          above = Math.max(above, part.align)
          below = Math.max(below, part.height - part.align)
        }
        height = Math.max(height, above + below)
      }
      if (height) lastBaseline = y + (strut ? above : baseline(fragments[start] ?? typography(style)))
      const spare = Number.isFinite(width) ? Math.max(0, width - used) : 0
      const shift = align === 'center' ? spare / 2 : align === 'right' ? spare : 0
      for (let i = start; i < fragments.length; i++) {
        const part = fragments[i]!
        // CSS Inline §2.3. A phantom line only preserves the position of its contents.
        if (!height && part.atom == null) part.height = 0
        part.line = lines
        part.lineBaseline = lastBaseline
        part.x += shift + (part.owner?.x ?? 0)
        const top = part.align === 'bottom' ? height - part.height
          : typeof part.align === 'number' && height && !part.anchor ? above - part.align
          : part.align === 'top' || !part.text && part.atom == null ? 0 : (height - part.height) / 2
        part.y = y + (part.owner?.y ?? 0) + top + part.height / 2
      }
      start = fragments.length
      widest = Math.max(widest, used)
      y += height
      used = height = space = 0
    }
    for (const { text, face, left, right, width: advance, owner, empty, atom, anchor, noBreak, preserve, standing } of tokens) {
      if (text === '\n') {
        height ||= face.height
        if (lines + 1 === maxLines) { ellipsis(); break }
        finish()
        continue
      }
      // An empty inline has a position, even if all its whitespace collapses.
      // Keep the fragment for DOM geometry without making an extra line.
      if (empty) {
        if (left || right) height = Math.max(height, face.height)
        fragments.push({ ...face, owner, anchor, text: '', x: used + left, y, width: 0 })
        used += left + right
      }
      if (text === '\t') {
        if (advance > 0) used += advance - used % advance
        height = Math.max(height, face.height)
        continue
      }
      if (text === ' ' && !preserve) { if (used) space = advance; continue }
      if (!text && !atom) continue
      if (!noBreak && used) {
        const end = used + space + left + advance + right
        if (end <= available) min = Math.max(min, end)
        else if (!/^[，。！？、；：」）]/u.test(text)) {
          max = Math.min(max, end)
          if (lines + 1 === maxLines) { ellipsis(); break }
          finish()
        }
      }
      used += left
      const last = fragments.at(-1)
      if (atom) {
        fragments.push({ ...face, owner, atom: atom.index, text, x: used + space, y, width: advance, height: atom.height })
      } else if (fragments.length > start && last && last.atom == null && !standing && !last.upright && !last.anchor && last.owner === owner && last.font === face.font &&
          last.color === face.color && last.hidden === face.hidden && last.spacing === face.spacing && !left &&
          Math.abs(last.x + last.width - used) < .01) {
        last.text += (space ? ' ' : '') + text
        last.width += space + advance
      } else {
        fragments.push({ ...face, text, owner, upright: standing, x: used + space, y, width: advance })
      }
      used += space + advance + right
      space = 0
      height = Math.max(height, atom?.height ?? face.height)
    }
    finish()
    const result = { width: widest, height: y, fragments, baseline: lastBaseline }
    last = { available, min, max, result }
    return result
  }
}
