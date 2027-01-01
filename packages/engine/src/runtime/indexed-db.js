// Only the public IDB interfaces cross realms. Hold requests through delivery
// and connections through close, allowing completed requests to be collected.
(({ database, databaseTypes }, { dispatch, eventParent, eventProperty }, privateSlot, recordCodec, bytes, shapes, fileList) => {
  const { encode, decode } = recordCodec({
    serialize(item) {
      if (item === globalThis || item instanceof EventTarget || item instanceof Event || item instanceof MessageChannel) {
        throw new DOMException('Value cannot be stored', 'DataCloneError')
      }
      if (item instanceof Blob) {
        const data = { '\0': 'Blob', size: item.size, type: item.type, bytes: bytes(item) }
        return item instanceof File ? { ...data, '\0': 'File', name: item.name, lastModified: item.lastModified } : data
      }
      if (item instanceof FileList) return { '\0': 'FileList', files: Array.from(item) }
      if (item instanceof ImageData) return { '\0': 'ImageData', data: item.data, width: item.width, height: item.height,
        colorSpace: item.colorSpace, pixelFormat: item.pixelFormat }
      const shape = shapes.serialize(item)
      if (shape) return shape
      if (typeof Float16Array !== 'undefined' && item instanceof Float16Array) {
        return { '\0': 'Float16Array', buffer: item.buffer, byteOffset: item.byteOffset, length: item.length }
      }
    },
    restore(data) {
      switch (data['\0']) {
        case 'Blob': return new Blob([data.bytes], data)
        case 'File': return new File([data.bytes], data.name, data)
        case 'Float16Array': return new Float16Array(data.buffer, data.byteOffset, data.length)
        case 'FileList': return fileList(data.files)
        case 'ImageData': return new ImageData(data.data, data.width, data.height, data)
        default: return shapes.restore(data)
      }
    },
  })
  const types = JSON.parse(databaseTypes())
  const state = privateSlot()
  const wrappers = new Map()
  const active = new Map()
  const registry = new FinalizationRegistry(id => {
    if (!wrappers.get(id)?.deref()) {
      wrappers.delete(id)
      database(id, 'release', '', '', 0)
    }
  })
  const listings = new Map()
  const cloning = new Set()
  let token = 0

  class IDBVersionChangeEvent extends Event {
    constructor(type, init = {}) {
      super(type, init)
      this.oldVersion = Number(init.oldVersion ?? 0)
      this.newVersion = init.newVersion == null ? null : Number(init.newVersion)
    }
  }
  class DOMStringList {
    get length() { return state.get(this).list().length }
    contains(name) { return state.get(this).list().includes(String(name)) }
    item(index) { return state.get(this).list()[index >>> 0] ?? null }
    [Symbol.iterator]() { return state.get(this).list()[Symbol.iterator]() }
  }
  class IDBRecord {
    get [Symbol.toStringTag]() { return 'IDBRecord' }
    get key() { return state.get(this).key }
    get primaryKey() { return state.get(this).primaryKey }
    get value() { return state.get(this).value }
  }
  Object.assign(globalThis, { IDBVersionChangeEvent, DOMStringList, IDBRecord })

  function stringList(target, key) {
    const list = () => invoke(target, 'get', key).list
    const result = new Proxy(new DOMStringList(), {
      has(object, property) {
        return property in object || typeof property === 'string' && /^\d+$/.test(property) && Number(property) < list().length
      },
      ownKeys: () => Object.keys(list()),
      getOwnPropertyDescriptor(object, property) {
        if (typeof property === 'string' && /^\d+$/.test(property) && Number(property) < list().length) {
          return { value: list()[property], enumerable: true, configurable: true }
        }
        return Reflect.getOwnPropertyDescriptor(object, property)
      },
      get(object, property, receiver) {
        if (typeof property === 'string' && /^\d+$/.test(property)) return list()[property]
        return Reflect.get(object, property, receiver)
      },
    })
    state.set(result, { list })
    return result
  }

  const classes = Object.create(null)
  function wrap(id, kind) {
    const previous = wrappers.get(id)?.deref()
    if (previous) return previous
    const object = Object.create(classes[kind].prototype)
    state.set(object, { id, cache: new Map() })
    wrappers.set(id, new WeakRef(object))
    if (id > 2) registry.register(object, id)
    if (object instanceof IDBRequest) eventParent.set(object, () => object.transaction)
    if (object instanceof IDBTransaction) eventParent.set(object, () => object.db)
    if (object instanceof EventTarget) active.set(id, object)
    return object
  }

  function invoke(target, action, key, args) {
    const id = state.get(target)?.id
    if (!id) throw new TypeError('Illegal invocation')
    let range = 0
    if (args?.[0] instanceof IDBKeyRange && /^(get|getKey|getAll|getAllKeys|getAllRecords|count|openCursor|openKeyCursor|delete)$/.test(key)) {
      range = state.get(args[0]).id
      args[0] = undefined
    } else if (key.startsWith('getAll') && args?.[0]?.query instanceof IDBKeyRange) {
      range = -state.get(args[0].query).id
      args[0] = { count: args[0].count, direction: args[0].direction }
    }
    let input = ''
    if (args) {
      try { input = encode(args) }
      catch (error) {
        if (id === 2 || /^(includes|cmp|get|getKey|getAll|getAllKeys|getAllRecords|count|openCursor|openKeyCursor|delete)$/.test(key)) {
          throw new DOMException('Invalid database key', 'DataError')
        }
        throw error
      }
    }
    const response = JSON.parse(database(id, action, key, input, range))
    if (response?.error === 'TypeError') throw new TypeError(response.message)
    if (response?.error) throw new DOMException(response.message, response.error)
    if (response?.handle) return wrap(response.handle, response.kind)
    if (response?.exception) return new DOMException('', response.exception)
    if (response?.records) return decode(response.records).map(entry => {
      const record = Object.create(IDBRecord.prototype)
      state.set(record, entry)
      return record
    })
    if (response?.data) return decode(response.data)
    return response ?? undefined
  }

  function read(object, key) {
    const cache = state.get(object).cache
    if (cache.has(key)) return cache.get(key)
    const value = key === 'indexNames' || key === 'objectStoreNames' ? stringList(object, key) : invoke(object, 'get', key)
    if (['indexNames', 'objectStoreNames', 'keyPath', 'result', 'error', 'value', 'key', 'primaryKey'].includes(key)) cache.set(key, value)
    return value
  }

  function call(target, key, args) {
    if (key === 'open' || key === 'deleteDatabase') {
      if (!args.length) throw new TypeError('Missing database name')
      args[0] = String(args[0])
      if (key === 'open' && args[1] !== undefined) args[1] = +args[1]
    }
    if (key === 'databases') return new Promise(resolve => {
      const current = ++token
      invoke(target, 'call', key, [current])
      listings.set(current, resolve)
    })
    if (key === 'transaction' && typeof args[0] !== 'string' && args[0]?.[Symbol.iterator]) args[0] = Array.from(args[0], String)
    const write = key === 'add' || key === 'put' || key === 'update'
    if (write || cloning.size) {
      const tx = target instanceof IDBCursor ? target.request.transaction
        : target instanceof IDBIndex ? target.objectStore.transaction : target.transaction
      if (cloning.has(tx)) throw new DOMException('Cloning a value', 'TransactionInactiveError')
      if (write) {
        cloning.add(tx)
        try { return invoke(target, 'call', key, args) } finally { cloning.delete(tx) }
      }
    }
    const result = invoke(target, 'call', key, args)
    if (key === 'close') active.delete(state.get(target).id)
    if (key === 'continue' || key === 'continuePrimaryKey' || key === 'advance') {
      const request = target.request
      active.set(state.get(request).id, request)
      state.get(request).cache.clear()
      state.get(request).cursor = target
    }
    return result
  }

  for (const [name, [properties, methods, events, parent]] of Object.entries(types)) {
    const base = classes[parent] ?? (events ? EventTarget : Object)
    const Type = classes[name] = class extends base {
      constructor() { throw new TypeError('Illegal constructor') }
      get [Symbol.toStringTag]() { return name }
    }
    Object.defineProperty(Type, 'name', { value: name })
    const proto = Type.prototype
    for (const key of properties.split(' ').filter(Boolean)) {
      const descriptor = { configurable: true, enumerable: true, get() { return read(this, key) } }
      if (key === 'name' && name !== 'IDBDatabase') descriptor.set = function (value) { invoke(this, 'set', key, [String(value)]) }
      Object.defineProperty(proto, key, descriptor)
    }
    for (const key of methods.split(' ').filter(Boolean)) {
      const staticRange = name === 'KeyRangeFactory'
      Object.defineProperty(staticRange ? classes.IDBKeyRange : proto, key, {
        configurable: true, enumerable: true, writable: true,
        value(...args) { return call(staticRange ? rangeFactory : this, key, args) },
      })
    }
    for (const type of events?.split(' ') ?? []) if (type) eventProperty(proto, type)
    if (name !== 'KeyRangeFactory') globalThis[name] = Type
  }
  const rangeFactory = wrap(2, 'KeyRangeFactory')
  globalThis.indexedDB = wrap(1, 'IDBFactory')

  return function* deliver(id, detail) {
    if (!id) {
      listings.get(detail.token)?.(detail.list)
      listings.delete(detail.token)
      return
    }
    const target = active.get(id)
    if (!target) return
    const { type } = detail
    const version = 'oldVersion' in detail
    const event = version ? new IDBVersionChangeEvent(type, detail) : new Event(type, detail)
    if (target instanceof IDBRequest) {
      state.get(target).cache.clear()
      if (type === 'success' || type === 'error') active.delete(id)
      const cursor = state.get(target).cursor
      if (cursor) state.get(cursor).cache.clear()
    }
    if (type === 'complete' || type === 'abort' || type === 'close') {
      state.get(target).cache.delete('error')
      active.delete(id)
    }
    let failed = false
    const canceled = yield* dispatch(target, event, false, () => { failed = true })
    if (failed && target instanceof IDBRequest && target.transaction) {
      try { target.transaction.abort() } catch { /* Already aborted. */ }
    }
    return canceled
  }
})
