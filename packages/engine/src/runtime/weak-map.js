// QuickJS marks WeakMap values even when the only path to the key is
// through that value. A DOM wrapper cache (node -> { node }) can then
// retain every list a page has replaced. Keep the actual value on the key
// in a second, native weak map indexed by its owner. Neither side adds a
// strong link to the other. Nested weak maps are common in listener caches.
((bridge, ids, privateSlot) => {
  const Native = WeakMap
  const owners = privateSlot()
  const maps = new WeakSet()
  const linked = {}

  function set(map, key, value) {
    if (Native.prototype.get.call(map, key) === linked || ids.has(key) ||
        typeof key === 'object' && key !== null && maps.has(value)) {
      if (!owners.has(key)) owners.set(key, new Native())
      owners.get(key).set(map, value)
      value = linked
    }
    return Native.prototype.set.call(map, key, value)
  }
  function get(map, key) {
    const value = Native.prototype.get.call(map, key)
    return value === linked ? owners.get(key).get(map) : value
  }

  // Preserve native key validation and iterable construction, including the
  // subclass's set method. Keep internal lookup independent of overridden get.
  const construct = Reflect.construct
  globalThis.WeakMap = class WeakMap {
    constructor(...args) {
      const map = construct(Native, args, new.target)
      maps.add(map)
      return map
    }
    get(key) { return get(this, key) }
    has(key) { return Native.prototype.has.call(this, key) }
    set(key, value) { return set(this, key, value) }
    delete(key) {
      if (Native.prototype.get.call(this, key) === linked) owners.get(key).delete(this)
      return Native.prototype.delete.call(this, key)
    }
    getOrInsert(key, value) {
      if (Native.prototype.has.call(this, key)) return get(this, key)
      set(this, key, value)
      return value
    }
    getOrInsertComputed(key, callback) {
      if (typeof callback !== 'function' || Object(key) !== key && !(typeof key === 'symbol' && Symbol.keyFor(key) === undefined)) {
        throw new TypeError('Invalid key or callback')
      }
      if (Native.prototype.has.call(this, key)) return get(this, key)
      const value = callback(key)
      set(this, key, value)
      return value
    }
  }
  Object.defineProperty(WeakMap.prototype, Symbol.toStringTag, { value: 'WeakMap', configurable: true })
})
