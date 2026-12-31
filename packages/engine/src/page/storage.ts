// The engine lives for one profile session. A tab has its own shorter-lived sessionStorage.
const scopes = new WeakMap<object, Map<string, Map<string, string>>>()

function area(scope: object, origin: string) {
  let storage = scopes.get(scope)
  if (!storage) {
    storage = new Map()
    scopes.set(scope, storage)
  }
  let data = storage.get(origin)
  if (!data) {
    data = new Map()
    if (storage.size < 64) storage.set(origin, data)
  }
  return data
}

export function pageStorage(profile: object, tab: object, address?: string) {
  const origin = address && new URL(address).origin
  const local = origin ? area(profile, origin) : new Map<string, string>()
  const session = origin ? area(tab, origin) : new Map<string, string>()
  return (persistent: boolean, op: string, key: string, value: string) => {
    const data = persistent ? local : session
    if (op === 'get') return data.get(key) ?? null
    if (op === 'keys') return JSON.stringify([...data.keys()])
    if (op === 'clear') data.clear()
    if (op === 'remove') data.delete(key)
    if (op === 'set') {
      let size = key.length + value.length
      for (const [k, v] of data) if (k !== key) size += k.length + v.length
      if (size > 256 * 1024 || (!data.has(key) && data.size >= 1024)) throw new Error('Storage quota exceeded')
      data.set(key, value)
    }
    return null
  }
}
