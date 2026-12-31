import type { Element, PageDocument } from '../dom/index.ts'
import type { NetworkDocument } from '../network/index.ts'
import type { Renderer } from '../render/index.ts'

// Luma exposes one CSS pixel per device pixel. Select the smallest sufficient
// density, falling back to the largest available candidate.
export function imageSource(node: Element, width: number) {
  const { src, srcset, sizes } = node.attrs
  if (!srcset || srcset.includes('data:')) return src ?? ''
  const length = /^(\d+)(px|vw)$/.exec(sizes ?? '')
  const slot = length ? Number(length[1]) * (length[2] === 'vw' ? width / 100 : 1) : width
  const candidates = []
  for (const item of srcset.split(',', 64)) {
    const [url, descriptor = '1x'] = item.trim().split(/\s+/)
    if (!url || !/^(?:\d+(?:\.\d+)?x|\d+w)$/.test(descriptor)) continue
    const density = parseFloat(descriptor) / (descriptor.endsWith('w') ? Math.max(1, slot) : 1)
    if (density > 0) candidates.push({ url, density })
  }
  if (src && !candidates.some(c => c.density === 1) && !/\d+w\b/.test(srcset)) candidates.push({ url: src, density: 1 })
  candidates.sort((a, b) => a.density - b.density)
  return (candidates.find(item => item.density >= 1) ?? candidates.at(-1))?.url ?? src ?? ''
}

export function pageImages(doc: PageDocument, loader: NetworkDocument | undefined, render: Renderer,
  signal: AbortSignal, address: () => string, notify: (id: number, type: string) => void) {
  const responsive = new Set<Element>()
  const pending = new Map<string, Promise<void>>()

  async function load(url: string) {
    const data = await loader?.artwork?.(url, 'image', signal)
    if (data && !signal.aborted) await render.addImage?.(url, data)
  }
  function update(node: Element, width: number, initial = false) {
    if (node.tag !== 'img') return
    if (node.attrs.srcset) responsive.add(node)
    else responsive.delete(node)
    const selected = imageSource(node, width)
    let src = selected
    if (selected && !initial) {
      try { src = new URL(selected, address()).href } catch { /* dispatched as a failed load */ }
    }
    const current = node.picture
    if (!initial && current && (current.src === src || current.src === selected)) return
    const picture = node.picture = { src, width: 0, height: 0, complete: !src }
    if (!src) return
    const size = render.imageSize?.(src)
    if (size || initial && !src.startsWith('data:')) {
      Object.assign(picture, size, { complete: true })
      if (initial) return
    }
    // Coalesce writes in one script task. A stale decode must never fire a load
    // event for a replacement URL, even when the old request finishes last.
    queueMicrotask(async () => {
      if (signal.aborted || node.picture !== picture) return
      if (!size && !pending.has(src) && pending.size < 12) pending.set(src, load(src).catch(() => {}))
      await pending.get(src)
      if (signal.aborted || node.picture !== picture) return
      const dimensions = render.imageSize?.(src)
      Object.assign(picture, dimensions, { complete: true })
      if (dimensions) doc.revision++
      setImmediate(() => {
        if (!signal.aborted && node.picture === picture) notify(node.nodeId, dimensions ? 'load' : 'error')
      })
    })
  }
  return {
    update,
    resize(width: number) { for (const node of responsive) update(node, width) },
  }
}
