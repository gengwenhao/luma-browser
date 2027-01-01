// Script-created data stores only. No shared clipboard or filesystem handles.
((indexed, privateSlot) => {
  const selections = privateSlot()
  const lists = privateSlot()
  const entries = privateSlot()
  const stores = privateSlot()
  class FileList {
    constructor() { throw new TypeError('Illegal constructor') }
    get length() { return lists.get(this).length }
    item(i) { return this[i >>> 0] ?? null }
    [Symbol.iterator]() { return lists.get(this).values() }
  }
  function fileList(files = []) {
    const list = indexed(Object.create(FileList.prototype), () => files)
    lists.set(list, files)
    return list
  }
  class DataTransferItem {
    constructor() { throw new TypeError('Illegal constructor') }
    get type() { return entries.get(this)?.type ?? '' }
    get kind() { return entries.get(this)?.kind ?? '' }
    getAsFile() { return this.kind === 'file' ? entries.get(this).data : null }
    getAsString(callback) {
      if (callback == null) return
      if (typeof callback !== 'function') throw new TypeError('Expected a callback')
      if (this.kind !== 'string') return
      const { data } = entries.get(this)
      setTimeout(() => callback(data))
    }
  }
  function refresh(store) {
    const types = []
    store.files.length = 0
    for (const item of store.items) {
      if (item.kind === 'string') types.push(item.type)
      else store.files.push(item.getAsFile())
    }
    if (store.files.length) types.push('Files')
    store.types = Object.freeze(types)
  }
  const lower = s => String(s).replace(/[A-Z]/g, c => c.toLowerCase())
  class DataTransferItemList {
    constructor() { throw new TypeError('Illegal constructor') }
    get length() { return stores.get(this).items.length }
    [Symbol.iterator]() { return stores.get(this).items.values() }
    add(data, type) {
      const store = stores.get(this)
      const file = arguments.length === 1 && data instanceof File
      if (!file && arguments.length < 2) throw new TypeError('Expected a File or a string and type')
      type = file ? data.type : lower(type)
      if (!file && store.items.some(item => item.kind === 'string' && item.type === type)) {
        throw new DOMException('Duplicate format', 'NotSupportedError')
      }
      const item = Object.create(DataTransferItem.prototype)
      entries.set(item, { kind: file ? 'file' : 'string', type, data: file ? data : String(data) })
      store.items.push(item)
      refresh(store)
      return item
    }
    remove(i) {
      const store = stores.get(this)
      const [item] = store.items.splice(i >>> 0, 1)
      if (!item) return
      entries.delete(item)
      refresh(store)
    }
    clear() {
      const store = stores.get(this)
      if (!store.items.length) return
      for (const item of store.items) entries.delete(item)
      store.items.length = 0
      refresh(store)
    }
  }
  function format(type) {
    const value = lower(type).replace(/^[\t\n\f\r ]+|[\t\n\f\r ]+$/g, '')
    return value === 'text' ? 'text/plain' : value === 'url' ? 'text/uri-list' : value
  }
  class DataTransfer {
    #store = { items: [], files: [], types: Object.freeze([]) }
    #items = indexed(Object.create(DataTransferItemList.prototype), () => this.#store.items)
    #files = fileList(this.#store.files)
    #dropEffect = 'none'
    #effectAllowed = 'none'
    constructor() { stores.set(this.#items, this.#store) }
    get dropEffect() { return this.#dropEffect }
    set dropEffect(value) { if (['none', 'copy', 'link', 'move'].includes(value)) this.#dropEffect = value }
    get effectAllowed() { return this.#effectAllowed }
    set effectAllowed(value) {
      if (['none', 'copy', 'link', 'move', 'copyLink', 'copyMove', 'linkMove', 'all', 'uninitialized'].includes(value)) this.#effectAllowed = value
    }
    get types() { return this.#store.types }
    get files() { return this.#files }
    get items() { return this.#items }
    getData(type) {
      const key = format(type)
      const item = this.#store.items.find(item => item.kind === 'string' && item.type === key)
      const value = entries.get(item)?.data ?? ''
      if (lower(type).trim() !== 'url') return value
      return value.split(/\r?\n/).find(line => line && line[0] !== '#') ?? ''
    }
    setData(type, data) {
      const key = format(type)
      const text = String(data)
      this.clearData(key)
      this.#items.add(text, key)
    }
    clearData(type) {
      const key = type === undefined ? null : format(type)
      for (let i = this.#items.length - 1; i >= 0; i--) {
        const item = this.#items[i]
        if (item.kind === 'string' && (key === null || item.type === key)) this.#items.remove(i)
      }
    }
  }
  const types = { FileList, DataTransfer, DataTransferItem, DataTransferItemList }
  for (const [name, Type] of Object.entries(types)) Object.defineProperty(Type.prototype, Symbol.toStringTag, { value: name, configurable: true })
  Object.assign(globalThis, types)
  return { fileList, selections }
})
