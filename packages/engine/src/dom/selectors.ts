import { checked, customName, isCheckable, optionSelected, type Element } from './element.ts'

type Matcher = (node: Element) => boolean
type SiblingTest = (node: Element, siblings?: Element['children']) => boolean

function siblingSelector(token: string): SiblingTest | undefined {
  const match = /^:(first|last|only|nth|nth-last)-(child|of-type)(?:\(([^()]+)\))?$/.exec(token)
  if (!match) return
  const [, kind, group, expression] = match
  if (kind!.startsWith('nth') !== !!expression) return
  const formula = expression === 'even' ? '2n' : expression === 'odd' ? '2n+1' : expression ?? '1'
  const series = /^([+-]?\d*)n([+-]\d+)?$/.exec(formula)
  if (!series && !/^[+-]?\d+$/.test(formula)) return
  const coefficient = series?.[1] ?? '0'
  const step = coefficient === '-' ? -1 : coefficient === '+' || !coefficient ? 1 : Number(coefficient)
  const start = Number(series ? series[2] ?? 0 : formula)
  const reverse = kind === 'last' || kind === 'nth-last'
  return (node, children = node.parent?.children ?? [node]) => {
    let index = 0
    for (let i = 0; i < children.length; i++) {
      const child = children[reverse ? children.length - 1 - i : i]!
      if (typeof child === 'string' || group === 'of-type' && (child.tag !== node.tag || child.namespace !== node.namespace)) continue
      index++
      if (kind === 'only') {
        if (index > 1) return false
      } else if (child === node) {
        if (!step) return index === start
        const n = (index - start) / step
        return n >= 0 && Number.isInteger(n)
      }
    }
    return kind === 'only' && index === 1
  }
}

