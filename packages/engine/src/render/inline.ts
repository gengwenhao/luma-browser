import type { Element } from '../dom/index.ts'
import { type MeasureText, font } from './text.ts'
import { px, type Props } from './style.ts'

export type Run = { text: string; css: Props; owner?: Element; br?: boolean }

export function typography(style: Props) {
  const size = Math.min(160, Math.max(1, px(style['font-size'], 16)))
  const ratio = Number(style['line-height'])
  const height = Math.max(1, ratio > 0 && ratio < 10 ? size * ratio
    : px(style['line-height'], Math.ceil(size * 1.5), size))
  const weight = /^(?:[1-9]\d{0,2}|1000|bold|normal)$/.test(style['font-weight'] ?? '') ? style['font-weight'] : '400'
  return {
    font: font(size, weight, style.fontAlias), height, spacing: px(style['letter-spacing']) + 'px',
    color: style.color ?? '#202b31',
  }
}

type Fragment = ReturnType<typeof typography> & {
  owner?: Element; text: string; x: number; y: number; width: number
}

// Taffy asks for min-content, max-content and constrained sizes before choosing the final width.
// Shape each token once so every measurement and the final drawing share the same advances.
export function paragraph(runs: Run[], measureText: MeasureText, align?: string, maxLines = Infinity) {
  const tokens = runs.flatMap(run => {
    const face = typography(run.css)
    const content = run.text.replace(/[ \n\r\t\f]+/g, ' ')
    const parts = run.br ? ['\n'] : run.css['white-space'] === 'nowrap' ? [content.trim()]
      : content.match(/[a-zA-Z0-9]+|./gu) ?? []
    return parts.map((text, index) => ({
      text, face, owner: run.owner, width: measureText(text, face.font, face.spacing),
      left: index === 0 && run.owner ? px(run.css['margin-left']) : 0,
      right: index === parts.length - 1 && run.owner ? px(run.css['margin-right']) : 0,
    }))
  })

  return (width: number) => {
    const fragments: Fragment[] = []
    let used = 0, widest = 0, y = 0, height = 0, space = 0
    let start = 0, lines = 0
    function ellipsis() {
      // Trim only the final visible line. Its fragments also define the clickable area.
      while (fragments.length > start) {
        const last = fragments.at(-1)!
        const measure = (text: string) => measureText(text, last.font, last.spacing)
        if (last.x + measure('…') > width && fragments.length > start + 1) {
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
      const spare = Number.isFinite(width) ? Math.max(0, width - used) : 0
      const shift = align === 'center' ? spare / 2 : align === 'right' ? spare : 0
      for (let i = start; i < fragments.length; i++) {
        const part = fragments[i]!
        part.x += shift
        part.y = y + height / 2
      }
      start = fragments.length
      widest = Math.max(widest, used)
      y += height
      used = height = space = 0
    }
    for (const { text, face, left, right, width: advance, owner } of tokens) {
      if (text === '\n') {
        height ||= face.height
        if (lines + 1 === maxLines) { ellipsis(); break }
        finish()
        continue
      }
      if (text === ' ') { if (used) space = advance; continue }
      if (!text) continue
      if (used && used + space + left + advance > width + 0.5 && !/^[，。！？、；：」）]/u.test(text)) {
        if (lines + 1 === maxLines) { ellipsis(); break }
        finish()
      }
      used += left
      const last = fragments.at(-1)
      if (fragments.length > start && last && last.owner === owner && last.font === face.font &&
          last.color === face.color && last.spacing === face.spacing && !left) {
        last.text += (space ? ' ' : '') + text
        last.width += space + advance
      } else {
        fragments.push({ ...face, text, owner, x: used + space, y, width: advance })
      }
      used += space + advance + right
      space = 0
      height = Math.max(height, face.height)
    }
    finish()
    return { width: widest, height: y, fragments }
  }
}
