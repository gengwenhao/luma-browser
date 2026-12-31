import { checked, isCheckable, optionSelected, type Element } from './element.ts'

type Matcher = (node: Element) => boolean

function simple(token: string): Matcher | undefined {
  if (token === '*') return () => true
  if (token === ':root') return node => !node.parent
  if (token === ':empty') return node => !node.children.length
  if (token === ':checked') return node => node.tag === 'option' ? optionSelected(node) : isCheckable(node) && checked(node)
  if (token === ':disabled') return node => 'disabled' in node.attrs
  if (token === ':first-child' || token === ':last-child') {
    return node => {
      const peers = node.parent?.children.filter(item => typeof item !== 'string')
      return peers?.at(token === ':first-child' ? 0 : -1) === node
    }
  }
  if (token.startsWith(':not(')) {
    const tests = token.slice(5, -1).split(',').map(item => simple(item.trim()))
    if (tests.some(test => !test)) return
    return node => !tests.some(test => test!(node))
  }
  if (token[0] === '[') {
    const attr = /^\[([\w-]+)(?:=["']?([\w-]+)["']?)?\]$/.exec(token)
    if (!attr) return
    const name = attr[1]!
    return node => Object.hasOwn(node.attrs, name) && (attr[2] === undefined || node.attrs[name] === attr[2])
  }
  if (token[0] === '#') return node => node.attrs.id === token.slice(1)
  if (token[0] === '.') return node => node.attrs.class?.split(/\s+/).includes(token.slice(1)) ?? false
  if (/^[\w-]+$/.test(token)) return node => node.tag === token.toLowerCase()
}

// Match the rightmost compound first, then walk up for child and descendant combinators.
export function selector(source: string) {
  if (!source || source.length > 200) return
  const groups = source.trim().replace(/\s*>\s*/g, '>').split(/(>|\s+)/)
  if (groups.length > 15) return
  let priority = 0
  let key = '*'
  const parts: { tests: Matcher[]; direct: boolean }[] = []
  for (let i = 0; i < groups.length; i += 2) {
    const part = groups[i]!
    const tokens = part.match(/:not\([^()]+\)|:[\w-]+|\[[^\]]+\]|\*|[.#]?[\w-]+/g)
    if (!tokens || tokens.join('') !== part) return
    // Index a rule by a required token in the rightmost compound only.
    if (i === groups.length - 1) {
      key = tokens.find(t => t.startsWith('#')) ?? tokens.find(t => t.startsWith('.'))
        ?? tokens.find(t => /^[\w-]+$/.test(t))?.toLowerCase() ?? '*'
    }
    const tests: Matcher[] = []
    for (const token of tokens) {
      const test = simple(token)
      if (!test) return
      tests.push(test)
      priority += token === '*' ? 0 : token[0] === '#' ? 10000 : /^[.:\[]/.test(token) ? 100 : 1
    }
    parts.push({ tests, direct: groups[i - 1] === '>' })
  }
  function matches(node: Element) {
    let budget = 512
    function match(at: Element, index: number): boolean {
      if (--budget < 0) return false
      const { tests, direct } = parts[index]!
      if (!tests.every(test => test(at))) return false
      if (!index) return true
      for (let parent = at.parent; parent; parent = parent.parent) {
        if (match(parent, index - 1)) return true
        if (direct || budget <= 0) break
      }
      return false
    }
    return match(node, parts.length - 1)
  }
  return { key, priority, matches }
}
