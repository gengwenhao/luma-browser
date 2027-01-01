import type { Box } from './frame.ts'
import { createCanvas } from '@napi-rs/canvas'
import { calculatedLength, flexOrGridItems, physicalProperty, px, type Props } from './style.ts'
import { individualValue, transformList, transformOrigin } from './transform.ts'

// CSSOM resolved values are exposed to scripts, never fed back into the cascade.
// Keep initial values out of each element's sparse style map.
const sides = ['top', 'right', 'bottom', 'left']
const initial: Props = {
  display: 'block', position: 'static', visibility: 'visible', opacity: '1', 'pointer-events': 'auto',
  width: 'auto', height: 'auto', 'min-width': 'auto', 'min-height': 'auto', 'max-width': 'none', 'max-height': 'none',
  'box-sizing': 'border-box', 'overflow-x': 'visible', 'overflow-y': 'visible', 'z-index': 'auto',
  'scroll-snap-type': 'none', 'scroll-snap-align': 'none', 'scroll-snap-stop': 'normal', 'scroll-behavior': 'auto',
  'flex-direction': 'row', 'flex-wrap': 'nowrap', 'flex-grow': '0', 'flex-shrink': '1', 'flex-basis': 'auto',
  'column-gap': 'normal', 'row-gap': 'normal', 'align-content': 'normal', 'align-items': 'normal', 'align-self': 'auto',
  'justify-content': 'normal', order: '0', transform: 'none', float: 'none', clear: 'none',
  'transform-origin': '50% 50%', rotate: 'none', translate: 'none', scale: 'none',
  'text-orientation': 'mixed', 'vertical-align': 'baseline',
  'font-style': 'normal', 'font-weight': '400', 'line-height': 'normal', 'letter-spacing': 'normal',
  'text-transform': 'none', 'text-align': 'start', 'white-space': 'normal', direction: 'ltr', 'background-image': 'none', 'object-fit': 'fill',
  color: 'rgb(0, 0, 0)', 'background-color': 'rgba(0, 0, 0, 0)',
}
for (const side of sides) {
  initial[side] = 'auto'
  initial['scroll-padding-' + side] = 'auto'
  initial['scroll-margin-' + side] = '0px'
  initial['margin-' + side] = initial['padding-' + side] = initial['border-' + side + '-width'] = '0px'
}

type Bounds = Pick<Box, 'width' | 'height' | 'metrics' | 'borders'> & { layout?: Pick<Box, 'width' | 'height'> }

// Skia normalizes named and functional colors to hex or rgba. CSSOM uses
// decimal components for opaque sRGB, even when the declaration used a name.
const colors = createCanvas(1, 1).getContext('2d')
function color(value: string, fallback: string) {
  colors.fillStyle = fallback
  colors.fillStyle = value
  const result = colors.fillStyle
  if (!result.startsWith('#')) return result
  const n = parseInt(result.slice(1), 16)
  return 'rgb(' + [n >> 16, n >> 8 & 255, n & 255].join(', ') + ')'
}

