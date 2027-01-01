import type { PageDocument } from '../dom/index.ts'

export interface TraceStep {
  phase: 'task' | 'callback' | 'microtasks' | 'write' | 'layout' | 'commit' | 'request' | 'console' | 'close'
  event?: string
  node?: number
  count?: number
  revision?: number
}

export type Trace = (step: TraceStep) => void
export type ConsoleSink = (level: string, message: string) => void

export interface RuntimeHost {
  readonly userAgent: string
  readonly startedAt: number
  readonly modules?: ReadonlyMap<string, string>
  readonly inlineModules?: ReadonlySet<string>
  readonly redirectCount?: number
  readonly responseStart?: number
  readonly timings?: [string, string, number, number][]
  readonly responseEnd?: number
  database?: { profile: object; origin: string; signal: AbortSignal; deliver(id: number, payload: string): boolean }
  storage(local: boolean, operation: string, key: string, value: string): string | null
  cookie?(address: string, line?: string): string
  cookies?(address: string): object[]
  readonly trace?: Trace
  readonly onConsole?: ConsoleSink
  report(error: unknown, diagnostic?: boolean): void
  listen(id: number, enabled: boolean, pointer: boolean, wheel?: boolean): void
  observe(enabled: boolean): void
  queueIntersections(): void
  measure(id: number, kind: string): string
  canvas?(id: number, op: string, payload: string, source: number, data?: Uint8Array): string | Uint8ClampedArray
  image(id: number): void
  loadScript(id: number): boolean
  javaScriptType(value: string): boolean
  createFont(family: string, src: string, weight: string, style: string, unicodeRange: string): number
  attachFont(id: number, enabled: boolean): void
  loadFont(id: number): void
  loadModule(id: number, base: string, name: string): void
  request(id: number, url: string, method: string, redirect: string, headers?: string, body?: Uint8Array<ArrayBuffer>, include?: boolean): void
  animation(id: number, cancel: boolean): boolean
  timer(id: number, delay: number): boolean
  history(url: string, replace: boolean): void
  historyLength(): number
  historyState(): number
  go(delta: number): void
  address(): string
  navigate(url: string, replace: boolean): void
  reload(): void
  scroll(y: number, x: number, relative: boolean, behavior: string): void
  scrollElement(id: number, x: number, y: number, relative: boolean, behavior: string): void
}

// Each call drains its microtasks before returning. A true result cancels the default action.
export interface ScriptRuntime {
  readonly stopped: boolean
  evaluate(source: string, mode?: 'global' | 'module', entry?: { id: number; module?: string; url?: string }): void
  evaluateCommand?(source: string): string
  paintTiming?(content: boolean): void
  dispatch(id: number, type: string, payload?: string, bytes?: Uint8Array): boolean
  dispose(): void
}

export type CreateRuntime = (doc: PageDocument, host: RuntimeHost) => Promise<ScriptRuntime>

export const createRuntime: CreateRuntime = async (doc, host) => {
  const { startQuickJS } = await import('./quickjs.ts')
  return startQuickJS(doc, host)
}
