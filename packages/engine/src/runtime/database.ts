import { IDBFactory, IDBDatabase, IDBRequest, IDBOpenDBRequest, IDBTransaction, IDBObjectStore,
  IDBIndex, IDBCursor, IDBCursorWithValue, IDBKeyRange, IDBRecord } from 'fake-indexeddb'
import type { RuntimeHost } from './index.ts'
import { recordCodec } from './records.ts'

// This table defines the entire interface visible to QuickJS. A script can
// never look up a constructor, internal field or arbitrary property by name.
const reads = 'get getKey getAll getAllKeys getAllRecords count openCursor openKeyCursor'
const interfaces = {
  IDBFactory: ['', 'open deleteDatabase cmp databases'],
  IDBRequest: ['result error source transaction readyState', '', 'success error'],
  IDBOpenDBRequest: ['', '', 'upgradeneeded blocked', 'IDBRequest'],
  IDBDatabase: ['name version objectStoreNames', 'createObjectStore deleteObjectStore transaction close', 'abort close error versionchange'],
  IDBTransaction: ['objectStoreNames mode durability db error', 'objectStore abort commit', 'abort complete error'],
  IDBObjectStore: ['name keyPath indexNames transaction autoIncrement', reads + ' put add delete clear createIndex index deleteIndex'],
  IDBIndex: ['name objectStore keyPath multiEntry unique', reads],
  IDBCursor: ['source direction key primaryKey request', 'advance continue continuePrimaryKey update delete'],
  IDBCursorWithValue: ['value', '', '', 'IDBCursor'],
  IDBKeyRange: ['lower upper lowerOpen upperOpen', 'includes'],
  KeyRangeFactory: ['', 'only lowerBound upperBound bound'],
}
const types = { IDBOpenDBRequest, IDBRequest, IDBDatabase, IDBTransaction, IDBObjectStore,
  IDBIndex, IDBCursorWithValue, IDBCursor, IDBKeyRange }
type Kind = keyof typeof interfaces
type Target = { value: object; kind: Kind }
type Store = { factory: IDBFactory; names: Set<string>; written: number }
const origins = new WeakMap<object, Map<string, Store>>()
const { encode, decode } = recordCodec()

function databaseStore(profile: object, origin: string) {
  let stores = origins.get(profile)
  if (!stores) origins.set(profile, stores = new Map())
  let store = stores.get(origin)
  if (!store) {
    store = { factory: new IDBFactory(), names: new Set(), written: 0 }
    if (origin !== 'null' && stores.size < 64) stores.set(origin, store)
  }
  return store
}

function members(kind: Kind, field: number): string[] {
  const definition = interfaces[kind]
  const parent = definition[3] as Kind | undefined
  return [...(definition[field] || '').split(' ').filter(Boolean), ...parent ? members(parent, field) : []]
}

