import type { Element } from './element.ts'

export { createDocument } from './document.ts'
export { createJsdomDocument, createDeclaration } from './jsdom.ts'
export { attributes, canAttachShadow, checked, control, controlKind, customName, isCheckable, lazyImage, slotAssignments, textOf, selectOptions, selectedOptions, optionSelected, optionDisabled, optionText, type Element } from './element.ts'
export { styleSources } from './tree.ts'
export { selector } from './selectors.ts'

export type CreateDocument = (html: string) => PageDocument

// All modules see the same nodes. A visible mutation increments revision synchronously.
export interface PageDocument {
  dispose?(): void
  readonly body: Element
  readonly documentElement: Element
  readonly compatMode?: string
  readonly styles: string[]
  readonly scripts: string[]
  stageScripts?(ids: number[]): (id: number) => number[][]
  readonly needsCollection?: boolean
  collect?(handles: number[]): void
  readonly declarativeRoots?: [number, number, string][]
  title: string
  revision: number
  invalidateLayout?(node: Element): void
  elements(): Iterable<Element>
  node(id: number): Element
  getElementById(id: string): Element | null
  matches(node: Element, query: string): boolean
  querySelector(query: string, scope?: Element): Element | null
  querySelectorAll(query: string, scope?: Element): Element[]
  parseHTML(markup: string): Element
  createElement(name: string, namespace?: string, prefix?: string): Element
  createData(tag: '#text' | '#comment' | '#document-fragment', data: string, xmlName?: string): Element
  childNodes(node: Element): Element[]
  remove(node: Element): void
  templateContent(node: Element): Element
  setHTML(node: Element, markup: string): void
  clone(node: Element, deep: boolean): Element
  insert(parent: Element, child: Element | string, before?: Element): void
  change(id: number, name: string, value: string, namespace?: string | null): void
  setText(id: number, value: string): void
  inlineStyle?(id: number, property: string): string
  formOwner(id: number): Element | undefined
  hasForm(id: number): boolean
  submission(id: number, base: string): { url: URL; body?: URLSearchParams } | undefined
  formURL(id: number, base: string): URL | undefined
}
