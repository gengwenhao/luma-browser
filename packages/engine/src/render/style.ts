import postcss, { type ChildNode } from 'postcss'
import safeParse from 'postcss-safe-parser'
import { inheritLanguage } from './text.ts'
import { createDeclaration, selector, type Element } from '../dom/index.ts'

export type Props = Record<string, string>
// A shadow tree inherits the host's custom properties across its style scope.
const variables = new WeakMap<Props, Props>()
const maxRules = 32768
type Pseudo = 'before' | 'after'
type Rule = { order: number; matches: (node: Element) => boolean; priority: number; values: Props; queries: string[]; pseudo?: Pseudo }
const importantLevel = 10_000_000
const byPriority = (a: Rule, b: Rule) => a.priority - b.priority || a.order - b.order
const generated = new WeakMap<Props, Partial<Record<Pseudo, Props>>>()
const throughContents = new WeakMap<Props, Props>()
// A slot can inherit from a box styled by another stylesheet. A missing
// containing height there still means auto, never the window height.
type Size = { width?: number; height?: number; relative?: boolean }
const definite = new WeakMap<Props, Size>()
export const definiteSize = (css: Props, axis: 'width' | 'height') => definite.get(css)?.[axis]
export const flexOrGridItems = new WeakSet<Props>()

export function pseudoStyle(props: Props, name: Pseudo) {
  return generated.get(props)?.[name]
}

export function hasTransform(style: Props) {
  return !!(style.transform && style.transform !== 'none' || style.translate && style.translate !== 'none' ||
    style.scale && style.scale !== 'none' || style.rotate && style.rotate !== 'none')
}

// These properties establish a containing block even on a static box.
export function containingBlock(style: Props) {
  return !!(hasTransform(style) || style.filter && style.filter !== 'none' ||
    style['backdrop-filter'] && style['backdrop-filter'] !== 'none' ||
    style.perspective && style.perspective !== 'none' || style['transform-style'] === 'preserve-3d' ||
    /\b(layout|paint|strict|content)\b/.test(style.contain ?? ''))
}

const fontFields = ['font-size', 'line-height', 'font-weight', 'font-family', 'font-style']
const inherited = [...fontFields, 'color', 'letter-spacing', 'text-align', 'white-space', 'visibility', 'pointer-events', 'fill',
  'direction', 'writing-mode', 'text-orientation', 'color-scheme', 'text-transform', 'tab-size', 'list-style-type', 'list-style-position']
const svgPaint = ['color', 'fill', 'fill-rule', 'stroke', 'stroke-width', 'stroke-linejoin', 'stroke-linecap', 'visibility']
const shorthands = new Map<string, string[]>([
  ['font', fontFields], ['flex', ['flex-grow', 'flex-shrink', 'flex-basis']],
  ['flex-flow', ['flex-direction', 'flex-wrap']], ['gap', ['row-gap', 'column-gap']],
  ['overflow', ['overflow-x', 'overflow-y']], ['overscroll-behavior', ['overscroll-behavior-x', 'overscroll-behavior-y']],
  ['place-items', ['align-items', 'justify-items']], ['place-self', ['align-self', 'justify-self']],
  ['place-content', ['align-content', 'justify-content']],
])
for (const key of ['margin', 'padding', 'scroll-margin', 'scroll-padding', 'inset', 'border-width', 'border-color', 'border-style']) {
  const fields = ['top', 'right', 'bottom', 'left'].map(side => key === 'inset' ? side
    : key.startsWith('border-') ? 'border-' + side + key.slice(6) : key + '-' + side)
  shorthands.set(key, fields)
  if (!key.startsWith('border-')) {
    shorthands.set(key + '-block', [key + '-block-start', key + '-block-end'])
    shorthands.set(key + '-inline', [key + '-inline-start', key + '-inline-end'])
  }
}

const logical = /^(?:(min-|max-)?(inline|block)-size|((?:scroll-)?(?:padding|margin)|inset|border)-(inline|block)-(start|end)(-(?:color|width|style))?)$/
// Physical directions of block-end and inline-end for layout, scroll and snap.
export function writingAxes(mode?: string, direction?: string) {
  const vertical = !!mode && (mode.startsWith('vertical-') || mode.startsWith('sideways-'))
  const left = vertical ? mode.endsWith('-rl') : direction === 'rtl'
  const up = vertical && (direction === 'rtl') !== (mode === 'sideways-lr')
  return { vertical, left, up }
}

export function physicalProperty(css: Props, key: string) {
  const parts = logical.exec(key)
  if (!parts) return key
  const { vertical, left, up } = writingAxes(css['writing-mode'], css.direction)
  if (parts[2]) return (parts[1] ?? '') + ((parts[2] === 'inline') !== vertical ? 'width' : 'height')
  const x = (parts[4] === 'inline') !== vertical
  const start = (parts[5] === 'start') !== (x ? left : up)
  const side = x ? start ? 'left' : 'right' : start ? 'top' : 'bottom'
  return parts[3] === 'inset' ? side : parts[3] + '-' + side + (parts[6] ?? '')
}

// CSS Logical §2. Logical and physical declarations compete in one cascade.
// Their mapping is only known after writing-mode and direction have resolved.
function mapLogical(props: Props, layers: Props[]) {
  const winners = new Map<string, string>()
  for (const layer of layers) for (const key of Object.keys(layer)) {
    const side = physicalProperty(props, key)
    if (side !== key) winners.set(side, key)
    else winners.delete(key)
  }
  for (const [side, key] of winners) {
    if (props[key] == null) delete props[side]
    else props[side] = props[key]!
  }
}

