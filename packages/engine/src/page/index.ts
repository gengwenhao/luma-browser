import type { CreateDocument, Element, PageDocument } from '../dom/index.ts'
import type { NetworkDocument } from '../network/index.ts'
import type { CreateRenderer, Frame, ImageFiles } from '../render/index.ts'
import type { ConsoleSink, CreateRuntime, Trace } from '../runtime/index.ts'

export { createPage } from './page.ts'

export interface PageServices {
  readonly createDocument: CreateDocument
  readonly createRuntime: CreateRuntime
  readonly createRenderer: CreateRenderer
  readonly trace?: Trace
  readonly onConsole?: ConsoleSink
}

export interface PageOptions {
  height?: number
  images?: ImageFiles
  loader?: NetworkDocument
  startedAt?: number
  session?: object
}

export type CreatePage = (services: PageServices, html: string, width: number, options: PageOptions) => Promise<Page>
export type Navigation = { address: string; replace: boolean }

export type KeyboardModifiers = { ctrlKey?: boolean; altKey?: boolean; shiftKey?: boolean; metaKey?: boolean; repeat?: boolean }

export interface Page {
  readonly doc: PageDocument
  readonly source: string
  readonly messages: readonly { level: string; message: string }[]
  clearConsole(): void
  evaluate(source: string): Promise<void>
  readonly errors: readonly string[]
  readonly address: string | undefined
  readonly frame: Frame
  readonly scrollY?: number
  readonly frameCount: number
  whenPainted(): Promise<void>
  onUpdate?: () => void
  onScroll?: (y: number) => void
  onNavigate?: (navigation: Navigation) => void
  readonly historyEntries: readonly string[]
  onHistory?: (url: string, replace: boolean, delta?: number) => void
  onTraverse?: (delta: number) => void
  traverse(delta: number): boolean
  takeErrors(): string[]
  takeNavigation(): Navigation | undefined
  setFragment(hash: string): void
  setScroll?(y: number): void
  wheel?(x: number, y: number, dx: number, dy: number): boolean
  resize(width: number, height?: number): void
  searchURL?(id: number): URL | undefined
  input(id: number, value: string, inputType?: string, data?: string | null): void
  key(id: number, type: 'keydown' | 'keyup', key: string, options?: KeyboardModifiers): boolean
  submit(id: number, fromButton: boolean): boolean
  hitTest(x: number, y: number): Element | undefined
  pointerDown(x: number, y: number): void
  pointerUp(x: number, y: number): Element | undefined
  close(): void
}
