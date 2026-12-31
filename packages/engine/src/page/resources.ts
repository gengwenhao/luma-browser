import { textOf, type PageDocument } from '../dom/index.ts'
import { imageSource } from './images.ts'
import { webURL, type NetworkDocument } from '../network/index.ts'

type Script = { id: number; module: boolean; src?: string; source: Promise<string> }

// QuickJS resolves modules synchronously. Discover static imports first and expose only
// this page's fetched sources to it. Cycles and shared chunks have one entry per URL.
export async function collectModules(loader: NetworkDocument, roots: Map<string, string>, preloads: string[], stop?: AbortSignal, entry?: string) {
  const { init, parse, ImportType } = await import('es-module-lexer')
  await init
  const origin = new URL(loader.address).origin
  const seen = new Set(roots.keys())
  async function load(specifier: string, base: string) {
    if (stop?.aborted || seen.size >= 144) return
    let target: URL
    try { target = webURL(specifier, base) } catch { return }
    if (target.origin !== origin || seen.has(target.href)) return
    seen.add(target.href)
    const source = await loader.text(target.href, 'script', stop)
    if (!source) return
    roots.set(target.href, source)
    await visit(source, target.href)
  }
  async function visit(source: string, base: string) {
    let imports
    try { [imports] = parse(source) } catch { return } // The VM reports syntax errors.
    const pending = []
    for (const { n, t } of imports) {
      if (seen.size >= 144) break
      if (t === ImportType.Static && n && /^(?:\.{0,2}\/|https?:)/i.test(n)) pending.push(load(n, base))
    }
    await Promise.all(pending)
  }
  // A late import only visits its new subgraph. Existing dependencies are already linked.
  if (entry) await visit(roots.get(entry)!, entry)
  else if (!stop) await Promise.all([...roots].map(([url, source]) => visit(source, url)))
  await Promise.all(preloads.slice(0, 32).map(src => load(src, loader.address)))
}

// Discover once. Requests can finish in any order, but the cascade and script order cannot.
export async function collectResources(doc: PageDocument, loader?: NetworkDocument, width = 1024) {
  const images = new Set<string>()
  const styles: Promise<string>[] = []
  const bases: string[] = []
  const scripts: Script[] = []
  const deferred: Script[] = []
  const preloads: string[] = []
  const moduleURLs = new Set<string>()
  for (const node of doc.elements()) {
    const { tag, attrs } = node
    if (tag === 'img') {
      const src = imageSource(node, width)
      if (src) images.add(src)
      if (attrs.srcset) node.picture = { src, width: 0, height: 0, complete: false }
    }
    if (tag === 'video' && attrs.poster) images.add(attrs.poster)
    if (tag === 'style') {
      bases.push(loader?.address ?? '')
      styles.push(Promise.resolve(textOf(node)))
    }
    if (tag === 'link' && attrs.href && loader && !('disabled' in attrs) && attrs.media !== 'print') {
      const rel = attrs.rel?.toLowerCase().split(/\s+/)
      if (rel?.includes('stylesheet')) {
        bases.push(attrs.href)
        styles.push(loader.text(attrs.href, 'style').then(css => node.linkedStyle = css))
      }
      if (rel?.includes('modulepreload')) preloads.push(attrs.href)
    }
    const type = (attrs.type ?? '').trim().toLowerCase()
    if (tag !== 'script' || !['', 'text/javascript', 'application/javascript', 'module'].includes(type)) continue
    const module = type === 'module'
    if ((!module && 'nomodule' in attrs) || scripts.length + deferred.length >= 96) continue
    if ('src' in attrs && (!loader || !attrs.src)) continue
    if (attrs.src && loader) {
      let url
      try { url = webURL(attrs.src, loader.address) } catch { continue }
      if (url.origin !== new URL(loader.address).origin) continue
      if (module && moduleURLs.has(url.href)) continue
      if (module) moduleURLs.add(url.href)
    }
    const queue = module || (attrs.src && 'defer' in attrs) ? deferred : scripts
    const source = attrs.src && loader ? loader.text(attrs.src, 'script') : Promise.resolve(textOf(node))
    queue.push({ id: node.nodeId, module, src: attrs.src, source })
  }
  const ordered = [...scripts, ...deferred]
  const [css, js, pictures] = await Promise.all([
    Promise.all(styles), Promise.all(ordered.map(script => script.source)), loader?.pictures([...images]),
  ])
  const modules = new Map<string, string>()
  const inlineModules = new Set<string>()
  const entries: { module?: string; id: number; url?: string }[] = []
  js.forEach((source, index) => {
    if (!source) return
    const { id, module, src } = ordered[index]!
    let url
    if (module) {
      const base = loader?.address ?? 'about:blank'
      url = src ? new URL(src, base).href : base.split('#')[0] + '#inline-' + id
      if (!src) inlineModules.add(url)
      if (modules.has(url)) return
      modules.set(url, source)
    }
    entries.push({ id, module: url, url: src && loader ? new URL(src, loader.address).href : loader?.address })
    doc.scripts.push(source)
  })
  if (loader && modules.size) await collectModules(loader, modules, preloads)
  loader?.signal.throwIfAborted()
  return { pictures, styleBases: bases.filter((_, i) => css[i]), entries, modules, inlineModules }
}
