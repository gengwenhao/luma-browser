import postcss, { type ChildNode } from 'postcss'
import { selector, type Element } from '../dom/index.ts'

export type Props = Record<string, string>
// A shadow tree inherits the host's custom properties across its style scope.
const variables = new WeakMap<Props, Props>()
const maxRules = 32768
type Rule = { order: number; matches: (node: Element) => boolean; priority: number; values: Props; queries: string[] }
const inherited = ['font-family', 'font-size', 'font-weight', 'color', 'line-height', 'letter-spacing', 'text-align', 'white-space', 'visibility', 'pointer-events', 'fill']

// Spaces inside a function such as clamp(16px, 2vw, 32px) do not separate shorthand values.
export function words(value: string) {
  return value.match(/[\w-]+\([^()]*\)|[^\s]+/g) ?? []
}

function declarations(nodes: ChildNode[], important: boolean) {
  const props: Props = Object.create(null)
  for (const decl of nodes) {
    if (decl.type !== 'decl' || !!decl.important !== important) continue
    const key = decl.prop.startsWith('--') ? decl.prop : decl.prop.toLowerCase()
    const value = decl.value.trim()
    if (!value || value.length > 512 || value.endsWith('\\9') || decl.raws.before?.trim() === '*') continue
    if (key === 'font') {
      const sizes = /(?:^|\s)(?:(\d{3}|bold|normal)\s+)?([.\d]+px)(?:\/([.\d]+(?:px)?))?/.exec(value)
      if (sizes?.[1]) props['font-weight'] = sizes[1]
      if (sizes?.[2]) props['font-size'] = sizes[2]
      if (sizes?.[3]) props['line-height'] = sizes[3]
    }
    const logical = /^(margin|padding|inset)-(inline|block)-(start|end)$/.exec(key)
    if (logical) {
      const start = logical[3] === 'start'
      const side = logical[2] === 'inline' ? (start ? 'left' : 'right') : (start ? 'top' : 'bottom')
      props[logical[1] === 'inset' ? side : logical[1] + '-' + side] = value
    }
    const spacing = /^(margin|padding|border|inset)(?:-(block|inline))?$/.exec(key)
    if (spacing) {
      const [, kind, axis] = spacing
      const [a, b = a, c = a, d = b] = kind === 'border' ? [value] : words(value)
      if (!a || !b || !c || !d) continue
      const prefix = kind === 'inset' ? '' : kind + '-'
      if (axis !== 'inline') {
        props[prefix + 'top'] = a
        props[prefix + 'bottom'] = axis ? b : c
      }
      if (axis !== 'block') {
        props[prefix + 'right'] = b
        props[prefix + 'left'] = axis ? a : d
      }
    }
    if (key === 'flex') {
      // Expand here, before cascading. A later flex:none must clear a previous zero basis.
      const [a, b, c] = words(value)
      const numeric = (v?: string) => v !== undefined && Number.isFinite(+v)
      props['flex-grow'] = value === 'none' || value === 'initial' ? '0' : numeric(a) ? a! : '1'
      props['flex-shrink'] = value === 'none' ? '0' : numeric(b) ? b! : '1'
      props['flex-basis'] = value === 'none' || value === 'initial' ? 'auto'
        : numeric(a) ? c ?? (numeric(b) ? '0%' : b ?? '0%') : a ?? 'auto'
    }
    if (key === 'gap') {
      const [row, column = row] = words(value)
      if (row && column) Object.assign(props, { 'row-gap': row, 'column-gap': column })
    }
    if (key === 'place-items') props['align-items'] = props['justify-items'] = value
    if (key === 'background') props['background-color'] = value
    props[key] = value
  }
  return props
}

function parse(source: string) {
  try { return postcss.parse(source).nodes } catch { return [] }
}

// CSS.supports() and @supports use the same set of layout capabilities.
export function supports(condition: string): boolean {
  if (condition.length > 1024) return false
  const test = condition.trim().toLowerCase()
  if (test.startsWith('not ')) return !supports(test.slice(4))
  const simple = test.replace(/^\((.+)\)$/, '$1')
  const colon = simple.indexOf(':')
  if (colon < 1) return false
  const property = simple.slice(0, colon).trim(), value = simple.slice(colon + 1).trim()
  if (!value || /[;{}]/.test(value)) return false
  if (property.startsWith('--')) return true
  if (property === 'display') return /^(?:none|contents|block|inline|inline-block|(?:inline-)?(?:flex|grid))$/.test(value)
  if (property === 'position') return /^(?:relative|absolute|fixed|static)$/.test(value)
  if (/^(?:(?:min-|max-)?(?:width|height)|gap|margin|padding)$/.test(property)) {
    return /^(?:auto|0|[\d.]+(?:px|%|em|rem|vw|vh)|(?:var|calc)\(.+\))$/.test(value)
  }
  return false
}

