import { optionDisabled, optionText, selectedOptions, selectOptions, type Element } from '../dom/index.ts'
import type { Box, Drawing, Frame } from './frame.ts'
import { font } from './text.ts'

// Options are part of the transient control surface. They must not reflow the
// document, change its scroll extent or let clicks reach covered page elements.
export function optionMenu(frame: Frame, select: Element, width: number, height: number, scroll: number) {
  const field = frame.targets.find(box => box.node === select)
  const options = selectOptions(select)
  if (!field || !options.length) return
  const selected = new Set(selectedOptions(select))
  const row = 30, y = field.y - (field.fixed ? 0 : scroll)
  const below = (height || frame.height) - y - field.height
  const count = Math.min(options.length, 10, Math.max(1, Math.floor(Math.max(y, below) / row)))
  const top = below >= row * count ? y + field.height : Math.max(0, y - row * count)
  const first = Math.max(0, Math.min(options.length - count, options.findIndex(n => selected.has(n)) - Math.floor(count / 2)))
  const w = Math.min(width, Math.max(field.width, 144))
  const x = Math.max(0, Math.min(width - w, field.x))
  const rows: Box[] = [], drawings: Drawing[] = []
  options.slice(first, first + count).forEach((node, index) => {
    const disabled = optionDisabled(node)
    const box: Box = { node, fixed: true, x, y: top + row * index, width: w, height: row, radius: 0,
      background: selected.has(node) ? '#e2ebff' : '#fff' }
    rows.push(box)
    drawings.push(box, { fixed: true, clip: box, text: node.attrs.label || optionText(node), font: font(14),
      spacing: '0px', x: x + 9, y: box.y + row / 2, color: disabled ? '#9299a5' : '#1d273b' })
  })
  return { ...frame, boxes: frame.boxes.concat(rows), drawings: frame.drawings.concat(drawings),
    targets: frame.targets.concat(rows.filter(row => !optionDisabled(row.node))) }
}
