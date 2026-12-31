// A VM-local module. Only the loader, never the host bridge, is imported by page modules.
export let load

export function install({ loadModule }) {
  if (load) throw new TypeError('Already initialized')
  let next = 0
  const pending = new Map()
  load = (base, specifier) => new Promise((resolve, reject) => {
    const id = ++next
    if (pending.size >= 128) throw new TypeError('Too many pending imports')
    try { loadModule(id, String(base), String(specifier)) }
    catch { throw new TypeError('Invalid module request') }
    pending.set(id, { resolve, reject })
  })
  return (id, url) => {
    const entry = pending.get(id)
    if (!entry) return
    pending.delete(id)
    if (!url) entry.reject(new TypeError('Module unavailable'))
    else entry.resolve(import(url))
  }
}