export function resolvedValue(css: Props, key: string, bounds?: () => Bounds | undefined): string | string[] {
  if (key === '*') {
    const properties = new Set(Object.keys(initial)), custom: string[] = []
    for (const name in css) {
      if (name.startsWith('--')) custom.push(name)
      else if (name !== 'fontAlias') properties.add(name)
    }
    return [...Array.from(properties).sort(), ...custom]
  }
  key = physicalProperty(css, key)
  const value = css[key]
  const fallback = Object.hasOwn(initial, key) ? initial[key]! : ''
  if ((key === 'rotate' || key === 'scale') && value && value !== 'none') return individualValue(key, value)
  if (value && (key === 'color' || key === 'background-color')) {
    return color(value.toLowerCase() === 'currentcolor' ? css.color ?? initial.color! : value, fallback)
  }
  if ((key === 'min-width' || key === 'min-height') && (!value || value === 'auto')) {
    return (flexOrGridItems.has(css) || css['aspect-ratio'] && css['aspect-ratio'] !== 'auto') && bounds?.() ? 'auto' : '0px'
  }
  if (key === 'line-height' && value && Number.isFinite(+value)) return +value * px(css['font-size'], 16) + 'px'
  if (key === 'flex') return ['flex-grow', 'flex-shrink', 'flex-basis'].map(k => resolvedValue(css, k)).join(' ')
  if (key === 'flex-basis' && value?.startsWith('calc(')) {
    // The supported calc grammar is linear in the containing size. CSSOM
    // exposes the percentage and pixel terms, not the current used width.
    const offset = calculatedLength(value, 0), full = calculatedLength(value, 100)
    if (offset != null && full != null) {
      const percent = Number((full - offset).toPrecision(6)) + '%'
      if (!offset) return percent
      return 'calc(' + percent + (offset < 0 ? ' - ' : ' + ') + Number(Math.abs(offset).toPrecision(6)) + 'px)'
    }
  }
  if (key === 'gap' || key === 'overflow') {
    const [a, b] = (key === 'gap' ? ['row-gap', 'column-gap'] : ['overflow-x', 'overflow-y']).map(k => css[k] ?? initial[k])
    return a === b ? a! : a + ' ' + b
  }
  if (key === 'margin' || key === 'padding' || key === 'border-width') {
    const parts = sides.map(side => resolvedValue(css, key === 'border-width' ? 'border-' + side + '-width' : key + '-' + side, bounds))
    if (parts[3] === parts[1]) parts.pop()
    if (parts.length === 3 && parts[2] === parts[0]) parts.pop()
    if (parts.length === 2 && parts[1] === parts[0]) parts.pop()
    return parts.join(' ')
  }
  if (bounds && css.display !== 'none' && css.display !== 'contents') {
    if (key === 'transform-origin' || key === 'transform' && value && value !== 'none') {
      const box = bounds()
      const { width = 0, height = 0 } = box?.layout ?? box ?? {}
      if (key === 'transform-origin') {
        const [x, y, z] = transformOrigin(value, width, height)
        return (z ? [x, y, z] : [x, y]).map(n => n + 'px').join(' ')
      }
      const matrix = transformList(value!, width, height)
      if (matrix) {
        const { a, b, c, d, e, f, is2D } = matrix
        const entries = is2D ? [a, b, c, d, e, f] : Array.from(matrix.toFloat64Array())
        const list = entries.map(n => Math.abs(n) < 1e-12 ? 0 : Number(n.toPrecision(6)))
        return (is2D ? 'matrix(' : 'matrix3d(') + list.join(', ') + ')'
      }
    }
    if (sides.includes(key) && css.position && css.position !== 'static') {
      const inset = bounds()?.metrics?.insets?.[sides.indexOf(key)]
      if (inset != null) return inset + 'px'
    }
    if (key === 'width' || key === 'height') {
      const box = bounds()
      if (box?.metrics) {
        const used = css['box-sizing'] === 'content-box' ? box.metrics[key === 'width' ? 'contentWidth' : 'contentHeight'] : (box.layout ?? box)[key]
        return used + 'px'
      }
      if (box && css.display !== 'inline') return (box.layout ?? box)[key] + 'px'
    }
    const edge = /^(margin|padding|border)-(top|right|bottom|left)(-width)?$/.exec(key)
    const border = edge?.[1] === 'border' && edge[3] && (value || css['border-' + edge[2]])
    if (edge && (border || value === 'auto' || value?.includes('%'))) {
      const box = bounds(), m = box?.metrics, side = sides.indexOf(edge[2]!)
      if (edge[1] === 'border' && box) return (box.borders?.[side]?.size ?? 0) + 'px'
      if (edge[1] === 'margin' && m) return (m.margins?.[side] ?? 0) + 'px'
      if (edge[1] === 'padding' && m) {
        const x = m.paddingLeft ?? 0, y = m.paddingTop ?? 0
        return [y, m.clientWidth - m.contentWidth - x, m.clientHeight - m.contentHeight - y, x][side] + 'px'
      }
    }
  }
  if (value === '0' && (fallback === '0px' || sides.includes(key))) return '0px'
  return value ?? fallback
}
