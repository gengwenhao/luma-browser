import { lazyImage, type Element, type PageDocument } from '../dom/index.ts'
import { requestQueue, type NetworkDocument } from '../network/index.ts'
import { media, type Frame, type Renderer } from '../render/index.ts'

function sourceSize(sizes: string | undefined, width: number, height: number) {
  for (const item of sizes?.split(',', 32) ?? []) {
    const match = /^(?:(.+)\s+)?(\d*\.?\d+)(px|vw|vh|r?em)$/.exec(item.trim())
    if (!match || match[1] && !media(match[1], width, height)) continue
    const unit = match[3]
    return Number(match[2]) * (unit === 'vw' ? width / 100 : unit === 'vh' ? height / 100 : unit === 'px' ? 1 : 16)
  }
  return width
}

// Luma exposes one CSS pixel per device pixel. Select the smallest sufficient
// density, falling back to the largest available candidate.
function candidate(node: Element, width: number, height: number) {
  const { src, srcset, sizes } = node.attrs
  if (!srcset) return
  const slot = sourceSize(sizes, width, height)
  const candidates = []
  // A URL may itself contain commas, for example a data URL.
  const tokens = /[^,\s]\S*/g
  for (let i = 0; i < 64; i++) {
    const match = tokens.exec(srcset)
    if (!match) break
    const url = match[0].replace(/,+$/, '')
    let descriptor = '1x'
    if (url === match[0]) {
      const comma = srcset.indexOf(',', tokens.lastIndex)
      descriptor = srcset.slice(tokens.lastIndex, comma < 0 ? undefined : comma).trim() || descriptor
      tokens.lastIndex = comma < 0 ? srcset.length : comma + 1
    }
    if (!/^(?:(?:\d*\.)?\d+x|\d+w)$/.test(descriptor)) continue
    const density = parseFloat(descriptor) / (descriptor.endsWith('w') ? Math.max(1, slot) : 1)
    if (density > 0 && Number.isFinite(density)) candidates.push({ url, density })
  }
  if (node.tag === 'img' && src && !candidates.some(c => c.density === 1) && !/\d+w\b/.test(srcset)) {
    candidates.push({ url: src, density: 1 })
  }
  candidates.sort((a, b) => a.density - b.density)
  return candidates.find(item => item.density >= 1) ?? candidates.at(-1)
}

export function imageSource(node: Element, width: number, height: number) {
  if (node.tag === 'image') {
    const href = node.attrs.href ?? node.attributeList?.find(a => a.namespace === 'http://www.w3.org/1999/xlink' && a.name === 'xlink:href')?.value
    return { url: href ?? '', density: 1 }
  }
  if (node.parent?.tag === 'picture') for (const source of node.parent.children) {
    if (source === node) break
    if (typeof source === 'string' || source.tag !== 'source') continue
    const { type, media: query } = source.attrs
    if (type && !/^image\/(png|webp|jpeg|gif)$/i.test(type.trim()) || query && !media(query, width, height)) continue
    const selected = candidate(source, width, height)
    if (selected) return selected
  }
  return candidate(node, width, height) ?? { url: node.attrs.src ?? '', density: 1 }
}

