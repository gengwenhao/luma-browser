import type { Element, PageDocument } from '../dom/index.ts'

// Window named properties belong to the light document tree. Track only
// changed subtrees, including an insertion that moves an existing element.
export function windowNames(doc: PageDocument) {
  const names = new Map<string, Set<number>>()
  function collect(node: Element, deep: boolean) {
    const entries: [string, number][] = []
    let root = node
    while (root.parent) root = root.parent
    if (root === doc.documentElement) visit(node)
    return entries
    function visit(node: Element) {
      if (node.namespace === 'http://www.w3.org/1999/xhtml') {
        const { id, name } = node.attrs
        if (id) entries.push([id, node.nodeId])
        if (name && name !== id && ['embed', 'form', 'img', 'object'].includes(node.tag)) entries.push([name, node.nodeId])
      }
      if (deep) for (const child of node.children) if (typeof child !== 'string') visit(child)
    }
  }

  function update(node: Element, deep: boolean, change?: () => void) {
    const before = change ? collect(node, deep) : []
    change?.()
    const after = collect(node, deep)
    if (!before.length && !after.length) return
    const removed = new Set<string>(), added = []
    for (const [key, id] of before) {
      const ids = names.get(key)
      if (ids?.delete(id) && !ids.size) removed.add(key)
    }
    for (const [key, id] of after) {
      removed.delete(key)
      if (!names.has(key)) {
        names.set(key, new Set())
        added.push(key)
      }
      names.get(key)!.add(id)
    }
    for (const key of removed) names.delete(key)
    if (added.length || removed.size) return JSON.stringify([added, [...removed]])
  }

  function lookup(key: string) {
    const ids = names.get(key)
    if (!ids || ids.size === 1) return [...ids ?? []]
    return [...doc.elements()].filter(node => ids.has(node.nodeId)).map(node => node.nodeId)
  }
  return { update, lookup }
}
