// Batch DOM notifications in a guest microtask. Records keep the same wrappers as the mutation.
((report, snapshot) => {
  const observers = new Set()
  const registrations = new WeakMap()
  let scheduled = false
  class MutationObserver {
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      this.callback = callback
      this.targets = new Map()
      this.records = []
    }
    observe(target, options = {}) {
      if (!(target instanceof Node)) throw new TypeError('Expected a node')
      const settings = { ...options }
      settings.attributes ??= !!(options.attributeOldValue || options.attributeFilter)
      settings.characterData ??= !!options.characterDataOldValue
      if (!settings.attributes && !settings.childList && !settings.characterData) throw new TypeError('Missing observation type')
      this.targets.set(target, settings)
      if (!registrations.has(target)) registrations.set(target, new Map())
      registrations.get(target).set(this, settings)
      observers.add(this)
    }
    takeRecords() { return this.records.splice(0) }
    disconnect() {
      observers.delete(this)
      for (const node of this.targets.keys()) registrations.get(node).delete(this)
      this.targets.clear()
      this.records.length = 0
    }
  }
  globalThis.MutationObserver = MutationObserver
  function deliver() {
    scheduled = false
    for (const observer of [...observers]) {
      const records = observer.takeRecords()
      if (!records.length) continue
      try { observer.callback(records, observer) } catch (error) { report(String(error)) }
    }
  }
  return { active: () => observers.size > 0, record(target, type, change) {
    if (!observers.size) return
    // Walk the ancestor chain once per mutation, even with many component observers.
    const interested = new Map()
    for (let node = target; node; node = node.parentNode) {
      const entries = registrations.get(node)
      if (!entries) continue
      for (const [observer, options] of entries) {
        if (!options[type] || (node !== target && !options.subtree)) continue
        if (type === 'attributes' && options.attributeFilter && !options.attributeFilter.includes(change.attributeName)) continue
        const old = type === 'attributes' ? options.attributeOldValue : type === 'characterData' && options.characterDataOldValue
        interested.set(observer, old || interested.get(observer))
      }
    }
    if (!interested.size) return
    const addedNodes = snapshot(change.addedNodes ?? []), removedNodes = snapshot(change.removedNodes ?? [])
    for (const [observer, old] of interested) {
      observer.records.push({ target, type, attributeName: null, attributeNamespace: null,
        previousSibling: null, nextSibling: null, ...change, addedNodes, removedNodes, oldValue: old ? change.oldValue : null })
      if (!scheduled) { scheduled = true; queueMicrotask(deliver) }
    }
  } }
})
