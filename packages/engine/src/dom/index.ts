import type { Element } from './element.ts'

export { createDocument } from './document.ts'
export { createJsdomDocument } from './jsdom.ts'
export { control, textOf, type Element } from './element.ts'
export { selector } from './selectors.ts'

export type CreateDocument = (html: string) => PageDocument

// All modules see the same nodes. A visible mutation increments revision synchronously.
export interface PageDocument {
  dispose?(): void
  readonly body: Element
  readonly documentElement: Element
  readonly styles: string[]
  readonly scripts: string[]
  title: string
  revision: number
  elements(): Iterable<Element>
  node(id: number): Element
  getElementById(id: string): Element | null
  querySelector(query: string, scope?: Element): Element | null
  querySelectorAll(query: string, scope?: Element): Element[]
  createElement(name: string): Element
  clone(node: Element, deep: boolean): Element
  insert(parent: Element, child: Element | string, before?: Element): void
  change(id: number, name: string, value: string): void
  setText(id: number, value: string): void
  inlineStyle?(id: number, property: string): string
  hasForm(id: number): boolean
  submission(id: number, base: string): { url: URL; body?: URLSearchParams } | undefined
  formURL(id: number, base: string): URL | undefined
}
