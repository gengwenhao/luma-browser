import postcss from 'postcss'
import type { Element } from '../dom/index.ts'
import { words, type Props } from './style.ts'

export function counterText(value: number, type = 'decimal') {
  if (type === 'none') return ''
  if (type === 'disc') return '•'
  if (type === 'circle') return '◦'
  if (type === 'square') return '▪'
  if (type === 'decimal-leading-zero' && Math.abs(value) < 10) return (value < 0 ? '-0' : '0') + Math.abs(value)
  if (value > 0 && /^(?:upper|lower)-(?:alpha|latin)$/.test(type)) {
    let letters = ''
    const first = type.startsWith('upper') ? 65 : 97
    for (let i = value; i > 0; i = Math.floor((i - 1) / 26)) letters = String.fromCharCode(first + (i - 1) % 26) + letters
    return letters
  }
  if (value > 0 && value < 4000 && /^(?:upper|lower)-roman$/.test(type)) {
    const digits = ['M', 'CM', 'D', 'CD', 'C', 'XC', 'L', 'XL', 'X', 'IX', 'V', 'IV', 'I']
    let roman = ''
    for (const [i, n] of [1000, 900, 500, 400, 100, 90, 50, 40, 10, 9, 5, 4, 1].entries()) {
      roman += digits[i]!.repeat(Math.floor(value / n))
      value %= n
    }
    return type === 'upper-roman' ? roman : roman.toLowerCase()
  }
  return String(value)
}

// CSS Lists §4.3. Siblings share a scope. A reset shadows an ancestor;
// increments update the nearest existing instance, even in descendants.
export class Counters {
  private scopes: Map<string, number>[] = []
  private depth = 0
  revision = 0

  enter() { this.depth++ }
  leave() {
    if (this.scopes.length > this.depth) this.scopes.length = this.depth
    this.depth--
  }
  private current() {
    return this.scopes[this.depth] ??= new Map()
  }
  private nearest(name: string) {
    for (let i = this.scopes.length - 1; i >= 0; i--) if (this.scopes[i]?.has(name)) return this.scopes[i]!
    return this.current()
  }
  apply(css: Props) {
    if (css['counter-reset']) this.update(css['counter-reset'], 'reset')
    if (css['counter-increment']) this.update(css['counter-increment'], 'increment')
    if (css['counter-set']) this.update(css['counter-set'], 'set')
  }
  private update(value: string, mode: 'reset' | 'increment' | 'set') {
    if (value === 'none') return
    const parts = words(value)
    for (let i = 0; i < parts.length; i++) {
      const name = parts[i]!
      if (!/^[-_\p{L}][-\w\p{L}]*$/u.test(name)) return
      const amount = /^[+-]?\d+$/.test(parts[i + 1] ?? '') ? Number(parts[++i]) : mode === 'increment' ? 1 : 0
      const scope = mode === 'reset' ? this.current() : this.nearest(name)
      const next = mode === 'increment' ? (scope.get(name) ?? 0) + amount : amount
      scope.set(name, Math.min(2147483647, Math.max(-2147483648, next)))
      this.revision++
    }
  }
  read(name: string, type?: string, separator?: string) {
    this.revision++
    const scope = this.nearest(name)
    if (!scope.has(name)) scope.set(name, 0)
    if (separator == null) return counterText(scope.get(name)!, type)
    return this.scopes.flatMap(s => s.has(name) ? [counterText(s.get(name)!, type)] : []).join(separator)
  }
}

// CSS Syntax §4.3.7. A whitespace character after a hex escape terminates it.
function literal(value: string) {
  const text = /^(["'])(.*)\1$/s.exec(value)?.[2]
  return text?.replace(/\\(?:([a-f\d]{1,6})[ \t\r\n\f]?|(\r\n|[\r\n\f])|(.))/gi, (_, hex, newline, char) => {
    if (!hex) return newline ? '' : char
    const code = parseInt(hex, 16)
    return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '\ufffd' : String.fromCodePoint(code)
  })
}

export function generatedText(content: string, node: Element, counters?: Counters) {
  let text = ''
  for (const part of words(content)) {
    if (part === '/') break // Alternative text is not part of the painted string.
    const attr = /^attr\(([\w-]+)\)$/i.exec(part)
    const counter = /^counter(s?)\((.+)\)$/i.exec(part)
    if (attr) text += node.attrs[attr[1]!] ?? ''
    else if (counter) {
      const [name, second, third] = postcss.list.comma(counter[2]!)
      const separator = counter[1] && second ? literal(second) : undefined
      if (!name || counter[1] && separator == null) return
      text += counters?.read(name, counter[1] ? third : second, separator) ?? '0'
    } else {
      const value = literal(part)
      if (value == null) return
      text += value
    }
  }
  return text
}
