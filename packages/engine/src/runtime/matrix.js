// Geometry Interfaces. Matrices are column-major, as in CSS and Canvas.
// Keep values in internal slots so serialization never invokes expando getters.
(({ measure }, privateSlot) => {
  const slots = privateSlot()
  function dictionary(value) {
    if (value == null) return {}
    if (Object(value) !== value) throw new TypeError('Expected a dictionary')
    return value
  }

  class DOMPointReadOnly {
    constructor(x = 0, y = 0, z = 0, w = 1) { slots.set(this, { values: [+x, +y, +z, +w] }) }
    static fromPoint(point) {
      const { x, y, z, w } = dictionary(point)
      return new this(x, y, z, w)
    }
    matrixTransform(matrix = {}) { return DOMMatrix.fromMatrix(matrix).transformPoint(this) }
    toJSON() { const { x, y, z, w } = this; return { x, y, z, w } }
  }
  class DOMPoint extends DOMPointReadOnly {}

  class DOMRectReadOnly {
    constructor(x = 0, y = 0, width = 0, height = 0) { slots.set(this, { values: [+x, +y, +width, +height] }) }
    static fromRect(rect) {
      const { x, y, width, height } = dictionary(rect)
      return new this(x, y, width, height)
    }
    get top() { return Math.min(this.y, this.y + this.height) }
    get left() { return Math.min(this.x, this.x + this.width) }
    get right() { return Math.max(this.x, this.x + this.width) }
    get bottom() { return Math.max(this.y, this.y + this.height) }
    toJSON() {
      const { x, y, top, left, right, bottom, width, height } = this
      return { x, y, top, left, right, bottom, width, height }
    }
  }
  class DOMRect extends DOMRectReadOnly {}

  class DOMQuad {
    constructor(p1, p2, p3, p4) {
      slots.set(this, { values: [p1, p2, p3, p4].map(p => DOMPoint.fromPoint(p)) })
    }
    static fromRect(rect) {
      const { x, y, width, height } = DOMRect.fromRect(rect)
      return new this({ x, y }, { x: x + width, y }, { x: x + width, y: y + height }, { x, y: y + height })
    }
    static fromQuad(quad) {
      const { p1, p2, p3, p4 } = dictionary(quad)
      return new this(p1, p2, p3, p4)
    }
    getBounds() {
      const points = slots.get(this).values
      const xs = points.map(p => p.x), ys = points.map(p => p.y)
      const x = Math.min(...xs), y = Math.min(...ys)
      return new DOMRect(x, y, Math.max(...xs) - x, Math.max(...ys) - y)
    }
    toJSON() { const { p1, p2, p3, p4 } = this; return { p1, p2, p3, p4 } }
  }

  const flat = [0, 1, 4, 5, 12, 13]
  const aliases = ['a', 'b', 'c', 'd', 'e', 'f']
  const identity = [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
  const fields = identity.map((_, i) => 'm' + (1 + (i >> 2)) + (1 + i % 4))
  const radians = angle => angle * Math.PI / 180
  function sequence(input) {
    if (input === undefined) return { values: identity.slice(), is2D: true }
    let values
    if (input !== null && typeof input === 'object' && input[Symbol.iterator]) values = Array.from(input, n => +n)
    else {
      values = JSON.parse(measure(0, 'matrix:' + JSON.stringify(String(input))))
      if (!values) throw new DOMException('Invalid transform list', 'SyntaxError')
    }
    if (values.length === 16) return { values, is2D: false }
    if (values.length !== 6) throw new TypeError('Expected 6 or 16 numbers')
    const result = identity.slice()
    flat.forEach((i, j) => { result[i] = values[j] })
    return { values: result, is2D: true }
  }
  function init(input, only2D = false) {
    const dict = dictionary(input)
    const entries = {}
    for (const name of aliases.concat(only2D ? flat.map(i => fields[i]) : fields)) {
      const value = dict[name]
      if (value !== undefined) entries[name] = +value
    }
    const values = fields.map((name, i) => entries[name] ?? identity[i])
    for (const [i, name] of aliases.entries()) {
      const index = flat[i], a = entries[name], b = entries[fields[index]]
      if (a === undefined) continue
      if (b !== undefined && a !== b && !(Number.isNaN(a) && Number.isNaN(b))) throw new TypeError('Conflicting matrix entries')
      if (b === undefined) values[index] = a
    }
    const planar = values.every((n, i) => flat.includes(i) || n === identity[i])
    const is2D = only2D || dict.is2D === undefined ? planar : !!dict.is2D
    if (is2D && !planar) throw new TypeError('Matrix is not 2D')
    return { values, is2D }
  }

  function product(a, b) {
    const values = []
    for (let column = 0; column < 16; column += 4) for (let row = 0; row < 4; row++) {
      values.push(a[row] * b[column] + a[row + 4] * b[column + 1] + a[row + 8] * b[column + 2] + a[row + 12] * b[column + 3])
    }
    return values
  }

  function multiply(matrix, other, pre = false) {
    const state = slots.get(matrix)
    state.values = pre ? product(other.values, state.values) : product(state.values, other.values)
    state.is2D &&= other.is2D
    return matrix
  }

  class DOMMatrixReadOnly {
    constructor(input) { slots.set(this, sequence(input)) }
    static fromMatrix(input) {
      const result = new this()
      slots.set(result, init(input))
      return result
    }
    static fromFloat32Array(input) {
      if (!(input instanceof Float32Array)) throw new TypeError('Expected a Float32Array')
      return new this(input)
    }
    static fromFloat64Array(input) {
      if (!(input instanceof Float64Array)) throw new TypeError('Expected a Float64Array')
      return new this(input)
    }
    get is2D() { return slots.get(this).is2D }
    get isIdentity() { return slots.get(this).values.every((n, i) => n === identity[i]) }
    toFloat32Array() { return new Float32Array(slots.get(this).values) }
    toFloat64Array() { return new Float64Array(slots.get(this).values) }
    transformPoint(point) {
      const { x, y, z, w } = DOMPoint.fromPoint(point)
      const { values: m, is2D } = slots.get(this)
      if (is2D && z === 0 && w === 1) return new DOMPoint(m[0] * x + m[4] * y + m[12], m[1] * x + m[5] * y + m[13])
      const row = i => m[i] * x + m[i + 4] * y + m[i + 8] * z + m[i + 12] * w
      return new DOMPoint(row(0), row(1), row(2), row(3))
    }
    scaleNonUniform(x = 1, y = 1) { return this.scale(x, y) }
    flipX() { return this.scale(-1, 1) }
    flipY() { return this.scale(1, -1) }
    inverse() { return copy(this).invertSelf() }
    toString() {
      const { values, is2D } = slots.get(this)
      if (!values.every(Number.isFinite)) throw new DOMException('Non-finite matrix', 'InvalidStateError')
      return is2D ? 'matrix(' + flat.map(i => values[i]).join(', ') + ')' : 'matrix3d(' + values.join(', ') + ')'
    }
    toJSON() {
      const result = {}
      for (const name of aliases.concat(fields, 'is2D', 'isIdentity')) result[name] = this[name]
      return result
    }
  }

  function copy(matrix) {
    const { values, is2D } = slots.get(matrix)
    const result = new DOMMatrix()
    slots.set(result, { values: values.slice(), is2D })
    return result
  }
  class DOMMatrix extends DOMMatrixReadOnly {
    multiplySelf(other = {}) { return multiply(this, init(other)) }
    preMultiplySelf(other = {}) { return multiply(this, init(other), true) }
    translateSelf(x = 0, y = 0, z = 0) {
      return multiply(this, init({ e: x, f: y, m43: z }))
    }
    scaleSelf(x = 1, y = x, z = 1, ox = 0, oy = 0, oz = 0) {
      this.translateSelf(ox, oy, oz)
      multiply(this, init({ a: x, d: y, m33: z }))
      return this.translateSelf(-ox, -oy, -oz)
    }
    scale3dSelf(scale = 1, ox = 0, oy = 0, oz = 0) { return this.scaleSelf(scale, scale, scale, ox, oy, oz) }
    rotateSelf(x = 0, y, z) {
      if (y === undefined && z === undefined) { z = x; x = 0 }
      if (z !== undefined && +z !== 0) this.rotateAxisAngleSelf(0, 0, 1, z)
      if (y !== undefined && +y !== 0) this.rotateAxisAngleSelf(0, 1, 0, y)
      if (+x !== 0) this.rotateAxisAngleSelf(1, 0, 0, x)
      return this
    }
    rotateFromVectorSelf(x = 0, y = 0) { return this.rotateSelf(Math.atan2(y, x) * 180 / Math.PI) }
    rotateAxisAngleSelf(x = 0, y = 0, z = 0, angle = 0) {
      const length = Math.hypot(x, y, z)
      if (length === 0) return this
      x /= length; y /= length; z /= length
      const c = Math.cos(radians(angle)), s = Math.sin(radians(angle)), t = 1 - c
      if (x === 0 && y === 0) return multiply(this, init({ a: c, b: s * z, c: -s * z, d: c }))
      return multiply(this, { is2D: false, values: [
        t * x * x + c, t * x * y + s * z, t * x * z - s * y, 0,
        t * x * y - s * z, t * y * y + c, t * y * z + s * x, 0,
        t * x * z + s * y, t * y * z - s * x, t * z * z + c, 0,
        0, 0, 0, 1,
      ] })
    }
    skewXSelf(angle = 0) { return multiply(this, init({ c: Math.tan(radians(angle)) })) }
    skewYSelf(angle = 0) { return multiply(this, init({ b: Math.tan(radians(angle)) })) }
    invertSelf() {
      const state = slots.get(this)
      // A pure translation can be inverted exactly without a pivot or division.
      if (state.values.every((n, i) => (i >= 12 && i <= 14) || n === identity[i])) {
        for (const i of [12, 13, 14]) state.values[i] = -state.values[i]
        return this
      }
      // Gauss-Jordan elimination on the four columns and an identity matrix.
      const rows = [0, 4, 8, 12].map(i => state.values.slice(i, i + 4).concat(identity.slice(i, i + 4)))
      for (let i = 0; i < 4; i++) {
        let pivot = i
        for (let j = i + 1; j < 4; j++) if (Math.abs(rows[j][i]) > Math.abs(rows[pivot][i])) pivot = j
        const divisor = rows[pivot][i]
        if (!divisor) {
          state.values.fill(NaN)
          state.is2D = false
          return this
        }
        ;[rows[i], rows[pivot]] = [rows[pivot], rows[i]]
        rows[i] = rows[i].map(n => n / divisor)
        for (let j = 0; j < 4; j++) if (j !== i) {
          const factor = rows[j][i]
          rows[j] = rows[j].map((n, k) => n - factor * rows[i][k])
        }
      }
      state.values = rows.flatMap(row => row.slice(4))
      return this
    }
    setMatrixValue(value) { slots.set(this, sequence(String(value))); return this }
  }

  for (const name of ['multiply', 'translate', 'scale', 'scale3d', 'rotate', 'rotateFromVector', 'rotateAxisAngle', 'skewX', 'skewY']) {
    Object.defineProperty(DOMMatrixReadOnly.prototype, name, {
      configurable: true, enumerable: true, writable: true,
      value(...args) { return copy(this)[name + 'Self'](...args) },
    })
  }

  function coordinates(base, derived, names, indices = []) {
    names.forEach((name, i) => {
      const index = indices[i] ?? i
      const descriptor = { enumerable: true, configurable: true, get() { return slots.get(this).values[index] } }
      Object.defineProperty(base.prototype, name, descriptor)
      if (!derived) return
      descriptor.set = function (value) {
        const state = slots.get(this)
        state.values[index] = +value
        if (state.is2D && !flat.includes(index) && state.values[index] !== identity[index]) state.is2D = false
      }
      Object.defineProperty(derived.prototype, name, descriptor)
    })
  }
  coordinates(DOMPointReadOnly, DOMPoint, ['x', 'y', 'z', 'w'])
  coordinates(DOMRectReadOnly, DOMRect, ['x', 'y', 'width', 'height'])
  coordinates(DOMQuad, null, ['p1', 'p2', 'p3', 'p4'])
  coordinates(DOMMatrixReadOnly, DOMMatrix, fields)
  coordinates(DOMMatrixReadOnly, DOMMatrix, aliases, flat)
  const types = { DOMPointReadOnly, DOMPoint, DOMRectReadOnly, DOMRect, DOMQuad, DOMMatrixReadOnly, DOMMatrix }
  for (const [name, Type] of Object.entries(types)) {
    Object.defineProperty(Type.prototype, Symbol.toStringTag, { configurable: true, value: name })
  }
  for (const [name, value] of Object.entries({ ...types, WebKitCSSMatrix: DOMMatrix })) {
    Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
  }

  function serialize(value) {
    const state = slots.get(value)
    if (!state) return
    const name = Object.keys(types).findLast(key => value instanceof types[key])
    const data = value instanceof DOMQuad ? state.values.map(p => slots.get(p).values)
      : state.is2D ? identity.map((n, i) => flat.includes(i) ? state.values[i] : n) : state.values
    return { '\0': name, values: data, is2D: state.is2D }
  }
  function restore(data) {
    const Type = types[data['\0']]
    if (!Object.hasOwn(types, data['\0'])) throw new DOMException('Unknown geometry type', 'DataCloneError')
    const result = new Type()
    const values = Type === DOMQuad ? data.values.map(v => new DOMPoint(...v)) : data.values.slice()
    slots.set(result, { values, is2D: data.is2D })
    return result
  }
  return { serialize, restore, matrix2D(value) {
    const { values } = init(value, true)
    return flat.map(i => values[i])
  } }
})