function simple(token: string, positions?: Map<string, SiblingTest>): Matcher | undefined {
  if (token === '*') return () => true
  if (token === ':root') return node => !node.parent
  if (token === ':empty') return node => !node.children.length
  if (token === ':focus') return node => !!node.focused
  if (token === ':defined') return node => !!node.defined || node.namespace !== 'http://www.w3.org/1999/xhtml' || !customName(node.tag)
  if (token === ':checked') return node => node.tag === 'option' ? optionSelected(node) : isCheckable(node) && checked(node)
  if (token === ':disabled') return node => 'disabled' in node.attrs
  if (token[0] === ':') {
    const test = siblingSelector(token)
    if (test) positions?.set(token, test)
    return test
  }
  if (token[0] === '[') {
    const attr = /^\[\s*([\w-]+)(?:\s*([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([\w-]+))(?:\s+([is]))?)?\s*\]$/i.exec(token)
    if (!attr) return
    const name = attr[1]!, operator = attr[2]
    const fold = (value: string) => attr[6]?.toLowerCase() === 'i' ? value.replace(/[A-Z]/g, c => c.toLowerCase()) : value
    const part = fold(attr[3] ?? attr[4] ?? attr[5] ?? '')
    return node => {
      const key = node.namespace === 'http://www.w3.org/1999/xhtml' ? name.toLowerCase() : name
      if (!Object.hasOwn(node.attrs, key)) return false
      if (!operator) return true
      const value = fold(node.attrs[key]!)
      if (operator === '=') return value === part
      if (operator === '|=') return value === part || value.startsWith(part + '-')
      if (!part) return false
      if (operator === '~=') return value.split(/[\t\n\f\r ]+/).includes(part)
      if (operator === '^=') return value.startsWith(part)
      if (operator === '$=') return value.endsWith(part)
      return value.includes(part)
    }
  }
  if (token[0] === '#') return node => node.attrs.id === token.slice(1)
  if (token[0] === '.') return node => node.attrs.class?.split(/[\t\n\f\r ]+/).includes(token.slice(1)) ?? false
  if (/^[\w-]+$/.test(token)) return node => node.tag === token.toLowerCase()
}

// Match from right to left. A stylesheet also tracks which compounds can
// change when an earlier sibling changes, even if no rule matched previously.
export function selector(source: string, positions?: Map<string, SiblingTest>, peers?: Map<string, Matcher[]>): { key: string; priority: number; matches: Matcher } | undefined {
  if (!source || source.length > 200) return
  const query = source.trim().replace(/:nth-[\w-]+\([^()]+\)/g, rule => rule.replace(/\s+/g, ''))
  // Combinators inside quoted attribute values belong to the value.
  const groups = query.match(/(?:\[[^\]]+\]|:[\w-]+\((?:[^()]|\([^()]*\))*\)|[^\s>+~\[])+|\s*[>+~]\s*|\s+/g)
  if (!groups || groups.join('') !== query || groups.length > 15 || groups.length % 2 === 0) return
  let priority = 0
  let key = '*'
  const parts: { tests: Matcher[]; relation: string }[] = []
  for (let i = 0; i < groups.length; i += 2) {
    const part = groups[i]!
    const tokens = part.match(/:[\w-]+(?:\((?:[^()]|\([^()]*\))*\))?|\[[^\]]+\]|\*|[.#]?[\w-]+/g)
    if (!tokens || tokens.join('') !== part) return
    const relation = groups[i - 1]?.trim() ?? ''
    key = tokens.find(t => t.startsWith('#')) ?? tokens.find(t => t.startsWith('.'))
      ?? tokens.find(t => /^[\w-]+$/.test(t))?.toLowerCase() ?? '*'
    const tests: Matcher[] = []
    for (const token of tokens) {
      // Inside a stylesheet the shadow root stands in for its host. Ordinary
      // ancestor combinators still stop at the boundary.
      const host = positions && /^:host(?:\((.+)\))?$/.exec(token)
      if (host) {
        const condition = host[1] && selector(host[1])
        if (host[1] && !condition) return
        tests.push(node => !!node.host && (!condition || condition.matches(node.host)))
        priority += 100 + (condition ? condition.priority : 0)
        continue
      }
      const list = /^:(not|is|where)\((.+)\)$/.exec(token)
      if (list) {
        // :where() adds no specificity. :is() and :not() take the most
        // specific alternative, independently of which one matches.
        const entries = list[2]!.split(',')
        const rules = entries.map(entry => selector(entry, positions, peers)).filter(rule => rule !== undefined)
        const negate = list[1] === 'not'
        if (!rules.length || negate && rules.length !== entries.length) return
        if (list[1] !== 'where') priority += Math.max(...rules.map(rule => rule.priority))
        if (!negate && key === '*' && i === groups.length - 1 && rules.length === 1) key = rules[0]!.key
        tests.push(node => rules.some(rule => rule.matches(node)) !== negate)
        continue
      }
      const test = simple(token, positions)
      if (!test) return
      tests.push(test)
      priority += token === '*' ? 0 : token[0] === '#' ? 10000 : /^[.:\[]/.test(token) ? 100 : 1
    }
    parts.push({ tests, relation })
    if (peers && (relation === '+' || relation === '~')) {
      // In ".open + article a", it is the article whose sibling relationship
      // can change, even when no declaration targets the article directly.
      const checks = peers.get(key) ?? []
      checks.push(node => matchAt(node, i / 2))
      peers.set(key, checks)
    }
  }
  function matchAt(node: Element, start: number) {
    let budget = 512
    function match(at: Element, index: number): boolean {
      if (--budget < 0) return false
      const { tests, relation } = parts[index]!
      if (!tests.every(test => test(at))) return false
      if (!index) return true
      if (relation === '+' || relation === '~') {
        const siblings = at.parent?.children
        if (!siblings) return false
        for (let i = siblings.indexOf(at) - 1; i >= 0 && budget > 0; i--) {
          const previous = siblings[i]!
          if (typeof previous === 'string' || previous.tag.startsWith('#')) continue
          if (match(previous, index - 1)) return true
          if (relation === '+') break
        }
        return false
      }
      for (let parent = at.parent; parent; parent = parent.parent) {
        if (match(parent, index - 1)) return true
        if (relation === '>' || budget <= 0) break
      }
      return false
    }
    return match(node, start)
  }
  return { key, priority, matches: node => matchAt(node, parts.length - 1) }
}
