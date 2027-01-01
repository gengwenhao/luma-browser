// Batch DOM notifications in a guest microtask. Records keep the same wrappers as the mutation.
((report, snapshot, privateSlot) => {
  let observing = 0
  const pending = new Set()
  const registrations = privateSlot()
  const slots = new Set()
  let scheduled = false
  function schedule() {
    if (scheduled) return
    scheduled = true
    // Declarative shadow roots can be assigned while the realm is installing.
    if (globalThis.queueMicrotask) queueMicrotask(deliver)
    else Promise.resolve().then(deliver)
  }
  class MutationObserver {
    #targets = []
    constructor(callback) {
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      this.callback = callback
      this.records = []
    }
    observe(target, options = {}) {
      if (!(target instanceof Node)) throw new TypeError('Expected a node')
      const settings = { ...options }
      settings.attributes ??= !!(options.attributeOldValue || options.attributeFilter)
      settings.characterData ??= !!options.characterDataOldValue
      if (!settings.attributes && !settings.childList && !settings.characterData) throw new TypeError('Missing observation type')
      if (!registrations.has(target)) registrations.set(target, new Map())
      const entries = registrations.get(target)
      // The node owns its registration. An observer's node list is weak.
      if (!this.#targets.length) observing++
      if (!entries.has(this)) this.#targets.push(new WeakRef(target))
      entries.set(this, settings)
    }
    takeRecords() { return this.records.splice(0) }
    disconnect() {
      if (this.#targets.length) observing--
      for (const ref of this.#targets) registrations.get(ref.deref())?.delete(this)
      this.#targets.length = 0
      this.records.length = 0
    }
  }
  globalThis.MutationObserver = MutationObserver
  function deliver() {
    scheduled = false
    const changed = [...slots]
    slots.clear()
    const ready = [...pending]
    pending.clear()
    for (const observer of ready) {
      const records = observer.takeRecords()
      if (!records.length) continue
      try { observer.callback(records, observer) } catch (error) { report(String(error)) }
    }
    for (const slot of changed) slot.dispatchEvent(new Event('slotchange', { bubbles: true }))
  }
  function signal(slot) {
    slots.add(slot)
    schedule()
  }
  function record(target, type, change) {
    if (!observing) return
    // Walk the ancestor chain once per mutation, even with many component observers.
    const interested = new Map()
    for (let node = target; node; node = node.parentNode) {
      const entries = registrations.get(node)
      if (!entries) continue
      for (const [observer, options] of entries) {
        if (!options[type] || (node !== target && !options.subtree)) continue
        if (type === 'attributes' && options.attributeFilter &&
          (change.attributeNamespace || !options.attributeFilter.includes(change.attributeName))) continue
        const old = type === 'attributes' ? options.attributeOldValue : type === 'characterData' && options.characterDataOldValue
        interested.set(observer, old || interested.get(observer))
      }
    }
    if (!interested.size) return
    const addedNodes = snapshot(change.addedNodes ?? []), removedNodes = snapshot(change.removedNodes ?? [])
    for (const [observer, old] of interested) {
      pending.add(observer)
      observer.records.push({ target, type, attributeName: null, attributeNamespace: null,
        previousSibling: null, nextSibling: null, ...change, addedNodes, removedNodes, oldValue: old ? change.oldValue : null })
    }
    schedule()
  }
  return { active: () => observing > 0, record, signal }
})
