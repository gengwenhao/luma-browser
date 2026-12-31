import { textOf, type PageDocument } from '../dom/index.ts'
import type { NetworkDocument } from '../network/index.ts'

// Discover once. Requests can finish in any order, but the cascade and script order cannot.
export async function collectResources(doc: PageDocument, loader?: NetworkDocument) {
  const images = new Set<string>()
  const styles: Promise<string>[] = []
  const bases: string[] = []
  const scripts: Promise<string>[] = []
  const deferred: Promise<string>[] = []
  const moduleSlots = new Set<number>()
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
    const type = (attrs.type ?? '').trim().toLowerCase()
    if (tag !== 'script' || !['', 'text/javascript', 'application/javascript', 'module'].includes(type)) continue
    if (scripts.length + deferred.length >= 32) continue
    if ('src' in attrs && (!loader || !attrs.src)) continue
    const queue = type === 'module' || (attrs.src && 'defer' in attrs) ? deferred : scripts
    if (type === 'module') moduleSlots.add(queue.length)
    queue.push(attrs.src && loader ? loader.text(attrs.src, 'script') : Promise.resolve(textOf(node)))
  }
  const [css, js, pictures] = await Promise.all([
    Promise.all(styles), Promise.all([...scripts, ...deferred]), loader?.pictures([...images]),
  ])
  doc.styles.push(...css.filter(Boolean))
  const modules = new Set<number>()
  js.forEach((source, index) => {
    if (!source) return
    if (moduleSlots.has(index - scripts.length)) modules.add(doc.scripts.length)
    doc.scripts.push(source)
  })
  loader?.signal.throwIfAborted()
  return { pictures, styleBases: bases.filter((_, i) => css[i]), modules }
}
