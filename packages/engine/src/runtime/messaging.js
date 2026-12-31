// Message callbacks run in a fresh page task, after the sender's Promise jobs.
(() => {
  function structuredClone(value) {
    const seen = new Map()
    function copy(item) {
      if (typeof item === 'symbol' || typeof item === 'function' || item instanceof Node) {
        throw new DOMException('Value cannot be cloned', 'DataCloneError')
      }
      if (!item || typeof item !== 'object') return item
      if (seen.has(item)) return seen.get(item)
      let result
      if (item instanceof File) result = new File([item], item.name, { type: item.type, lastModified: item.lastModified })
      else if (item instanceof Blob) result = item.slice(0, item.size, item.type)
      else if (item instanceof Date) result = new Date(item.getTime())
      else if (item instanceof RegExp) result = new RegExp(item.source, item.flags)
      else if (item instanceof ArrayBuffer) result = item.slice(0)
      else if (ArrayBuffer.isView(item)) result = new item.constructor(copy(item.buffer), item.byteOffset, item.length ?? item.byteLength)
      else if (item instanceof Map) result = new Map()
      else if (item instanceof Set) result = new Set()
      else result = Array.isArray(item) ? new Array(item.length) : {}
      seen.set(item, result)
      if (item instanceof Map) for (const [key, value] of item) result.set(copy(key), copy(value))
      else if (item instanceof Set) for (const value of item) result.add(copy(value))
      else if (Array.isArray(result) || result.constructor === Object) {
        for (const key of Object.keys(item)) {
          Object.defineProperty(result, key, { value: copy(item[key]), writable: true, enumerable: true, configurable: true })
        }
      }
      return result
    }
    return copy(value)
  }

  class MessageEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      this.data = init.data ?? null
      this.origin = init.origin ?? ''
      this.source = init.source ?? null
      this.ports = init.ports ?? []
    }
  }
  const peers = new WeakMap()
  class MessagePort extends EventTarget {
    #handler = null
    #queue = []
    #started = false
    get onmessage() { return this.#handler }
    set onmessage(fn) { this.#handler = fn; this.start() }
    start() {
      if (this.#started) return
      this.#started = true
      for (const send of this.#queue) setTimeout(send)
      this.#queue = []
    }
    close() {
      const peer = peers.get(this)
      peers.delete(this)
      if (peer) peers.delete(peer)
      this.#queue = []
    }
    postMessage(message) {
      const port = peers.get(this)
      if (!port) return
      const data = structuredClone(message)
      const send = () => {
        if (peers.has(port)) port.dispatchEvent(new MessageEvent('message', { data }))
      }
      if (port.#started) setTimeout(send)
      else port.#queue.push(send)
    }
  }
  class MessageChannel {
    constructor() {
      this.port1 = new MessagePort()
      this.port2 = new MessagePort()
      peers.set(this.port1, this.port2)
      peers.set(this.port2, this.port1)
    }
  }
  function postMessage(message, targetOrigin = '/') {
    const origin = location.origin
    if (targetOrigin !== '*' && targetOrigin !== '/' && new URL(targetOrigin).origin !== origin) return
    const data = structuredClone(message)
    setTimeout(() => dispatchEvent(new MessageEvent('message', { data, origin, source: globalThis })))
  }
  Object.assign(globalThis, { structuredClone, MessageEvent, MessagePort, MessageChannel, postMessage })
})
