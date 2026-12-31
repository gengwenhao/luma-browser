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
  readonly trace?: Trace
  readonly onConsole?: ConsoleSink
  report(error: unknown): void
  listen(id: number, enabled: boolean): void
  observe(enabled: boolean): void
  measure(id: number, kind: string): string
  request(id: number, url: string, method: string): void
  animation(id: number, cancel: boolean): boolean
  timer(id: number, delay: number): boolean
  history(url: string, replace: boolean): void
  address(): string
  navigate(url: string, replace: boolean): void
  reload(): void
}

// Each call drains its microtasks before returning. A true result cancels the default action.
export interface ScriptRuntime {
  readonly stopped: boolean
  evaluate(source: string, mode?: 'global' | 'module'): void
  evaluateCommand?(source: string): string
  dispatch(id: number, type: string, payload?: string): boolean
  dispose(): void
}

export type CreateRuntime = (doc: PageDocument, host: RuntimeHost) => Promise<ScriptRuntime>

export const createRuntime: CreateRuntime = async (doc, host) => {
  const { startQuickJS } = await import('./quickjs.ts')
  return startQuickJS(doc, host)
}