export function pageImages(doc: PageDocument, loader: NetworkDocument | undefined, render: Renderer,
  signal: AbortSignal, address: () => string, notify: (id: number, type: string, src: string, start: number, end: number) => void, repaint: () => void) {
  const responsive = new Map<number, WeakRef<Element>>()
  const waiting = new Map<number, WeakRef<Element>>()
  let checked: WeakRef<Frame> | undefined, checkedY = 0
  const pending = new Map<string, Promise<void>>()
  const runImage = requestQueue(6)
  function dimensions(src: string) {
    const size = loader?.emptyImages?.get(src)
    return size ? { ...size, empty: true } : render.imageSize?.(src)
  }
  let dynamic = 0, backgrounds = 0, lazy = 0

  function invalidate(node: Element) {
    if (doc.invalidateLayout) doc.invalidateLayout(node)
    else doc.revision++
  }

  function load(url: string, kind: 'image' | 'css-image') {
    return runImage(signal, async () => {
      const data = await loader?.artwork?.(url, kind, signal)
      if (data && !signal.aborted) await render.addImage?.(url, data)
    }).catch(() => {})
  }

  // A stylesheet and a preloading Image can refer to the same resource. Share
  // the decode but keep CSS decoration out of the document image quota.
  function background(src: string) {
    if (pending.has(src) || backgrounds >= 8 || signal.aborted) return
    backgrounds++
    const request = load(src, 'css-image')
    pending.set(src, request)
    void request.then(() => {
      if (signal.aborted || !render.imageSize?.(src)) return
      invalidate(doc.body)
      repaint()
    })
  }
  function update(node: Element, width: number, height: number, initial = false) {
    if (node.tag === 'picture') {
      for (const child of node.children) if (typeof child !== 'string' && child.tag === 'img') update(child, width, height)
      return
    }
    if (node.tag !== 'img' && !(node.tag === 'image' && node.namespace === 'http://www.w3.org/2000/svg')) return
    if (node.attrs.srcset || node.parent?.tag === 'picture') {
      if (!responsive.has(node.nodeId)) responsive.set(node.nodeId, new WeakRef(node))
    } else responsive.delete(node.nodeId)
    const { url: selected, density } = imageSource(node, width, height)
    let src = selected
    // A source skipped during preloading may first appear after a component
    // upgrades. Only attempted requests can already be marked complete.
    const defer = !!loader?.artwork && !!render.addImage &&
      (lazyImage(node) || initial && loader.deferredImages?.has(selected))
    if (selected && (!initial || defer)) {
      try { src = new URL(selected, address()).href } catch { /* dispatched as a failed load */ }
    }
    const current = node.picture
    if (!initial && current && (current.src === src || current.src === selected)) {
      if (current.density !== density) {
        current.density = density
        invalidate(node)
      }
      if (!defer && waiting.delete(node.nodeId)) enqueue(node, current)
      return
    }
    waiting.delete(node.nodeId)
    if (!initial && current?.width) invalidate(node)
    const picture = { src, width: 0, height: 0, density, complete: !src, pending: false }
    node.picture = picture
    if (!src) return
    const size = dimensions(src)
    if (defer && !size && !pending.has(src)) {
      waiting.set(node.nodeId, new WeakRef(node))
      checked = undefined
      return
    }
    if (size || initial && !defer && !src.startsWith('data:')) {
      Object.assign(picture, size, { complete: true })
      if (initial) return
    }
    enqueue(node, picture)
  }

  function enqueue(node: Element, picture: NonNullable<Element['picture']>, near = false) {
    const src = picture.src
    // Coalesce writes in one script task. A stale decode must never fire a load
    // event for a replacement URL, even when the old request finishes last.
    const start = performance.now()
    picture.pending = true
    queueMicrotask(async () => {
      if (signal.aborted || node.picture !== picture) return
      if (!dimensions(src) && !pending.has(src) && (near ? lazy < 64 : dynamic < 48)) {
        if (near) lazy++
        else dynamic++
        pending.set(src, load(src, 'image'))
      }
      await pending.get(src)
      if (signal.aborted || node.picture !== picture) return
      const size = dimensions(src)
      Object.assign(picture, size, { complete: true })
      if (size) invalidate(node)
      const end = performance.now()
      setImmediate(() => {
        if (signal.aborted || node.picture !== picture) return
        picture.pending = false
        notify(node.nodeId, size ? 'load' : 'error', src, start, end)
      })
    })
  }
  // HTML lazy loading. Use the same clips as painting, including horizontal
  // carousels. Nearby pictures share the regular request and decode budgets.
  function expose(frame: Frame, scrollY: number, width: number, height: number) {
    if (!waiting.size || signal.aborted || checked?.deref() === frame && checkedY === scrollY) return
    checked = new WeakRef(frame)
    checkedY = scrollY
    const near: { node: Element; distance: number }[] = []
    for (const box of frame.boxes) {
      const { node, x, y } = box
      if (!waiting.has(node.nodeId)) continue
      const top = box.fixed ? 0 : scrollY
      let distance = Math.max(0, x - width, -x - box.width, y - top - height, top - y - box.height)
      for (let clip = box.clip; clip; clip = clip.clip) {
        if (clip.axis !== 'y') distance = Math.max(distance, clip.x - x - box.width, x - clip.x - clip.width)
        if (clip.axis !== 'x') distance = Math.max(distance, clip.y - y - box.height, y - clip.y - clip.height)
      }
      if (distance <= 1250) near.push({ node, distance })
    }
    for (const { node } of near.sort((a, b) => a.distance - b.distance)) {
      if (waiting.delete(node.nodeId) && node.picture) enqueue(node, node.picture, true)
    }
    for (const [id, ref] of waiting) if (!ref.deref()) waiting.delete(id)
  }
  return {
    update, background, expose,
    resize(width: number, height: number) {
      for (const [id, ref] of responsive) {
        const node = ref.deref()
        if (node?.picture) update(node, width, height)
        else responsive.delete(id)
      }
    },
  }
}
