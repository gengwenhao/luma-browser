import { textOf, type PageDocument } from '../dom/index.ts'
import type { NetworkDocument } from '../network/index.ts'

// Discover once. Requests can finish in any order, but the cascade and script order cannot.
export async function collectResources(doc: PageDocument, loader?: NetworkDocument) {
  const images = new Set<string>()
  const styles: Promise<string>[] = []
  const bases: string[] = []
  const scripts: Promise<string>[] = []
  const deferred: Promise<string>[] = []
  for (const node of doc.elements()) {
    const { tag, attrs } = node
    if (tag === 'img' && attrs.src) images.add(attrs.src)
    if (tag === 'video' && attrs.poster) images.add(attrs.poster)
    if (tag === 'style') {
      bases.push(loader?.address ?? '')
      styles.push(Promise.resolve(textOf(node)))
    }
    if (tag === 'link' && attrs.href && loader && !('disabled' in attrs) &&
        attrs.rel?.toLowerCase().split(/\s+/).includes('stylesheet') && attrs.media !== 'print') {
      bases.push(attrs.href)
      styles.push(loader.text(attrs.href, 'style'))
    }
    if (tag !== 'script' || !['', 'text/javascript', 'application/javascript'].includes(
      (attrs.type ?? '').trim().toLowerCase())) continue
    if (scripts.length + deferred.length >= 32) continue
    if (!('src' in attrs)) scripts.push(Promise.resolve(textOf(node)))
    else if (loader && attrs.src) {
      const queue = 'defer' in attrs ? deferred : scripts
      queue.push(loader.text(attrs.src, 'script'))
    }
  }
  const [css, js, pictures] = await Promise.all([
    Promise.all(styles), Promise.all([...scripts, ...deferred]), loader?.pictures([...images]),
  ])
  doc.styles.push(...css.filter(Boolean))
  doc.scripts.push(...js.filter(Boolean))
  loader?.signal.throwIfAborted()
  return { pictures, styleBases: bases.filter((_, i) => css[i]) }
}
