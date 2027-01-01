import { DOMMatrix } from '@napi-rs/canvas'
import type { Rect } from './frame.ts'
import { calculatedLength, hasTransform, px, supports, words, type Props } from './style.ts'

// Taffy keeps layout coordinates. Only paint and client geometry are mapped.
// CSS and the canvas both use the column vectors [a,b], [c,d], [e,f].
export type Matrix = [number, number, number, number, number, number]
export type Placement = { matrix: Matrix; local: Rect }

export function multiply([a, b, c, d, e, f]: Matrix, [g, h, i, j, k, l]: Matrix): Matrix {
  return [a * g + c * h, b * g + d * h, a * i + c * j, b * i + d * j, a * k + c * l + e, b * k + d * l + f]
}

function angle(value: string) {
  const match = /^([+-]?(?:\d*\.)?\d+)(deg|grad|rad|turn)$/.exec(value)
  if (!match) return Number(value) === 0 ? 0 : NaN
  const factor = match[2] === 'rad' ? 180 / Math.PI : match[2] === 'turn' ? 360 : match[2] === 'grad' ? 0.9 : 1
  return Number(match[1]) * factor
}

function scale(value: string) {
  const numeric = value.replace(/(\d*\.?\d+)%/g, (_, n) => String(Number(n) / 100))
  return calculatedLength(numeric, undefined, true) ?? Number(numeric)
}

function rotation(args: string[]) {
  const axis = args.slice()
  const degrees = angle(/[a-z]{3,}$/.test(axis[0]!) ? axis.shift()! : axis.pop()!)
  const [x = 0, y = 0, z = 1] = axis.length === 1 ? ['x', 'y', 'z'].map(v => Number(v === axis[0])) : axis.map(Number)
  return [x, y, z, degrees] as const
}

export function individualValue(name: string, value: string) {
  if (name === 'rotate') {
    const [x, y, z, deg] = rotation(words(value))
    if (![x, y, z, deg].every(Number.isFinite)) return value
    if (x && !y && !z) return 'x ' + Math.sign(x) * deg + 'deg'
    if (y && !x && !z) return 'y ' + Math.sign(y) * deg + 'deg'
    if (z && !x && !y) return Math.sign(z) * deg + 'deg'
    return [x, y, z, deg + 'deg'].join(' ')
  }
  if (name === 'scale') {
    const [x, y = x, z = 1] = words(value).map(scale)
    if (![x, y, z].every(Number.isFinite)) return value
    return (z !== 1 ? [x, y, z] : x !== y ? [x, y] : [x]).join(' ')
  }
  return value
}

function apply(matrix: DOMMatrix, name: string, args: string[], width: number, height: number) {
  const [x = '', y, z] = args
  const dx = () => px(x, NaN, width)
  const dy = () => px(y ?? '0', NaN, height)
  if (args.includes('')) return
  switch (name) {
    case 'translatex': return matrix.translateSelf(dx())
    case 'translatey': return matrix.translateSelf(0, px(x, NaN, height))
    case 'translatez': return matrix.translateSelf(0, 0, px(x, NaN))
    case 'translate':
    case 'translate3d': return matrix.translateSelf(dx(), dy(), px(z ?? '0', NaN))
    case 'scalex': return matrix.scaleSelf(scale(x), 1)
    case 'scaley': return matrix.scaleSelf(1, scale(x))
    case 'scalez': return matrix.scaleSelf(1, 1, scale(x))
    case 'scale':
    case 'scale3d': return matrix.scaleSelf(scale(x), scale(y ?? x), scale(z ?? '1'))
    case 'rotatex': return matrix.rotateAxisAngleSelf(1, 0, 0, angle(x))
    case 'rotatey': return matrix.rotateAxisAngleSelf(0, 1, 0, angle(x))
    case 'rotate':
    case 'rotatez':
    case 'rotate3d': return matrix.rotateAxisAngleSelf(...rotation(args))
    case 'skewx': return matrix.skewXSelf(angle(x))
    case 'skewy': return matrix.skewYSelf(angle(x))
    case 'skew': return matrix.multiplySelf(new DOMMatrix([1, Math.tan(angle(y ?? '0') * Math.PI / 180),
      Math.tan(angle(x) * Math.PI / 180), 1, 0, 0]))
    case 'matrix':
    case 'matrix3d':
      if (args.length === (name === 'matrix' ? 6 : 16)) return matrix.multiplySelf(new DOMMatrix(args.map(Number)))
      break
    case 'perspective': {
      if (x === 'none') return matrix
      const perspective = new DOMMatrix()
      perspective.m34 = -1 / Math.max(1, px(x, NaN))
      return matrix.multiplySelf(perspective)
    }
  }
}

