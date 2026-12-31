import type { AgentMode } from './identity.ts'

export { FileResponse, loadDocument } from './fetch.ts'
export { desktopUserAgent, userAgents, type AgentMode } from './identity.ts'
export { InsecureRedirect, redirectURL, typedURL, webURL } from './url.ts'

export type Transport = (url: URL, init: RequestInit) => Promise<Response>
export interface NavigationOptions {
  source?: string
  body?: URLSearchParams
  download?: 'auto' | 'save'
  send?: Transport
}

export type LoadDocument = (url: string, cancel: AbortSignal, mode?: AgentMode,
  options?: NavigationOptions) => Promise<NetworkDocument>

export type PageMethod = 'GET' | 'HEAD' | 'POST'

export interface PageResponse {
  url: string
  status: number
  statusText: string
  headers: [string, string][]
  body: string | Uint8Array | null
  redirected?: boolean
  type?: 'basic' | 'opaqueredirect'
}

// Resource URLs are relative to the final document URL. The loader owns the origin policy.
export interface NetworkDocument {
  readonly html: string
  readonly address: string
  readonly userAgent: string
  readonly signal: AbortSignal
  readonly redirectCount?: number
  readonly responseStart?: number
  readonly responseEnd?: number
  cookie?(address: string, line?: string): string
  cookies?(address: string): object[]
  request?(url: URL, method: PageMethod, signal: AbortSignal, redirect?: RequestRedirect, headers?: Headers,
    body?: Uint8Array<ArrayBuffer>): Promise<PageResponse>
  text(src: string, kind: 'style' | 'script' | 'opensearch', stop?: AbortSignal): Promise<string>
  artwork?(src: string, kind: 'image' | 'font', stop?: AbortSignal): Promise<Buffer | undefined>
  pictures(sources: string[]): Promise<ReadonlyMap<string, Buffer>>
}
