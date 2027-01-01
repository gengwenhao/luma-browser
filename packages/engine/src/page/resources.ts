import { lazyImage, textOf, type Element, type PageDocument } from '../dom/index.ts'
import { imageSource } from './images.ts'
import { javaScriptType, publicAsset, webURL, type NetworkDocument } from '../network/index.ts'

type Script = { id: number; module: boolean; src?: string; source: Promise<string> }

// Modules use CORS by default. For classic scripts the embedding application
// or the tag must opt in. Never downgrade integrity or credential requirements.
export function scriptKind(node: Element, url: URL, loader: NetworkDocument) {
  const base = new URL(loader.address)
  if (url.origin === base.origin) return 'script'
  const { crossorigin, integrity, type } = node.attrs
  const module = node.tag === 'link' || type?.trim().toLowerCase() === 'module'
  const anonymous = crossorigin === '' || crossorigin?.toLowerCase() === 'anonymous' ||
    crossorigin == null && (module || loader.allowAnonymousScripts)
  if (anonymous && !integrity && publicAsset(url, base)) return 'cors-script'
}

// QuickJS resolves modules synchronously. Discover static imports first and expose only
// this page's fetched sources to it. Cycles and shared chunks have one entry per URL.
export async function collectModules(loader: NetworkDocument, roots: Map<string, string>, preloads: string[], stop?: AbortSignal, entry?: string) {
  const { init, parse, ImportType } = await import('es-module-lexer')
  await init
  const documentURL = new URL(loader.address)
  const seen = new Set(roots.keys())
  async function load(specifier: string, base: string) {
    if (stop?.aborted || seen.size >= 144) return
    let target: URL
    try { target = webURL(specifier, base) } catch { return }
    const same = target.origin === documentURL.origin
    if (seen.has(target.href) || !same && !publicAsset(target, documentURL)) return
    seen.add(target.href)
    const source = await loader.text(target.href, same ? 'script' : 'cors-script', stop)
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
export async function collectResources(doc: PageDocument, loader?: NetworkDocument, width = 1024, height = 0, deferImages = false) {
  const images = new Set<string>()
  const styles: Promise<string>[] = []
  const bases: string[] = []
  const scripts: Script[] = []
  const deferred: Script[] = []
  const preloads: string[] = []
  const moduleURLs = new Set<string>()
  for (const node of doc.elements()) {
    const { tag, attrs } = node
    if (tag === 'img' || tag === 'image' && node.namespace === 'http://www.w3.org/2000/svg') {
      const { url: src, density } = imageSource(node, width, height)
      if (src && !(deferImages && loader?.artwork && lazyImage(node))) images.add(src)
      if (attrs.srcset || node.parent?.tag === 'picture') node.picture = { src, density, width: 0, height: 0, complete: false }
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
      if (rel?.includes('modulepreload')) {
        let target
        try { target = webURL(attrs.href, loader.address) } catch { continue }
        if (scriptKind(node, target, loader)) preloads.push(target.href)
      }
    }
    const type = (attrs.type ?? '').trim().toLowerCase()
    const module = type === 'module'
    if (tag !== 'script' || type && !module && !javaScriptType(type)) continue
    if ((!module && 'nomodule' in attrs) || scripts.length + deferred.length >= 96) continue
    if ('src' in attrs && (!loader || !attrs.src)) continue
    let source: Promise<string>
    if (attrs.src && loader) {
      let url
      try { url = webURL(attrs.src, loader.address) } catch { continue }
      const kind = scriptKind(node, url, loader)
      if (!kind) continue
      if (module && moduleURLs.has(url.href)) continue
      if (module) moduleURLs.add(url.href)
      source = loader.text(attrs.src, kind)
    } else source = Promise.resolve(textOf(node))
    const queue = module || (attrs.src && 'defer' in attrs && !('async' in attrs)) ? deferred : scripts
    queue.push({ id: node.nodeId, module, src: attrs.src, source })
  }
  const ordered = [...scripts, ...deferred]
  const [css, js, pictures] = await Promise.all([
    Promise.all(styles), Promise.all(ordered.map(script => script.source)), loader?.pictures([...images]),
  ])
  const modules = new Map<string, string>()
  const inlineModules = new Set<string>()
  const entries: { module?: string; id: number; url?: string; deferred: boolean; blocking: boolean }[] = []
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
    const deferred = index >= scripts.length
    const blocking = !deferred && (!src || !('async' in doc.node(id).attrs))
    entries.push({ id, module: url, url: src && loader ? new URL(src, loader.address).href : loader?.address, deferred, blocking })
    doc.scripts.push(source)
  })
  if (loader && modules.size) await collectModules(loader, modules, preloads)
  loader?.signal.throwIfAborted()
  return { pictures, styleBases: bases.filter((_, i) => css[i]), entries, modules, inlineModules }
}
