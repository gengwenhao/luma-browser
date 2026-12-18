import type { AgentMode } from './identity.ts'

export { loadDocument } from './fetch.ts'
export { desktopUserAgent, userAgents, type AgentMode } from './identity.ts'
export { InsecureRedirect, redirectURL, typedURL, webURL } from './url.ts'

export type LoadDocument = (url: string, cancel: AbortSignal, mode?: AgentMode) => Promise<NetworkDocument>

// Resource URLs are relative to the final document URL. The loader owns the origin policy.
export interface NetworkDocument {
  readonly html: string
  readonly address: string
  readonly userAgent: string
  readonly signal: AbortSignal
  text(src: string, kind: 'style' | 'script' | 'opensearch'): Promise<string>
  artwork?(src: string, kind: 'image' | 'font'): Promise<Buffer | undefined>
  pictures(sources: string[]): Promise<ReadonlyMap<string, Buffer>>
}
