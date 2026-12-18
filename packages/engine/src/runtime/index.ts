import type { PageDocument } from '../dom/index.ts'

export interface RuntimeHost {
  readonly userAgent: string
  readonly startedAt: number
  timer(id: number, delay: number): boolean
  history(url: string, replace: boolean): void
  address(): string
  navigate(url: string, replace: boolean): void
  reload(): void
}

// Each call drains its microtasks before returning. A true result cancels the default action.
export interface ScriptRuntime {
  readonly stopped: boolean
  evaluate(source: string): void
  dispatch(id: number, type: string): boolean
  dispose(): void
}

export type CreateRuntime = (doc: PageDocument, host: RuntimeHost) => Promise<ScriptRuntime>

export const createRuntime: CreateRuntime = async (doc, host) => {
  const { startQuickJS } = await import('./quickjs.ts')
  return startQuickJS(doc, host)
}