function expand(key: string, value: string, fields: string[]): Props | undefined {
  if (!value) return
  if (/^(inherit|unset|initial|revert)$/.test(value)) return Object.fromEntries(fields.map(name => [name, value]))
  if (key === 'font') return expandFont(value)
  const parts = words(value)
  if (fields.length === 4) {
    const [a, b = a, c = a, d = b] = parts
    if (a && b && c && d && parts.length <= 4) return { [fields[0]!]: a, [fields[1]!]: b, [fields[2]!]: c, [fields[3]!]: d }
    return
  }
  if (key === 'flex-flow') {
    const direction = parts.find(v => /^(row|column)(-reverse)?$/.test(v))
    const wrap = parts.find(v => /^(nowrap|wrap|wrap-reverse)$/.test(v))
    if (parts.length !== Number(!!direction) + Number(!!wrap)) return
    return { 'flex-direction': direction ?? 'row', 'flex-wrap': wrap ?? 'nowrap' }
  }
  if (key === 'flex') {
    if (value === 'none') return { 'flex-grow': '0', 'flex-shrink': '0', 'flex-basis': 'auto' }
    const factors = parts.filter(v => Number.isFinite(+v))
    const basis = parts.find(v => !Number.isFinite(+v))
    if (parts.length > 3 || parts.length - factors.length > 1 || factors.some(n => +n < 0)) return
    return { 'flex-grow': factors[0] ?? '1', 'flex-shrink': factors[1] ?? '1', 'flex-basis': basis ?? (factors[2] === '0' ? '0' : '0%') }
  }
  const [a, b = a] = parts
  if (a && b && parts.length <= 2) return { [fields[0]!]: a, [fields[1]!]: b }
}

export function expandFont(value: string): Props | undefined {
  const match = /(?:^|\s)([.\d]+(?:px|pt|r?em|%|vw|vh)|0|(?:calc|clamp|min|max)\([^()]*\))(?:\s*\/\s*(normal|[.\d]+(?:px|r?em|%)?))?\s+(.+)$/i.exec(value)
  if (!match) return
  const prefix = value.slice(0, match.index)
  return {
    'font-size': match[1]!, 'line-height': match[2] ?? 'normal', 'font-family': match[3]!,
    'font-weight': /\b(?:[1-9]\d{0,2}|1000|bold|bolder|lighter)\b/.exec(prefix)?.[0] ?? 'normal',
    'font-style': /\b(?:italic|oblique)\b/.exec(prefix)?.[0] ?? 'normal',
  }
}