export function databaseBindings(host: RuntimeHost) {
  const scope = host.database
  const targets = new Map<number, Target>()
  const ids = new WeakMap<object, number>()
  // A transaction is active in its creation task and request callbacks,
  // including their Promise jobs. A timer may run before the backend commits.
  const active = new Set<IDBTransaction>()
  const finished = new WeakSet<IDBTransaction>()
  const pending = new WeakMap<IDBTransaction, number>()
  let store: Store | undefined
  let next = 2

  function expire() {
    for (const { value } of targets.values()) {
      if (value instanceof IDBDatabase) value.close()
      if (value instanceof IDBTransaction) {
        try { value.abort() } catch { /* Already finished. */ }
      }
    }
    targets.clear()
  }
  scope?.signal.addEventListener('abort', expire, { once: true })

  function handle(value: object, kind: Kind) {
    const existing = ids.get(value)
    if (existing && targets.has(existing)) return { handle: existing, kind }
    const id = ++next
    ids.set(value, id)
    if (value instanceof IDBTransaction) active.add(value)
    targets.set(id, { value, kind })
    if (value instanceof IDBRequest || value instanceof IDBTransaction || value instanceof IDBDatabase) {
      for (const type of members(kind, 2)) value.addEventListener(type, (event: Event) => {
        if (event.target !== value) return // Bubbling takes place inside the page.
        if (!scope || scope.signal.aborted) {
          if (value instanceof IDBOpenDBRequest) {
            if (type === 'upgradeneeded') value.transaction?.abort()
            if (type === 'success') value.result?.close()
          }
          return
        }
        if (value instanceof IDBRequest && value.transaction) {
          active.add(value.transaction)
          if (type === 'success' || type === 'error') {
            pending.set(value.transaction, Math.max(0, (pending.get(value.transaction) ?? 0) - 1))
          }
        }
        if (value instanceof IDBTransaction && (type === 'complete' || type === 'abort')) finished.add(value)
        if (value instanceof IDBOpenDBRequest && (type === 'success' || type === 'upgradeneeded') && value.result) handle(value.result, 'IDBDatabase')
        const { bubbles, cancelable } = event
        const { oldVersion, newVersion } = event as IDBVersionChangeEvent
        if (scope.deliver(id, JSON.stringify({ type, bubbles, cancelable, oldVersion, newVersion }))) event.preventDefault()
      })
    }
    return { handle: id, kind }
  }

  function reply(value: unknown, key: string) {
    if (value && typeof value === 'object') {
      if (Array.isArray(value) && value[0] instanceof IDBRecord) {
        return { records: encode(value.map(({ key, primaryKey, value }) => ({ key, primaryKey, value }))) }
      }
      for (const [kind, Type] of Object.entries(types)) if (value instanceof Type) return handle(value, kind as Kind)
      if (key === 'error') return { exception: (value as Error).name }
      if (key === 'objectStoreNames' || key === 'indexNames') return { list: Array.from(value as Iterable<string>) }
    }
    return { data: encode(value) }
  }

  function invoke(id: number, action: string, key: string, input: string, range: number) {
    if (!scope || scope.signal.aborted) throw new DOMException('No database context', 'InvalidStateError')
    store ??= databaseStore(scope.profile, scope.origin)
    if (action === 'release') {
      if (id > 2) targets.delete(id)
      return null
    }
    const target: Target | undefined = id === 1 ? { value: store.factory, kind: 'IDBFactory' }
      : id === 2 ? { value: IDBKeyRange, kind: 'KeyRangeFactory' } : targets.get(id)
    if (!target) throw new TypeError('Illegal invocation')
    const { value, kind } = target
    if (action === 'get' && members(kind, 0).includes(key)) return reply(Reflect.get(value, key), key)
    if (input.length > 1024 * 1024 || targets.size >= 8192) throw new DOMException('Database request limit', 'QuotaExceededError')
    const args = decode(input)
    if (!Array.isArray(args) || args.length > 8) throw new TypeError('Invalid arguments')
    const rename = action === 'set' && key === 'name' && (kind === 'IDBIndex' || kind === 'IDBObjectStore')
    if (!rename && (action !== 'call' || !members(kind, 1).includes(key))) throw new TypeError('Invalid operation')
    // Automatic commit starts at the last request's microtask checkpoint,
    // before the backend's completion task. A pending request can still be aborted.
    if (value instanceof IDBTransaction && !active.has(value) &&
        (key === 'commit' || key === 'abort' && !pending.get(value))) {
      throw new DOMException('Transaction is no longer active', 'InvalidStateError')
    }
    const transaction = value instanceof IDBCursor ? value.request.transaction
      : value instanceof IDBObjectStore ? value.transaction : value instanceof IDBIndex ? value.objectStore.transaction : null
    if (transaction && !active.has(transaction) && !finished.has(transaction) && !['index', 'createIndex', 'deleteIndex'].includes(key)) {
      if (value instanceof IDBObjectStore && !transaction.db.objectStoreNames.contains(value.name) ||
          value instanceof IDBIndex && !value.objectStore.indexNames.contains(value.name)) {
        throw new DOMException('The object store was deleted', 'InvalidStateError')
      }
      throw new DOMException('The transaction is inactive', 'TransactionInactiveError')
    }
    if (key === 'databases') {
      const token = Number(args[0])
      void store.factory.databases().then(list => {
        if (!scope.signal.aborted) scope.deliver(0, JSON.stringify({ token, list }))
      })
      return null
    }
    if (range) {
      const reference = targets.get(Math.abs(range))
      if (reference?.kind !== 'IDBKeyRange' || !reads.split(' ').concat('delete').includes(key)) throw new TypeError('Invalid range')
      if (range < 0) args[0].query = reference.value
      else args[0] = reference.value
    }
    // A full in-memory database must still be readable and deletable. Charge
    // the name once per origin and only charge accepted write requests.
    const first = key === 'open' && !store.names.has(args[0])
    const charge = first || rename || /^(createObjectStore|createIndex|add|put|update)$/.test(key) ? input.length + 128 : 0
    if (store.written + charge > 4 * 1024 * 1024) throw new DOMException('Database write limit', 'QuotaExceededError')
    const result = rename ? Reflect.set(value, key, String(args[0])) : Reflect.apply(Reflect.get(value, key), value, args)
    const request = result instanceof IDBRequest ? result
      : value instanceof IDBCursor && !rename && /^(advance|continue|continuePrimaryKey)$/.test(key) ? value.request : undefined
    if (request?.transaction) pending.set(request.transaction, (pending.get(request.transaction) ?? 0) + 1)
    if (first) store.names.add(args[0])
    store.written += charge
    return rename ? null : reply(result, key)
  }
  return {
    schema: JSON.stringify(interfaces),
    endTask() { active.clear() },
    call(id: number, action: string, key: string, input: string, range: number) {
      try { return JSON.stringify(invoke(id, action, key, input, range)) }
      catch (error) {
        const name = error instanceof DOMException ? error.name : 'TypeError'
        return JSON.stringify({ error: name, message: error instanceof Error ? error.message.slice(0, 256) : '' })
      }
    },
  }
}