export function transformList(value: string, width: number, height: number) {
  const matrix = new DOMMatrix()
  let end = 0
  for (const match of value.matchAll(/([a-z0-9]+)\(((?:[^()]|\([^()]*\))*)\)/gi)) {
    if (value.slice(end, match.index).trim()) return
    const args = match[2]!.split(',').map(x => x.trim())
    if (!apply(matrix, match[1]!.toLowerCase(), args, width, height)) return
    end = match.index + match[0].length
  }
  if (end && !value.slice(end).trim() && matrix.toFloat64Array().every(Number.isFinite)) return matrix
}

// DOMMatrix parses a transform list without a reference box or font context.
export function parseMatrix(input: string) {
  const value = input.replace(/\/\*[\s\S]*?\*\//g, ' ').trim().toLowerCase()
  if (!input || value === 'none') return [1, 0, 0, 1, 0, 0]
  if (/\d(?:rem|em)\b|translate[xy3d]*\([^)]*%/.test(value) || !supports('transform:' + value)) return null
  const matrix = transformList(value, NaN, NaN)
  if (!matrix) return null
  const { a, b, c, d, e, f } = matrix
  return /(?:3d|perspective|rotate[xy]|scalez|translatez)\(/.test(value)
    ? Array.from(matrix.toFloat64Array()) : [a, b, c, d, e, f]
}

export function transformOrigin(value: string | undefined, width: number, height: number) {
  let [x = 'center', y = 'center', z] = words(value || 'center')
  if (x === 'top' || x === 'bottom' || y === 'left' || y === 'right') [x, y] = [y, x]
  const offset = (v: string, size: number) => v === 'left' || v === 'top' ? 0
    : v === 'right' || v === 'bottom' ? size : px(v, size / 2, size)
  return [offset(x, width), offset(y, height), px(z)] as const
}

export function transform(parent: Matrix | undefined, css: Props, left: number, top: number, width: number, height: number) {
  if (!hasTransform(css)) return parent
  const local = new DOMMatrix()
  for (const name of ['translate', 'rotate', 'scale']) {
    const value = css[name]
    if (value && value !== 'none') apply(local, name, words(value), width, height)
  }
  if (css.transform && css.transform !== 'none') {
    const list = transformList(css.transform, width, height)
    if (list) local.multiplySelf(list)
  }
  const [ox, oy, z] = transformOrigin(css['transform-origin'], width, height)
  const x = left + ox, y = top + oy
  // Each compositing layer is flat. Perspective and preserve-3d scenes need a 3D renderer.
  const { a, b, c, d, e, f } = local
  const relative: Matrix = [a, b, c, d, e + x - a * x - c * y - z * local.m31, f + y - b * x - d * y - z * local.m32]
  const matrix = parent ? multiply(parent, relative) : relative
  for (let i = 0; i < matrix.length; i++) {
    const n = matrix[i]!
    if (!Number.isFinite(n) || Math.abs(n) > 1e9) return parent
    if (Math.abs(n - Math.round(n)) < 1e-10) matrix[i] = Math.round(n)
  }
  return matrix
}

export function transformed(rect: Rect, [a, b, c, d, e, f]: Matrix): Rect {
  const { x, y, width, height } = rect
  const ax = a * width, bx = b * width, cy = c * height, dy = d * height
  return {
    x: a * x + c * y + e + Math.min(0, ax) + Math.min(0, cy),
    y: b * x + d * y + f + Math.min(0, bx) + Math.min(0, dy),
    width: Math.abs(ax) + Math.abs(cy), height: Math.abs(bx) + Math.abs(dy),
  }
}

export function place<T extends Rect & { placement?: Placement }>(rect: T, matrix?: Matrix) {
  if (matrix) {
    const { x, y, width, height } = rect
    rect.placement = { local: { x, y, width, height }, matrix }
    Object.assign(rect, transformed(rect, matrix))
  }
  return rect
}
