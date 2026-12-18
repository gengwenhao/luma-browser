import { createDocument } from './dom/index.ts'
import { loadDocument, redirectURL, type AgentMode, type LoadDocument } from './network/index.ts'
import { createPage, type CreatePage, type Page, type PageOptions, type PageServices } from './page/index.ts'
import { createRenderer } from './render/index.ts'
import { createRuntime } from './runtime/index.ts'

export { control, textOf, type CreateDocument, type Element, type PageDocument } from './dom/index.ts'
export {
  desktopUserAgent, InsecureRedirect, redirectURL, typedURL, userAgents, webURL,
  type AgentMode, type LoadDocument, type NetworkDocument,
} from './network/index.ts'
export type { CreatePage, Navigation, Page, PageOptions, PageServices } from './page/index.ts'
export {
  contains, drawTextField, font, paint, rasterize,
  type Artwork, type Box, type CreateRenderer, type Drawing, type Frame, type ImageFiles, type Rect, type Renderer, type Selection,
} from './render/index.ts'
export type { CreateRuntime, RuntimeHost, ScriptRuntime } from './runtime/index.ts'

export interface EngineModules extends PageServices {
  readonly loadDocument: LoadDocument
  readonly createPage: CreatePage
}

export interface Engine {
  openPage(html: string, width: number, options?: PageOptions): Promise<Page>
  openURL(url: string, width: number, height: number, cancel: AbortSignal, mode?: AgentMode): Promise<Page>
}

export const defaultModules: EngineModules = Object.freeze({
  loadDocument, createDocument, createRuntime, createRenderer, createPage,
})

// Resolve factories once per engine. Documents, runtimes and timers belong to individual pages.
export function createEngine(overrides: Partial<EngineModules> = {}): Engine {
  const {
    loadDocument: load = defaultModules.loadDocument,
    createPage: buildPage = defaultModules.createPage,
    createDocument = defaultModules.createDocument,
    createRuntime = defaultModules.createRuntime,
    createRenderer = defaultModules.createRenderer,
  } = overrides
  const services: PageServices = Object.freeze({ createDocument, createRuntime, createRenderer })

  function openPage(html: string, width: number, options: PageOptions = {}) {
    return buildPage(services, html, width, options)
  }

  async function openURL(url: string, width: number, height: number, cancel: AbortSignal, mode?: AgentMode) {
    for (let hop = 0; hop <= 5; hop++) {
      cancel.throwIfAborted()
      const startedAt = performance.now()
      const loader = await load(url, cancel, mode)
      const page = await openPage(loader.html, width, { height, loader, startedAt })
      const next = page.takeNavigation()
      if (!next) return page
      const base = page.address ?? loader.address
      page.close()
      url = redirectURL(next.address, base).href
    }
    throw new Error('Too many script redirects')
  }

  return { openPage, openURL }
}

export const defaultEngine: Engine = Object.freeze(createEngine())
export const { openPage, openURL } = defaultEngine