// Spaces inside a function such as clamp(16px, 2vw, 32px) do not separate shorthand values.
export function words(value: string): string[] {
  return /[("'\\]/.test(value) ? postcss.list.space(value) : value.match(/\S+/g) ?? []
}

const cssURL = /url\(\s*(?:"([^"]*)"|'([^']*)'|([^"')\s]+))\s*\)/i

export function imageURL(value: string | undefined) {
  const match = value && cssURL.exec(value)
  if (match) return match[1] ?? match[2] ?? match[3]
}

// CSS Cascade §3.2. The all shorthand excludes custom properties and
// bidi controls. Reset inside a declaration block and again when it wins
// over earlier layers, retaining longhands that follow it in the block.
function reset(props: Props, keyword: string, parent?: Props) {
  const resets = (key: string) => key !== 'direction' && key !== 'unicode-bidi' && !key.startsWith('--')
  for (const key of Object.keys(props)) if (resets(key)) delete props[key]
  if (!parent) return
  props.display = 'inline'
  props['box-sizing'] = 'content-box'
  const keys = keyword === 'inherit' ? Object.keys(parent) : keyword === 'unset' ? inherited : []
  for (const key of keys) if (resets(key) && parent[key]) props[key] = parent[key]!
}

function declarations(nodes: ChildNode[], important: boolean, base?: string) {
  const props: Props = Object.create(null)
  for (const decl of nodes) {
    if (decl.type !== 'decl' || !!decl.important !== important) continue
    const key = decl.prop.startsWith('--') ? decl.prop : decl.prop.toLowerCase()
      .replace(/^-webkit-(mask\b|backdrop-filter$)/, '$1').replace(/^grid-((?:column-|row-)?gap)$/, '$1')
    let value = decl.value.trim()
    // PostCSS splits old IE property prefixes from the property name.
    if (!value && !key.startsWith('--') || value.length > 512 || value.endsWith('\\9') || /[*_]$/.test(decl.raws.before ?? '')) continue
    if (key === 'all' && /^(inherit|unset|initial)$/i.test(value)) {
      reset(props, value)
      value = value.toLowerCase()
    }
    const fields = shorthands.get(key)
    if (fields) {
      // Reserve each longhand in cascade order. A later longhand wins
      // even when a variable expands into several tokens at computed time.
      const deferred = value.includes('var(')
      const values = deferred ? undefined : expand(key, value, fields)
      if (!deferred && !values) continue
      for (const field of fields) {
        if (field in props) delete props[field]
        props[field] = values ? values[field]! : '\0' + key
      }
    }
    // A later shorthand resets all three longhands, including those inherited
    // from earlier matching rules. Resolve its var() before parsing the line.
    if (/^border(?:-(?:(?:block|inline)(?:-start|-end)?|top|right|bottom|left))?$/.test(key)) {
      const sides = key === 'border' ? ['top', 'right', 'bottom', 'left'] : key === 'border-inline' ? ['inline-start', 'inline-end']
        : key === 'border-block' ? ['block-start', 'block-end'] : [key.slice(7)]
      for (const side of sides) {
        const edge = 'border-' + side
        props[edge] = value
        props[edge + '-width'] = props[edge + '-style'] = props[edge + '-color'] = ''
      }
    }
    if (key === 'list-style') {
      const parts = words(value)
      props['list-style-position'] = parts.includes('inside') ? 'inside' : 'outside'
      props['list-style-type'] = parts.find(part => /^(none|disc|circle|square|decimal|decimal-leading-zero|(?:lower|upper)-(?:alpha|latin|roman))$/.test(part)) ?? 'disc'
    }
    if (key === 'grid-area' || key === 'grid-row' || key === 'grid-column') {
      const lines = value.split('/').map(line => line.trim())
      const names = key === 'grid-area' ? ['row-start', 'column-start', 'row-end', 'column-end']
        : [key.slice(5) + '-start', key.slice(5) + '-end']
      // A missing grid line inherits the corresponding start only for custom identifiers.
      if (lines.length <= names.length) names.forEach((name, i) => {
        const start = lines[i === 3 ? 1 : 0] ?? ''
        lines[i] ??= /^[a-z_][\w-]*$/i.test(start) ? start : 'auto'
        props['grid-' + name] = lines[i]
      })
    }
    if (key === 'background' || key === 'mask' || key === 'background-image' || key === 'mask-image') {
      const src = imageURL(value)
      if (base && src) {
        try { value = value.replace(cssURL, () => 'url("' + new URL(src, base).href + '")') } catch { continue }
      }
      if (key === 'background' || key === 'mask') {
        props[key + '-image'] = src ? value.match(cssURL)![0] : value.startsWith('linear-gradient(') ? value : 'none'
        const rest = value.replace(cssURL, '').replace(/\b(?:no-repeat|repeat|fixed|scroll)\b/g, '').trim()
        const [position, size] = rest.split(/\s*\/\s*/)
        props[key + '-size'] = size || 'auto'
        props[key + '-position'] = src ? position || '0% 0%' : '0% 0%'
        if (key === 'background') props['background-color'] = src ? 'transparent' : value
      }
    }
    if (key in props) delete props[key]
    props[key] = value
  }
  return props
}

function parse(source: string) {
  try { return postcss.parse(source).nodes } catch {
    // A malformed declaration cannot invalidate its siblings or the entire sheet.
    try {
      const sheet = safeParse(source)
      return sheet.type === 'root' ? sheet.nodes : []
    } catch { return [] }
  }
}

// CSS.supports() and @supports use the same set of layout capabilities.
let validation: ReturnType<typeof createDeclaration> | undefined
// The UI prefers light, but a subtree can opt in to a dark-only palette.
// Validate both branches before selecting one, including nested functions.
export function schemeColor(value: string, scheme = '') {
  if (!/^light-dark\(/i.test(value)) return value
  const parser = validation ??= createDeclaration()
  parser.color = value
  let color = parser.color
  parser.removeProperty('color')
  const dark = /\bdark\b/i.test(scheme) && !/\blight\b/i.test(scheme)
  for (let i = 0; i < 12 && color.startsWith('light-dark('); i++) {
    color = postcss.list.comma(color.slice(11, -1))[dark ? 1 : 0] ?? ''
  }
  return color
}

export function supports(condition: string): boolean {
  if (condition.length > 1024) return false
  const test = condition.trim().toLowerCase()
  if (test.startsWith('not ')) return !supports(test.slice(4))
  const simple = test.replace(/^\((.+)\)$/, '$1')
  if (simple === 'named-feature(single-axis-scroll-container)') return true
  const colon = simple.indexOf(':')
  if (colon < 1) return false
  const property = simple.slice(0, colon).trim(), value = simple.slice(colon + 1).trim()
  if (!value || /[;{}]/.test(value)) return false
  if (property.startsWith('--')) return true
  if (/^(?:transform|transform-origin|rotate|translate|scale)$/.test(property)) {
    const parser = validation ??= createDeclaration()
    parser.setProperty(property, value)
    const valid = !!parser.getPropertyValue(property)
    parser.removeProperty(property)
    return valid
  }
  if (property === 'display') return /^(?:none|contents|block|inline|inline-block|(?:inline )?list-item|(?:inline-)?(?:flex|grid))$/.test(value)
  if (property === 'position') return /^(?:relative|absolute|fixed|static|sticky)$/.test(value)
  if (property === 'scroll-snap-type') return /^(?:none|(?:both|x|y|inline|block)(?:\s+(?:mandatory|proximity))?)$/.test(value)
  if (property === 'scroll-snap-align') return /^(?:none|start|end|center)(?:\s+(?:none|start|end|center))?$/.test(value)
  if (property === 'scroll-snap-stop') return /^(?:normal|always)$/.test(value)
  if (property === 'scroll-behavior') return /^(?:auto|smooth)$/.test(value)
  if (property === 'flex-flow') return !!expand(property, value, shorthands.get(property)!)
  if (property === 'flex-direction') return /^(row|column)(-reverse)?$/.test(value)
  if (property === 'flex-wrap') return /^(nowrap|wrap|wrap-reverse)$/.test(value)
  if (/^overscroll-behavior(-[xy])?$/.test(property)) {
    const tokens = words(value)
    return tokens.length <= (property === 'overscroll-behavior' ? 2 : 1) && tokens.every(v => /^(auto|contain|none)$/.test(v))
  }
  if (/^(?:(?:min-|max-)?(?:width|height|inline-size|block-size)|gap|margin|padding)$/.test(property)) {
    return /^(?:auto|0|[\d.]+(?:px|%|em|rem|vw|vh)|(?:var|calc)\(.+\))$/.test(value)
  }
  return false
}

export function media(query: string, width: number, height: number) {
  return query.toLowerCase().split(',').some(group => group.trim().split(/(?:\s+|(?<=\)))and\s+/).every(test => {
    if (/^\(\s*orientation\s*:\s*(landscape|portrait)\s*\)$/.test(test)) return test.includes('landscape') === (width > height)
    if (/^\(\s*(prefers-color-scheme:\s*light|prefers-reduced-motion:\s*no-preference|hover:\s*hover|pointer:\s*fine)\s*\)$/.test(test)) return true
    if (test === 'all' || test === 'screen' || test === 'only screen') return true
    const bound = /^\(\s*(?:(min|max)-)?(width|height)\s*:\s*(\d*\.?\d+)(px|r?em)?\s*\)$/.exec(test)
    if (!bound) return false
    const size = bound[2] === 'width' ? width : height
    // Media queries use the initial font size, even when :root changes font-size.
    if (!bound[4] && Number(bound[3]) !== 0) return false
    const limit = Number(bound[3]) * (bound[4]?.endsWith('em') ? 16 : 1)
    return bound[1] === 'min' ? size >= limit : bound[1] === 'max' ? size <= limit : size === limit
  }))
}

// Evaluate length arithmetic after resolving units. A percentage without a
// containing size must wait for layout. Never evaluate CSS as script.
export function calculatedLength(value: string, base?: number, scalar = false) {
  if (!value.startsWith('calc(') || value.includes('%') && base == null) return
  // A nested calc() is a grouping expression after variable substitution.
  const tokens = value.replace(/\bcalc\(/g, '(').match(/\d*\.?\d+(?:px|%)?|\S/g) ?? []
  if (tokens.length > 96) return
  type Term = { value: number; length: boolean }
  let i = 0
  function expression(min: number): Term | undefined {
    const negative = tokens[i] === '-'
    if (negative || tokens[i] === '+') i++
    const token = tokens[i++]
    if (!token) return
    let result: Term
    if (token === '(') {
      const inner = expression(1)
      if (!inner || tokens[i++] !== ')') return
      result = inner
    } else {
      const length = token.endsWith('%') || token.endsWith('px')
      result = { length, value: length ? px(token, NaN, base) : Number(token) }
    }
    if (negative) result.value *= -1
    for (;;) {
      const op = tokens[i]
      const level = op === '+' || op === '-' ? 1 : op === '*' || op === '/' ? 2 : 0
      if (level < min) return result
      i++
      const right = expression(level + 1)
      if (!right) return
      if (level === 1) {
        if (result.length !== right.length) return
        result.value += op === '+' ? right.value : -right.value
      } else {
        if (right.length && (result.length || op === '/')) return
        result.length ||= right.length
        result.value *= op === '*' ? right.value : 1 / right.value
      }
    }
  }
  const answer = expression(1)
  if (i === tokens.length && answer && answer.length !== scalar && Number.isFinite(answer.value)) return answer.value
}

function substitute(raw: string, props: Props, lookup?: (name: string) => string | undefined) {
  if (!raw.includes('var(')) return raw
  // Only the matching ')' closes a fallback. Preserve nested math, quoted
  // tokens and commas, and discard unresolved tokens in an unused fallback.
  const stack: number[] = []
  let value = '', cursor = 0
  for (const token of raw.matchAll(/\\.|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\bvar\(|[()]/g)) {
    value += raw.slice(cursor, token.index)
    cursor = token.index + token[0].length
    if (token[0] === 'var(') stack.push(value.length)
    else if (token[0] === ')') {
      const start = stack.pop()
      if (start === undefined) return
      if (start < 0) value += ')'
      else {
        const args = value.slice(start)
        const comma = args.indexOf(',')
        const name = (comma < 0 ? args : args.slice(0, comma)).trim()
        if (!name.startsWith('--')) return
        const replacement = lookup ? lookup(name) : props[name]
        value = value.slice(0, start) + (replacement ?? (comma < 0 ? '\0' : args.slice(comma + 1).trim()))
      }
    } else {
      if (token[0] === '(') stack.push(-1)
      value += token[0]
    }
    if (value.length > 2048) return
  }
  value += raw.slice(cursor)
  if (!stack.length && value.length <= 2048 && !value.includes('\0')) return value.trim()
}

// Compute the local dependency graph once. Cycles invalidate every member,
// including references inside fallbacks, without changing an ancestor's value.
function computeVariables(props: Props, scope: Props, parent: Props | null) {
  const names = Object.keys(scope)
  const pending = new Set(names), invalid = new Set<string>()
  const resolving: string[] = []
  function compute(key: string): string | undefined {
    if (!pending.has(key)) return scope[key]
    const cycle = resolving.indexOf(key)
    if (cycle >= 0) {
      for (const name of resolving.slice(cycle)) invalid.add(name)
      return
    }
    if (resolving.length >= 64) return
    resolving.push(key)
    const raw = scope[key]!
    const value = raw === 'initial' ? undefined : raw === 'unset' || raw === 'inherit' ? parent?.[key] : substitute(raw, scope, compute)
    resolving.pop()
    pending.delete(key)
    if (value !== undefined && !invalid.has(key)) return scope[key] = props[key] = value
    for (const target of [props, scope]) Object.defineProperty(target, key, { value: undefined, enumerable: false })
  }
  for (const key of names) compute(key)
}

function resolve(raw: string, props: Props, width: number, height: number, em: number, rem: number, useViewport: () => void) {
  let value = substitute(raw, props) ?? ''
  if (/^["']|url\(/i.test(value)) return value
  value = value.replace(/(-?(?:\d*\.)?\d+)(rem|em|vw|d?vh)\b/g, (_, number, unit) => {
    if (unit === 'vw' || unit.endsWith('vh')) useViewport()
    const scale = unit === 'em' ? em : unit === 'rem' ? rem : unit === 'vw' ? width / 100 : height / 100
    return Number(number) * scale + 'px'
  })
  const absolute = calculatedLength(value)
  if (absolute != null) return absolute + 'px'
  // Resolve innermost length expressions first. Leave percentages for the containing block.
  for (let depth = 0; depth < 8 && value.includes('('); depth++) {
    const next = value.replace(/\b(calc|clamp|min|max|sign)\(([^()]+)\)/g, (original, fn, list) => {
      if (fn === 'sign') {
        const expression = 'calc(' + list + ')'
        const result = calculatedLength(expression) ?? calculatedLength(expression, undefined, true)
        return result == null ? original : String(Math.sign(result))
      }
      if (fn === 'calc') {
        const result = calculatedLength(original)
        return result == null ? original : result + 'px'
      }
      if (list.includes('%')) useViewport()
      const values = String(list).split(',').map(arg => px(arg.trim(), NaN, width))
      if (!values.every(Number.isFinite)) return original
      const [min, preferred, max] = values
      if (fn === 'clamp') {
        if (values.length !== 3 || min == null || preferred == null || max == null) return original
        return Math.max(min, Math.min(max, preferred)) + 'px'
      }
      return (fn === 'min' ? Math.min(...values) : Math.max(...values)) + 'px'
    })
    if (next === value) break
    value = next
  }
  return value
}

export function styleSheet(sources: string[], defaults = '', onFont?: (nodes: ChildNode[], index: number) => void,
  bases?: ReadonlyMap<string, string>) {
  const rules = new Map<string, Rule[]>()
  const hosts: Rule[] = []
  const slots: (Rule & { assigned: Rule['matches'] })[] = []
  const parts: (Rule & { names: string[] })[] = []
  const positions = new Map<string, (node: Element, siblings?: Element['children']) => boolean>()
  type PeerTest = (node: Element) => boolean
  const peerTests = new Map<string, PeerTest[]>()
  const peerMatches = new WeakMap<Element, [PeerTest, boolean][]>()
  let order = 0
  const inline = new Map<string, [Props, Props]>()
  const queries = new Set<string>()
  function addRules(nodes: ChildNode[], base: number, conditions: string[] = [], address?: string) {
    for (const rule of nodes) {
      if (order >= maxRules || conditions.length > 8) return
      if (rule.type === 'atrule' && rule.name === 'supports' && rule.nodes && supports(rule.params)) {
        addRules(rule.nodes, base, conditions, address)
      }
      if (rule.type === 'atrule' && rule.name === 'media' && rule.nodes) {
        queries.add(rule.params)
        addRules(rule.nodes, base, [...conditions, rule.params], address)
      }
      if (rule.type !== 'rule') continue
      for (const important of [false, true]) {
        const values = declarations(rule.nodes, important, address)
        if (!Object.keys(values).length) continue
        for (const name of rule.selectors) {
          if (order >= maxRules) break
          const suffix = /::?(before|after)$/i.exec(name)
          const pseudo = suffix?.[1]?.toLowerCase() as Pseudo | undefined
          const source = suffix ? name.slice(0, suffix.index) || '*' : name
          const part = /^(.*)::part\(\s*([\w-]+(?:\s+[\w-]+)*)\s*\)$/.exec(source)
          const slotted = /^(.*)::slotted\((.+)\)$/.exec(source)
          const slot = slotted?.[1]
          const prefix = part?.[1] ?? slot
          const target = prefix == null ? source : !prefix || /\s$/.test(prefix) ? prefix + '*' : prefix
          const match = selector(target, positions, peerTests)
          if (!match) continue
          const priority = base + (important ? importantLevel : 0) + match.priority + (pseudo ? 1 : 0)
          const entry = { order: order++, matches: match.matches, priority, values, queries: conditions, pseudo }
          if (part) {
            const names = part[2]!.split(/\s+/)
            if (/^:host(?:\(.+\))?$/.test(target)) {
              // :host::part() stays in this shadow tree and has the specificity
              // of the host selector plus one pseudo-element.
              const key = '::' + names[0]
              const group = rules.get(key) ?? []
              group.push({ ...entry, priority: priority + 1, matches(node) {
                if (names.length > 1 && !names.every(name => node.attrs.part!.split(/\s+/).includes(name))) return false
                while (node.parent) node = node.parent
                return match.matches(node)
              } })
              rules.set(key, group)
            } else parts.push({ ...entry, priority: priority + 1, names })
            continue
          }
          if (slotted) {
            const assigned = selector(slotted[2]!)
            if (assigned) slots.push({ ...entry, assigned: assigned.matches, priority: priority + assigned.priority + 1 })
            continue
          }
          if (/^:host(?:\(.+\))?$/.test(source)) {
            hosts.push(entry)
            continue
          }
          const group = rules.get(match.key) ?? []
          group.push(entry)
          rules.set(match.key, group)
        }
      }
    }
  }
  addRules(parse(defaults), -1_000_000)
  sources.forEach((source, index) => {
    const nodes = parse(source)
    if (onFont) for (const node of nodes) {
      if (node.type === 'atrule' && node.name === 'font-face' && node.nodes) onFont(node.nodes, index)
    }
    addRules(nodes, 0, [], bases?.get(source))
  })

  hosts.sort(byPriority)
  slots.sort(byPriority)
  parts.sort(byPriority)
  function matchRules(node: Element) {
    const keys = new Set(['*', node.tag])
    if (node.attrs.id) keys.add('#' + node.attrs.id)
    for (const name of node.attrs.class?.split(/[\t\n\f\r ]+/) ?? []) keys.add('.' + name)
    if (node.attrs.part) for (const name of node.attrs.part.split(/[\t\n\f\r ]+/)) keys.add('::' + name)
    const result: Rule[] = []
    const checks: [PeerTest, boolean][] = []
    for (const key of keys) {
      for (const test of peerTests.get(key) ?? []) checks.push([test, test(node)])
      for (const rule of rules.get(key) ?? []) if (rule.matches(node)) result.push(rule)
    }
    if (checks.length) peerMatches.set(node, checks)
    else peerMatches.delete(node)
    return result.sort(byPriority)
  }

  let revision = -1
  let matched = new WeakMap<Element, Rule[]>()
  const resolved = new WeakMap<Element, {
    version: number; parent: Props; parentId?: number; props: Props; siblings?: Element['children']; peers?: number; context?: Rule[]; exposed?: Rule[]
  }>()
  function samePosition(node: Element, before?: Element['children'], after?: Element['children']) {
    if (before === after || !positions.size) return true
    // Recompute instead of repeatedly scanning a large list or stylesheet.
    if (!before || !after || Math.max(before.length, after.length) * positions.size > 4096) return false
    for (const test of positions.values()) if (test(node, before) !== test(node, after)) return false
    return true
  }
  let viewport: { width: number; height: number; dependent: boolean; root: Props } | undefined
  return (width: number, height: number, version: number) => {
    if (revision !== version) {
      revision = version
      matched = new WeakMap()
    }
    const active = new Set([...queries].filter(query => media(query, width, height)))
    if (viewport?.width !== width || viewport.height !== height) viewport = { width, height, dependent: false, root: {} }
    const view = viewport
    let rem = 16
    const useViewport = () => { view.dependent = true }
    function applicable(rule: Rule) { return rule.queries.every(query => active.has(query)) }
    function hostRules(root: Element) { return hosts.filter(rule => applicable(rule) && rule.matches(root)) }
    function slotRules(slot: Element, child: Element, outer?: Rule[]) {
      const inner = slots.filter(rule => applicable(rule) && rule.matches(slot) && rule.assigned(child))
      if (!outer?.length || !inner.length) return inner.length ? inner : outer
      return [...inner.filter(rule => rule.priority < importantLevel), ...outer, ...inner.filter(rule => rule.priority >= importantLevel)]
    }
    function partRules(host: Element, names: string) {
      if (!parts.length) return
      const tokens = names.split(/[\t\n\f\r ]+/)
      return parts.filter(rule => rule.names.every(name => tokens.includes(name)) && applicable(rule) && rule.matches(host))
    }
    // Repeated rows often have identical cascades. Match each element first
    // (including structural selectors), then share only within this pass.
    const recent = new Map<string, { parent: Props; rules: Rule[]; props: Props }>()
    function style(node: Element, parent: Props, context?: Rule[], exposed?: Rule[], pseudo?: Pseudo): Props {
      let candidates = matched.get(node)
      if (!candidates) {
        candidates = matchRules(node)
        matched.set(node, candidates)
      }
      const share = !pseudo && !context && !exposed && !node.animated && !node.style && !node.attrs.style && !node.attrs.dir &&
        node.attrs.lang === undefined && !node.attrs.width && node.tag !== 'html' && node.namespace === 'http://www.w3.org/1999/xhtml'
      if (share) {
        const last = recent.get(node.tag)
        if (last?.parent === parent && last.rules.length === candidates.length &&
          candidates.every((rule, i) => rule === last.rules[i])) return last.props
      }
      // Share inherited variables. Copying thousands of tokens per descendant makes
      // both layout and resize proportional to the size of the site's entire theme.
      const inheritedVars = variables.get(parent) ?? null
      const props: Props = Object.create(inheritedVars)
      inheritLanguage(props, parent, node.attrs.lang)
      for (const key of inherited) if (parent[key]) props[key] = parent[key]
      if (!pseudo && node.namespace === 'http://www.w3.org/2000/svg') {
        for (const key of svgPaint) {
          const value = node.attrs[key] ?? parent[key]
          if (value) props[key] = value
        }
        if (node.attrs.display) props.display = node.attrs.display
        if (node.attrs.opacity) props.opacity = node.attrs.opacity
      }
      if (!pseudo && (node.attrs.dir === 'rtl' || node.attrs.dir === 'ltr')) props.direction = node.attrs.dir
      if (pseudo) props.display = 'inline'
      else if (node.tag === 'button') props['text-align'] = 'center'
      else if (['table', 'th', 'td'].includes(node.tag) && node.attrs.width && /^\d+%?$/.test(node.attrs.width)) {
        props.width = node.attrs.width.endsWith('%') ? node.attrs.width : node.attrs.width + 'px'
      }
      const css = pseudo ? undefined : node.attrs.style
      if (css && !inline.has(css)) {
        const rule = parse('x{' + css + '}')[0]
        const nodes = rule?.type === 'rule' ? rule.nodes : []
        inline.set(css, [declarations(nodes, false), declarations(nodes, true)])
      }
      const local = css ? inline.get(css) : undefined
      const layers: Props[] = [], important: Props[] = []
      // Inner-context declarations follow UA defaults but precede ordinary
      // outer declarations. !important reverses the encapsulation order.
      if (context?.length) {
        const outer = candidates.filter(applicable)
        const end = outer.findIndex(rule => rule.priority >= 0)
        const split = end < 0 ? outer.length : end
        candidates = [...outer.slice(0, split), ...context.filter(rule => rule.priority < importantLevel), ...outer.slice(split)]
      }
      let before = false, after = false
      for (const rule of candidates) {
        if (!context?.length && !applicable(rule)) continue
        if (rule.pseudo !== pseudo) {
          before ||= rule.pseudo === 'before'
          after ||= rule.pseudo === 'after'
          continue
        }
        if (rule.priority >= importantLevel) important.push(rule.values)
        else layers.push(rule.values)
      }
      if (local) layers.push(local[0])
      if (!pseudo && node.style) layers.push(node.style)
      // Both outer normal and outer important declarations on an exposed
      // part fall between inner normal and inner important declarations.
      if (exposed) for (const rule of exposed) {
        if (rule.pseudo === pseudo) layers.push(rule.values)
        else if (rule.pseudo === 'before') before = true
        else if (rule.pseudo === 'after') after = true
      }
      // Scripted keyframes outrank normal declarations, including inline
      // styles, but must not replace the underlying style attribute.
      const animated = node.animated?.[pseudo ?? '']
      if (animated) layers.push(animated)
      for (const values of important) layers.push(values)
      if (local) layers.push(local[1])
      if (context) for (const rule of context) {
        if (rule.priority < importantLevel) continue
        if (rule.pseudo === pseudo) layers.push(rule.values)
        else if (rule.pseudo === 'before') before = true
        else if (rule.pseudo === 'after') after = true
      }
      for (const layer of layers) {
        if (layer.all && /^(inherit|unset|initial)$/.test(layer.all)) reset(props, layer.all, parent)
        Object.assign(props, layer)
        if (layer === node.style && layer.background) props['background-color'] = layer.background
      }
      let scope = inheritedVars, pending: string[] | undefined
      let hasLogical = false
      const keys = Object.keys(props)
      for (const key of keys) {
        hasLogical ||= logical.test(key)
        if (shorthands.has(key) && props[key]!.includes('var(')) (pending ??= []).push(key)
        if (key.startsWith('--') && props[key] != null) {
          if (scope === inheritedVars) scope = Object.create(inheritedVars) as Props
          scope![key] = props[key]!
        }
      }
      // Custom properties inherit their computed tokens. A child redefining
      // --size must not retroactively change its parent's --gap:var(--size).
      if (scope && scope !== inheritedVars) computeVariables(props, scope, inheritedVars)
      if (scope) variables.set(props, scope)
      if (pending) for (const key of pending) {
        const fields = shorthands.get(key)!
        const expanded = expand(key, substitute(props[key]!, props) ?? '', fields)
        for (const field of fields) if (props[field] === '\0' + key) {
          props[field] = expanded?.[field] ?? (inherited.includes(field) ? parent[field] : '') ?? ''
        }
      }
      const parentSize = px(parent['font-size'], 16)
      const size = resolve(props['font-size'] ?? '16px', props, width, height, parentSize, node.tag === 'html' ? 16 : rem, useViewport)
      const em = Math.max(1, Math.min(192, /^initial$/i.test(size) ? 16 : px(size, parentSize, parentSize)))
      props['font-size'] = em + 'px'
      if (!pseudo && node.tag === 'html') rem = em
      for (const key of keys) {
        if (key.startsWith('--') || props[key] === undefined) continue
        const value = schemeColor(resolve(props[key]!, props, width, height, em, rem, useViewport), props['color-scheme'])
        // A var() fallback can itself resolve to a CSS-wide keyword.
        // Never hand a literal "inherit" to text measurement or paint.
        if (/^inherit$/i.test(value) || key === 'color' && /^currentcolor$/i.test(value) ||
            (!value || /^unset$/i.test(value)) && inherited.includes(key)) {
          const inheritedValue = parent[physicalProperty(parent, key)]
          if (inheritedValue) props[key] = inheritedValue
          else delete props[key]
        } else if (!value || /^(initial|unset)$/i.test(value)) delete props[key]
        else props[key] = value
      }
      if (hasLogical) mapLogical(props, layers)
      const weight = props['font-weight']
      if (weight === 'normal') props['font-weight'] = '400'
      else if (weight === 'bold') props['font-weight'] = '700'
      else if (weight === 'bolder' || weight === 'lighter') {
        // CSS Fonts §2.2. Relative weights use the parent's computed number.
        const w = Number(parent['font-weight']) || 400
        props['font-weight'] = String(weight === 'bolder' ? w < 350 ? 400 : w < 550 ? 700 : Math.max(900, w)
          : w < 550 ? Math.min(100, w) : w < 750 ? 400 : 700)
      }
      // CSS Display §2.7. display:contents passes its layout context
      // through, while remaining the parent for inherited values.
      const layoutParent = throughContents.get(parent) ?? parent
      if (props.display === 'contents') throughContents.set(props, layoutParent)
      else if (props.display !== 'none') {
        const positioned = props.position === 'absolute' || props.position === 'fixed'
        const item = !positioned && /^(inline-)?(flex|grid)$/.test(layoutParent.display ?? '')
        if (item) flexOrGridItems.add(props)
        if (item || positioned || props.float === 'left' || props.float === 'right') {
          if (props.display === 'inline' || props.display === 'inline-block') props.display = 'block'
          else if (props.display === 'inline list-item') props.display = 'list-item'
          else if (props.display?.startsWith('inline-')) props.display = props.display.slice(7)
        }
      }
      // Percentages inherit as a computed length, unitless factors as a number.
      if (props['line-height']?.endsWith('%')) props['line-height'] = px(props['line-height'], em, em) + 'px'
      // A visible axis next to a scrollable one computes to auto. Explicit
      // clip stays non-scrollable, allowing a single-axis scroll container.
      if (props['overflow-x'] || props['overflow-y']) {
        let x = props['overflow-x'] ?? 'visible', y = props['overflow-y'] ?? 'visible'
        if ((x !== 'visible' && x !== 'clip') || (y !== 'visible' && y !== 'clip')) {
          if (x === 'visible') x = 'auto'
          if (y === 'visible') y = 'auto'
        }
        props['overflow-x'] = x
        props['overflow-y'] = y
        props.overflow = x === y ? x : x + ' ' + y
      }
      // Resolve percentage arithmetic only along a chain of definite containing sizes.
      const base = definite.get(layoutParent) ?? (parent === view.root ? { width, height, relative: true } : {})
      const sizeHints: Size = {}
      for (const axis of ['width', 'height'] as const) {
        const value = props[axis]
        if (!value) continue
        const result = calculatedLength(value, base[axis])
        if (base.relative && value.endsWith('%')) sizeHints.relative = true
        if (result != null) {
          if (base.relative) useViewport()
          props[axis] = Math.max(0, result) + 'px'
        }
        const length = px(props[axis], NaN, base[axis])
        if (Number.isFinite(length)) sizeHints[axis] = length
      }
      definite.set(props, sizeHints)
      // Font aliases depend on the node's text, including generated content.
      if (share && !before && !after && !props['font-family']) recent.set(node.tag, { parent, rules: candidates, props })
      if (!pseudo && (before || after)) generated.set(props, {
        before: before ? style(node, props, context, exposed, 'before') : undefined,
        after: after ? style(node, props, context, exposed, 'after') : undefined,
      })
      return props
    }
    // Percentages passed through to Taffy stay responsive. Only lengths resolved
    // here and changes to active media queries require a new styled tree.
    function reusable(w: number, h: number, nextVersion: number) {
      if (view.dependent || version !== nextVersion) return false
      for (const query of queries) if (media(query, w, h) !== active.has(query)) return false
      return true
    }
    // A different parent cascade invalidates descendants. A sibling insertion
    // only invalidates a subtree if a structural selector changes its result.
    function styled(node: Element, parent: Props, context?: Rule[], exposed?: Rule[]) {
      const local = node.styleRevision
      if (local == null) return style(node, parent, context, exposed)
      if (!node.parent && !node.host) parent = view.root
      const cached = resolved.get(node)
      const siblings = node.parent?.children
      // Only direct siblings affect + and ~. An edit deep inside a sibling
      // must not invalidate every descendant of every ancestor on the path.
      const peers = node.parent?.childStyleRevision
      if (cached?.version === local && cached.parent === parent && cached.parentId === node.parent?.nodeId && cached.context?.length === context?.length &&
        !context?.some((rule, i) => rule !== cached.context?.[i]) && cached.exposed?.length === exposed?.length &&
        !exposed?.some((rule, i) => rule !== cached.exposed?.[i])) {
        const changed = (cached.siblings !== siblings || cached.peers !== peers) &&
          peerMatches.get(node)?.some(([test, previous]) => test(node) !== previous)
        if (!changed && samePosition(node, cached.siblings, siblings)) {
          cached.siblings = siblings
          cached.peers = peers
          if (node.tag === 'html') rem = px(cached.props['font-size'], 16)
          return cached.props
        }
      }
      const props = style(node, parent, context, exposed)
      resolved.set(node, { version: local, parent, parentId: node.parent?.nodeId, props, siblings, peers, context, exposed })
      return props
    }
    return Object.assign(styled, { reusable, hostRules, slotRules, partRules })
  }
}

export function px(value: string | undefined, fallback = 0, relative?: number) {
  if (!value) return fallback
  if (value.startsWith('calc(') && relative != null) return calculatedLength(value, relative) ?? fallback
  const unit = /^(-?(?:\d*\.)?\d+)(px|rem|%)?$/.exec(value)
  if (!unit || (!unit[2] && value !== '0')) return fallback
  const n = Number(unit[1])
  const amount = unit[2] === 'rem' ? n * 16
    : unit[2] === '%' ? (relative === undefined ? fallback : relative * n / 100) : n
  return Math.max(-16384, Math.min(amount, 16384))
}