export function media(query: string, width: number, height: number) {
  return query.toLowerCase().split(',').some(group => group.trim().split(/\s+and\s+/i).every(test => {
    if (/^\(\s*orientation\s*:\s*(landscape|portrait)\s*\)$/.test(test)) return test.includes('landscape') === (width > height)
    if (/^\(\s*(prefers-color-scheme:\s*light|prefers-reduced-motion:\s*no-preference|hover:\s*hover|pointer:\s*fine)\s*\)$/.test(test)) return true
    if (test === 'all' || test === 'screen' || test === 'only screen') return true
    const bound = /^\(\s*(min|max)-(width|height)\s*:\s*([\d.]+)px\s*\)$/.exec(test)
    if (!bound) return false
    const size = bound[2] === 'width' ? width : height
    return bound[1] === 'min' ? size >= Number(bound[3]) : size <= Number(bound[3])
  }))
}

function resolve(raw: string, props: Props, width: number, height: number, em: number, rem: number, useViewport: () => void) {
  let value = raw
  for (let i = 0; i < 8 && value.includes('var('); i++) {
    value = value.replace(/var\(\s*(--[\w-]+)\s*(?:,\s*([^()]*))?\)/g,
      (_, key, fallback) => props[key] ?? fallback ?? '')
    if (value.length > 2048) return ''
  }
  if (value.includes('var(')) return ''
  value = value.replace(/(-?(?:\d*\.)?\d+)(rem|em|vw|d?vh)\b/g, (_, number, unit) => {
    if (unit === 'vw' || unit.endsWith('vh')) useViewport()
    const scale = unit === 'em' ? em : unit === 'rem' ? rem : unit === 'vw' ? width / 100 : height / 100
    return Number(number) * scale + 'px'
  })
  // Reduce grouped lengths inside calc without evaluating page-supplied code.
  if (value.startsWith('calc(')) {
    for (let depth = 0; depth < 8; depth++) {
      const next = value.replace(/\(\s*(-?[\d.]+)px\s*([-+*/])\s*([\d.]+)(px)?\s*\)/g,
        (raw, a, op, b, unit) => {
          if ((op === '+' || op === '-') !== !!unit) return raw
          const n = op === '+' ? +a + +b : op === '-' ? a - b : op === '*' ? a * b : a / b
          return Number.isFinite(n) ? n + 'px' : raw
        })
      if (next === value) break
      if (next.startsWith('calc') && next[4] !== '(') return next.slice(4)
      value = next
    }
  }
  // Resolve innermost length expressions first. Leave percentages for the containing block.
  for (let depth = 0; depth < 8 && value.includes('('); depth++) {
    const next = value.replace(/\b(calc|clamp|min|max)\(([^()]+)\)/g, (original, fn, list) => {
      if (fn === 'calc') {
        const sum = String(list).replace(/([\d.]+)px\s*\*\s*([\d.]+)\b/g,
          (_, n, factor) => Number(n) * Number(factor) + 'px')
        const terms = /^\s*(-?[\d.]+)px\s*([-+])\s*([\d.]+)px\s*$/.exec(sum)
        if (!terms) return 'calc(' + sum + ')'
        const result = Number(terms[1]) + Number(terms[3]) * (terms[2] === '-' ? -1 : 1)
        return Number.isFinite(result) ? result + 'px' : original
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

export function styleSheet(sources: string[], defaults = '', onFont?: (nodes: ChildNode[], index: number) => void) {
  const rules = new Map<string, Rule[]>()
  let order = 0
  const inline = new Map<string, [Props, Props]>()
  const queries = new Set<string>()
  function addRules(nodes: ChildNode[], base: number, conditions: string[] = []) {
    for (const rule of nodes) {
      if (order >= maxRules || conditions.length > 8) return
      if (rule.type === 'atrule' && rule.name === 'supports' && rule.nodes && supports(rule.params)) {
        addRules(rule.nodes, base, conditions)
      }
      if (rule.type === 'atrule' && rule.name === 'media' && rule.nodes) {
        queries.add(rule.params)
        addRules(rule.nodes, base, [...conditions, rule.params])
      }
      if (rule.type !== 'rule') continue
      for (const important of [false, true]) {
        const values = declarations(rule.nodes, important)
        if (!Object.keys(values).length) continue
        for (const name of rule.selectors) {
          if (order >= maxRules) break
          const match = selector(name)
          if (!match) continue
          const priority = base + (important ? 10_000_000 : 0) + match.priority
          const group = rules.get(match.key) ?? []
          group.push({ order: order++, matches: match.matches, priority, values, queries: conditions })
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
    addRules(nodes, 0)
  })

  function matchRules(node: Element) {
    const keys = new Set(['*', node.tag])
    if (node.attrs.id) keys.add('#' + node.attrs.id)
    for (const name of node.attrs.class?.split(/\s+/) ?? []) keys.add('.' + name)
    const result: Rule[] = []
    for (const key of keys) {
      for (const rule of rules.get(key) ?? []) if (rule.matches(node)) result.push(rule)
    }
    return result.sort((a, b) => a.priority - b.priority || a.order - b.order)
  }

  let revision = -1
  let matched = new WeakMap<Element, Rule[]>()
  return (width: number, height: number, version: number) => {
    if (revision !== version) {
      revision = version
      matched = new WeakMap()
    }
    const active = new Set([...queries].filter(query => media(query, width, height)))
    type Size = { width?: number; height?: number; relative?: boolean }
    const definite = new WeakMap<Props, Size>()
    let rem = 16
    let dependent = false
    const useViewport = () => { dependent = true }
    function style(node: Element, parent: Props): Props {
      // Share inherited variables. Copying thousands of tokens per descendant makes
      // both layout and resize proportional to the size of the site's entire theme.
      const inheritedVars = variables.get(parent) ?? null
      const props: Props = Object.create(inheritedVars)
      for (const key of inherited) if (parent[key]) props[key] = parent[key]
      if (node.tag === 'button') props['text-align'] = 'center'
      if (['table', 'th', 'td'].includes(node.tag) && node.attrs.width && /^\d+%?$/.test(node.attrs.width)) {
        props.width = node.attrs.width.endsWith('%') ? node.attrs.width : node.attrs.width + 'px'
      }
      const css = node.attrs.style
      if (css && !inline.has(css)) {
        const rule = parse('x{' + css + '}')[0]
        const nodes = rule?.type === 'rule' ? rule.nodes : []
        inline.set(css, [declarations(nodes, false), declarations(nodes, true)])
      }
      const style = css ? inline.get(css) : undefined
      const important: Props[] = []
      let candidates = matched.get(node)
      if (!candidates) {
        candidates = matchRules(node)
        matched.set(node, candidates)
      }
      for (const rule of candidates) {
        if (!rule.queries.every(query => active.has(query))) continue
        if (rule.priority >= 10_000_000) important.push(rule.values)
        else Object.assign(props, rule.values)
      }
      Object.assign(props, style?.[0], node.style)
      if (node.style?.background) props['background-color'] = node.style.background
      for (const values of important) Object.assign(props, values)
      Object.assign(props, style?.[1])
      let scope = inheritedVars
      const keys = Object.keys(props)
      for (const key of keys) {
        if (props[key] === 'inherit') {
          if (parent[key]) props[key] = parent[key]
          else delete props[key]
        }
        if (key.startsWith('--') && props[key] != null) {
          if (scope === inheritedVars) scope = Object.create(inheritedVars) as Props
          scope![key] = props[key]!
        }
      }
      if (scope) variables.set(props, scope)
      const parentSize = px(parent['font-size'], 16)
      const size = resolve(props['font-size'] ?? '16px', props, width, height, parentSize, node.tag === 'html' ? 16 : rem, useViewport)
      const em = Math.max(1, Math.min(192, px(size, parentSize, parentSize)))
      props['font-size'] = em + 'px'
      if (node.tag === 'html') rem = em
      for (const key of keys) {
        if (key.startsWith('--') || props[key] === undefined) continue
        const value = resolve(props[key]!, props, width, height, em, rem, useViewport)
        if (value) props[key] = value
        else if (inherited.includes(key) && parent[key]) props[key] = parent[key]
        else delete props[key]
      }
      // Resolve percentage arithmetic only along a chain of definite containing sizes.
      const base = definite.get(parent) ?? { width, height, relative: true }
      const sizeHints: Size = {}
      for (const axis of ['width', 'height'] as const) {
        const value = props[axis]
        if (!value) continue
        const sum = /^calc\(\s*([\d.]+%)\s*([-+])\s*([\d.]+px)\s*\)$/.exec(value)
        if (base.relative && value.endsWith('%')) sizeHints.relative = true
        if (sum && base[axis] != null) {
          if (base.relative) useViewport()
          const result = px(sum[1], 0, base[axis]) + (sum[2] === '-' ? -1 : 1) * px(sum[3])
          props[axis] = Math.max(0, result) + 'px'
        }
        const length = px(props[axis], NaN, base[axis])
        if (Number.isFinite(length)) sizeHints[axis] = length
      }
      definite.set(props, sizeHints)
      return props
    }
    // Percentages passed through to Taffy stay responsive. Only lengths resolved
    // here and changes to active media queries require a new styled tree.
    function reusable(w: number, h: number, nextVersion: number) {
      if (dependent || version !== nextVersion) return false
      for (const query of queries) if (media(query, w, h) !== active.has(query)) return false
      return true
    }
    return Object.assign(style, { reusable })
  }
}

export function px(value: string | undefined, fallback = 0, relative?: number) {
  if (!value) return fallback
  const unit = /^(-?(?:\d*\.)?\d+)(px|rem|%)?$/.exec(value)
  if (!unit || (!unit[2] && value !== '0')) return fallback
  const n = Number(unit[1])
  const amount = unit[2] === 'rem' ? n * 16
    : unit[2] === '%' ? (relative === undefined ? fallback : relative * n / 100) : n
  return Math.max(-16384, Math.min(amount, 16384))
}
