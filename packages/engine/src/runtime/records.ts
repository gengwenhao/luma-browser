// The same codec runs on both sides of the QuickJS boundary. Encode data,
// never a constructor name to look up on the host or a reference to a native object.
export function recordCodec(platform?: { serialize(value: object): object | undefined; restore(value: object): object }) {
  const views: Array<new (buffer: ArrayBuffer, offset: number, length: number) => ArrayBufferView> = [
    Int8Array, Uint8Array, Uint8ClampedArray, Int16Array, Uint16Array, Int32Array, Uint32Array,
    Float32Array, Float64Array, BigInt64Array, BigUint64Array, DataView]
  const fail = (): never => { throw new DOMException('Value cannot be stored', 'DataCloneError') }
  const limit = 65536
  const errors = [Error, TypeError, EvalError, RangeError, ReferenceError, SyntaxError, URIError]

  function encode(input: unknown) {
    const seen = new Map<object, number>()
    const entries: unknown[][] = []
    function pack(value: unknown): unknown {
      if (typeof value === 'number' && Object.is(value, -0)) return ['number', '-0']
      if (value === undefined) return ['undefined']
      if (typeof value === 'number' && !Number.isFinite(value)) return ['number', String(value)]
      if (typeof value === 'bigint') return ['bigint', String(value)]
      if (typeof value === 'function' || typeof value === 'symbol') return fail()
      if (value === null || typeof value !== 'object') return value
      const cached = seen.get(value)
      if (cached != null) return [cached]
      const id = entries.length
      if (id >= limit) return fail()
      seen.set(value, id)
      entries.push([])
      const special = platform?.serialize(value)
      if (special) entries[id] = ['object', Object.entries(special).map(([key, item]) => [key, pack(item)])]
      else if (value instanceof Date) entries[id] = ['date', pack(value.getTime())]
      else if (value instanceof RegExp) entries[id] = ['regexp', value.source, value.flags]
      else if (value instanceof Error) entries[id] = ['error', value.name, value.message]
      else if (value instanceof Number || value instanceof String || value instanceof Boolean || value instanceof BigInt) {
        entries[id] = ['boxed', pack(value.valueOf())]
      }
      else if (value instanceof Map) entries[id] = ['map', Array.from(value, ([k, v]) => [pack(k), pack(v)])]
      else if (value instanceof Set) entries[id] = ['set', Array.from(value, pack)]
      else if (value instanceof ArrayBuffer) {
        const bytes = new Uint8Array(value)
        let binary = ''
        for (let i = 0; i < bytes.length; i += 4096) binary += String.fromCharCode(...bytes.subarray(i, i + 4096))
        entries[id] = ['buffer', btoa(binary)]
      } else if (ArrayBuffer.isView(value)) {
        entries[id] = ['view', views.findIndex(Type => value instanceof Type), pack(value.buffer), value.byteOffset,
          value instanceof DataView ? value.byteLength : value.byteLength / (value as Uint8Array).BYTES_PER_ELEMENT]
      } else {
        const array = Array.isArray(value)
        if (!array && Object.prototype.toString.call(value) !== '[object Object]') return fail()
        // Reserve the empty-NUL property for platform objects, without losing
        // ordinary properties that already start with a NUL.
        const keys = Object.keys(value).map(key => [platform && key.startsWith('\0') ? '\0' + key : key, pack(Reflect.get(value, key))])
        entries[id] = array ? ['array', keys, value.length] : ['object', keys]
      }
      return [id]
    }
    const root = pack(input)
    return JSON.stringify([root, entries])
  }

  function decode(text: string) {
    const [root, entries] = JSON.parse(text)
    if (!Array.isArray(entries) || entries.length > limit) return fail()
    const values = new Map<number, unknown>()
    let slots = limit
    function unpack(value: unknown): unknown {
      if (!Array.isArray(value)) return value
      const [id, scalar] = value
      if (id === 'number') return Number(scalar)
      if (id === 'undefined') return undefined
      if (id === 'bigint') return BigInt(scalar)
      if (values.has(id)) return values.get(id)
      if (!Number.isInteger(id) || id < 0 || id >= entries.length) return fail()
      const [type, data, arg, offset, size] = entries[id]
      let result: unknown
      if (type === 'object' || type === 'array') {
        if (type === 'array' && (!Number.isInteger(arg) || arg < 0 || (slots -= arg) < 0)) return fail()
        result = type === 'object' ? {} : new Array(arg)
        values.set(id, result)
        for (const [key, child] of data) {
          if (typeof key !== 'string') return fail()
          const name = platform && key.startsWith('\0\0') ? key.slice(1) : key
          Object.defineProperty(result, name, { value: unpack(child), writable: true, enumerable: true, configurable: true })
        }
        if (platform && data.some(([key]: string[]) => key === '\0')) result = platform.restore(result as object)
      } else if (type === 'map') {
        const map = new Map()
        values.set(id, map)
        for (const [k, v] of data) map.set(unpack(k), unpack(v))
        result = map
      } else if (type === 'set') {
        const set = new Set()
        values.set(id, set)
        for (const item of data) set.add(unpack(item))
        result = set
      } else if (type === 'date') result = new Date(Number(unpack(data)))
      else if (type === 'boxed') result = Object(unpack(data))
      else if (type === 'error') {
        const Type = errors.find(Type => Type.name === data) ?? Error
        result = new Type(arg)
      }
      else if (type === 'regexp') result = new RegExp(data, arg)
      else if (type === 'buffer') result = Uint8Array.from(atob(data), ch => ch.charCodeAt(0)).buffer
      else if (type === 'view') {
        const buffer = unpack(arg)
        if (!(buffer instanceof ArrayBuffer) || !Number.isInteger(data) || !views[data]) return fail()
        result = new views[data](buffer, offset, size)
      } else return fail()
      values.set(id, result)
      return result
    }
    return unpack(root)
  }
  return { encode, decode }
}
