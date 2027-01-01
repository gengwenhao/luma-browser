// Canvas paths and pixel arrays belong to the current realm. The renderer
// owns the bitmap and drawing state, including transforms and clipping.
(({ canvas: command }, ids, privateSlot, shapes) => {
  const contexts = privateSlot()
  const bitmaps = privateSlot()
  const paths = privateSlot()
  const owner = privateSlot()
  const maxPixels = 4 * 1024 * 1024
  function draw(target, op, args = [], source, bytes) {
    const id = ids.get(target)
    if (!id) throw new TypeError('Expected a canvas')
    const value = bytes ? command(id, op, JSON.stringify(args), 0, bytes) : command(id, op, JSON.stringify(args), ids.get(source) ?? 0)
    if (typeof value !== 'string') return value
    const reply = JSON.parse(value)
    if (reply?.error === 'TypeError') throw new TypeError('Invalid ' + op)
    if (reply?.error) throw new DOMException('Cannot perform ' + op, reply.error)
    return reply
  }

  function long(value) {
    const n = Math.trunc(+value)
    if (!(n >= -2147483648 && n < 2147483648)) throw new TypeError('Expected a finite integer')
    return n
  }
  function checkSize(width, height) {
    if (!width || !height) throw new DOMException('Empty image', 'IndexSizeError')
    if (width * height > maxPixels) throw new RangeError('Image too large')
  }
  class ImageData {
    constructor(data, width, height, options) {
      if (arguments.length < 2) throw new TypeError('ImageData requires dimensions')
      const supplied = data instanceof Uint8ClampedArray || data instanceof Float16Array
      if (!supplied && height !== undefined && typeof height !== 'object') throw new TypeError('Expected an RGBA array')
      if (!supplied || typeof height === 'object') options = height
      const colorSpace = options?.colorSpace ?? 'srgb', pixelFormat = options?.pixelFormat ?? 'rgba-unorm8'
      if (!['srgb', 'display-p3'].includes(colorSpace)) throw new TypeError('Invalid color space')
      if (!['rgba-unorm8', 'rgba-float16'].includes(pixelFormat)) throw new TypeError('Invalid pixel format')
      const Type = pixelFormat === 'rgba-float16' ? Float16Array : Uint8ClampedArray
      if (supplied) {
        if (!(data instanceof Type)) throw new DOMException('Pixel format mismatch', 'InvalidStateError')
        width = +width >>> 0
        if (!data.length || data.length % 4) throw new DOMException('Invalid pixel data', 'InvalidStateError')
        if (height === undefined || typeof height === 'object') {
          height = data.length / 4 / width
        }
        height = +height >>> 0
        if (data.length !== width * height * 4) throw new DOMException('Invalid image dimensions', 'IndexSizeError')
        checkSize(width, height)
      } else {
        height = +width >>> 0
        width = +data >>> 0
        checkSize(width, height)
        data = new Type(width * height * 4)
      }
      for (const [key, value] of Object.entries({ data, width, height, colorSpace, pixelFormat })) {
        Object.defineProperty(this, key, { value, enumerable: true })
      }
    }
  }

  class Path2D {
    constructor(input) {
      const list = input instanceof Path2D ? paths.get(input).slice() : input === undefined ? [] : [['svg', String(input)]]
      paths.set(this, list)
    }
    addPath(other, matrix) {
      if (!paths.has(other)) throw new TypeError('Expected a Path2D')
      const transform = shapes.matrix2D(matrix)
      if (transform.every(Number.isFinite)) paths.get(this).push(['addPath', paths.get(other).slice(), transform])
    }
  }
  const paints = privateSlot()
  const wrappers = new Map()
  const released = new FinalizationRegistry(id => {
    if (wrappers.get(id)?.deref()) return
    wrappers.delete(id)
    command(0, 'releasePaint', String(id), 0)
  })
  function paint(canvas, value) {
    if (!value || typeof value !== 'object') return value
    const { id, pattern } = value
    const current = wrappers.get(id)?.deref()
    if (current) return current
    const result = Object.create(pattern ? CanvasPattern.prototype : CanvasGradient.prototype)
    paints.set(result, { canvas, id })
    wrappers.set(id, new WeakRef(result))
    released.register(result, id)
    return result
  }
  class CanvasGradient {
    constructor() { throw new TypeError('Illegal constructor') }
    addColorStop(offset, color) {
      if (arguments.length < 2 || !Number.isFinite(offset = +offset)) throw new TypeError('Expected offset and color')
      if (offset < 0 || offset > 1) throw new DOMException('Invalid color stop', 'IndexSizeError')
      const { canvas, id } = paints.get(this)
      draw(canvas, 'addColorStop', [id, offset, String(color)])
    }
  }
  class CanvasPattern {
    constructor() { throw new TypeError('Illegal constructor') }
    setTransform(matrix) {
      const { canvas, id } = paints.get(this)
      const values = shapes.matrix2D(matrix)
      if (values.every(Number.isFinite)) draw(canvas, 'patternTransform', [id, ...values])
    }
  }
  class TextMetrics { constructor() { throw new TypeError('Illegal constructor') } }
  class CanvasRenderingContext2D {
    constructor() { throw new TypeError('Illegal constructor') }
    get canvas() { return owner.get(this) }
    createPattern(image, repetition) {
      if (arguments.length < 2) throw new TypeError('Expected image and repetition')
      if (image instanceof ImageBitmap) image = bitmapSource(image)
      if (!(image instanceof HTMLCanvasElement || image instanceof HTMLImageElement || image instanceof SVGImageElement)) throw new TypeError('Expected image')
      const repeat = (repetition === null ? '' : String(repetition)) || 'repeat'
      if (!['repeat', 'repeat-x', 'repeat-y', 'no-repeat'].includes(repeat)) throw new DOMException('Invalid repeat', 'SyntaxError')
      return paint(this.canvas, draw(this.canvas, 'createPattern', [repeat], image))
    }
    getContextAttributes() { return draw(this.canvas, 'getContextAttributes') }
    createImageData(width, height, options) {
      if (!owner.has(this)) throw new TypeError('Illegal invocation')
      if (arguments.length === 1) {
        if (!(width instanceof ImageData)) throw new TypeError('Expected ImageData')
        return new ImageData(width.width, width.height, width)
      }
      return new ImageData(Math.abs(long(width)), Math.abs(long(height)), options)
    }
    getImageData(sx, sy, sw, sh, options) {
      let x = long(sx), y = long(sy), width = long(sw), height = long(sh)
      if (width < 0) { x += width; width = -width }
      if (height < 0) { y += height; height = -height }
      checkSize(width, height)
      const float = options?.pixelFormat === 'rgba-float16'
      const bytes = draw(this.canvas, 'getImageData', [x, y, width, height, options?.colorSpace ?? 'srgb', float])
      if (!bytes) return new ImageData(width, height, options)
      const data = float ? new Float16Array(new Float32Array(bytes)) : new Uint8ClampedArray(bytes)
      return new ImageData(data, width, height, options)
    }
    putImageData(image, ...coords) {
      if (!(image instanceof ImageData) || ![2, 6].includes(coords.length)) throw new TypeError('Invalid pixel arguments')
      const { width, height, data } = image
      if (data.buffer.detached) throw new DOMException('Detached pixel data', 'InvalidStateError')
      const float = data instanceof Float16Array
      const buffer = float ? new Float32Array(data).buffer : data.byteLength === data.buffer.byteLength ? data.buffer : data.slice().buffer
      draw(this.canvas, 'putImageData', [width, height, image.colorSpace, float, ...coords.map(long)], null, buffer)
    }
    drawImage(image, ...coords) {
      if (image instanceof ImageBitmap) image = bitmapSource(image)
      if (!(image instanceof HTMLCanvasElement || image instanceof HTMLImageElement || image instanceof SVGImageElement) || ![2, 4, 8].includes(coords.length)) {
        throw new TypeError('Invalid drawImage arguments')
      }
      const args = coords.map(Number)
      if (args.every(Number.isFinite)) draw(this.canvas, 'drawImage', args, image)
    }
    measureText(text) {
      const metrics = Object.create(TextMetrics.prototype)
      return Object.assign(metrics, draw(this.canvas, 'measureText', [String(text)]))
    }
    getTransform() { return new DOMMatrix(draw(this.canvas, 'getTransform') ?? undefined) }
    setTransform(...args) {
      const next = args.length <= 1 ? shapes.matrix2D(args[0]) : args.map(Number)
      if (next.length !== 6) throw new TypeError('Expected a matrix or six numbers')
      if (next.every(Number.isFinite)) draw(this.canvas, 'setTransform', next)
    }
    setLineDash(segments) {
      const list = Array.from(segments, Number)
      if (list.every(n => Number.isFinite(n) && n >= 0)) draw(this.canvas, 'setLineDash', [list])
    }
    getLineDash() { return draw(this.canvas, 'getLineDash') ?? [] }
  }
  const proto = CanvasRenderingContext2D.prototype
  for (const [key, length] of Object.entries({ createLinearGradient: 4, createRadialGradient: 6, createConicGradient: 3 })) {
    proto[key] = function (...input) {
      const args = input.slice(0, length).map(Number)
      if (args.length !== length || !args.every(Number.isFinite)) throw new TypeError('Invalid gradient coordinates')
      if (length === 6 && (args[2] < 0 || args[5] < 0)) throw new DOMException('Negative radius', 'IndexSizeError')
      return paint(this.canvas, draw(this.canvas, key, args))
    }
  }
  const numbers = ['lineWidth', 'miterLimit', 'lineDashOffset', 'shadowBlur', 'shadowOffsetX', 'shadowOffsetY', 'globalAlpha']
  const strings = ['fillStyle', 'strokeStyle', 'lineJoin', 'lineCap', 'shadowColor', 'globalCompositeOperation',
    'imageSmoothingQuality', 'font', 'fontKerning', 'textBaseline', 'textAlign', 'direction', 'letterSpacing', 'wordSpacing', 'filter']
  for (const key of numbers.concat(strings, 'imageSmoothingEnabled')) {
    Object.defineProperty(proto, key, {
      configurable: true, enumerable: true,
      get() { return paint(this.canvas, draw(this.canvas, 'get', [key])) },
      set(value) {
        if ((key === 'fillStyle' || key === 'strokeStyle') && value && typeof value === 'object' && paints.has(value)) {
          return draw(this.canvas, 'set', [key, paints.get(value).id])
        }
        const next = key === 'imageSmoothingEnabled' ? !!value : numbers.includes(key) ? +value : String(value)
        if ((key === 'fillStyle' || key === 'strokeStyle' || key === 'shadowColor') && /currentcolor|light-dark\(/i.test(next)) {
          const style = getComputedStyle(this.canvas)
          draw(this.canvas, 'set', [key, next.replace(/\bcurrentcolor\b/gi, style.color || 'black'), style.colorScheme])
        } else if (typeof next !== 'number' || Number.isFinite(next)) draw(this.canvas, 'set', [key, next])
      },
    })
  }
  const pathOps = { moveTo: 2, lineTo: 2, rect: 4, roundRect: 4, arc: 5, arcTo: 5, ellipse: 7, bezierCurveTo: 6, quadraticCurveTo: 4, closePath: 0 }
  for (const [key, count] of Object.entries({ ...pathOps, beginPath: 0, save: 0, restore: 0, reset: 0,
    scale: 2, translate: 2, rotate: 1, transform: 6, resetTransform: 0, fillRect: 4, strokeRect: 4, clearRect: 4 })) {
    const method = function (...input) {
      if (input.length < count) throw new TypeError('Missing drawing arguments')
      const args = input.slice(0, count).map(Number)
      if (!args.every(Number.isFinite)) return
      if (key === 'arc' || key === 'ellipse') args.push(!!input[count])
      if (key === 'arc' && args[2] < 0 || key === 'arcTo' && args[4] < 0 || key === 'ellipse' && (args[2] < 0 || args[3] < 0)) {
        throw new DOMException('Negative radius', 'IndexSizeError')
      }
      if (key === 'roundRect') {
        const radii = [].concat(input[4] ?? 0).map(Number)
        if (!radii.length || radii.length > 4 || radii.some(r => r < 0)) throw new RangeError('Invalid radii')
        if (!radii.every(Number.isFinite)) return
        args.push(radii)
      }
      if (this instanceof Path2D) paths.get(this).push([key, ...args])
      else draw(this.canvas, key, args)
    }
    proto[key] = method
    if (Object.hasOwn(pathOps, key)) Path2D.prototype[key] = method
  }
  for (const key of ['fill', 'stroke', 'clip', 'isPointInPath', 'isPointInStroke']) proto[key] = function (...input) {
    const args = input[0] instanceof Path2D ? [paths.get(input.shift())] : []
    if (key.startsWith('isPoint')) {
      const x = +input.shift(), y = +input.shift()
      if (!Number.isFinite(x) || !Number.isFinite(y)) return false
      args.push(x, y)
    }
    if (input[0] !== undefined && !key.toLowerCase().includes('stroke')) {
      if (!['nonzero', 'evenodd'].includes(input[0])) throw new TypeError('Invalid fill rule')
      args.push(input[0])
    }
    const result = draw(this.canvas, key, args)
    if (key.startsWith('isPoint')) return !!result
  }
  for (const key of ['fillText', 'strokeText']) proto[key] = function (text, x, y, width) {
    const coords = [+x, +y]
    if (width !== undefined) coords.push(+width)
    if (coords.every(Number.isFinite) && !(width <= 0)) draw(this.canvas, key, [String(text), ...coords])
  }

  const canvas = HTMLCanvasElement.prototype
  for (const key of ['width', 'height']) Object.defineProperty(canvas, key, {
    configurable: true, enumerable: true,
    get() { return draw(this, 'size')?.[key] ?? (key === 'width' ? 300 : 150) },
    set(value) { this.setAttribute(key, +value >>> 0) },
  })
  canvas.getContext = function (type, options) {
    if (!arguments.length) throw new TypeError('Missing context type')
    if (type !== '2d') return null
    if (!contexts.has(this)) {
      if (!draw(this, 'context', [options?.alpha !== false, options?.colorSpace, options?.colorType]) && this.width && this.height) return null
      const context = Object.create(proto)
      contexts.set(this, context)
      owner.set(context, this)
    }
    return contexts.get(this)
  }
  canvas.toDataURL = function (type = 'image/png', quality) {
    const args = [String(type).toLowerCase()]
    if (typeof quality === 'number' && quality >= 0 && quality <= 1) args.push(quality)
    return draw(this, 'toDataURL', args) ?? 'data:,'
  }
  canvas.toBlob = function (callback, type, quality) {
    if (typeof callback !== 'function') throw new TypeError('Expected a callback')
    const url = this.toDataURL(type, quality)
    const blob = url === 'data:,' ? null : new Blob([Uint8Array.from(atob(url.slice(url.indexOf(',') + 1)), c => c.charCodeAt(0))],
      { type: url.slice(5, url.indexOf(';')) })
    setTimeout(() => callback(blob))
  }
  function bitmapSource(bitmap) {
    const source = bitmaps.get(bitmap)
    if (!source) throw new DOMException('Closed bitmap', 'InvalidStateError')
    return source
  }
  class ImageBitmap {
    constructor() { throw new TypeError('Illegal constructor') }
    get width() { return bitmaps.get(this)?.width ?? 0 }
    get height() { return bitmaps.get(this)?.height ?? 0 }
    close() {
      const source = bitmaps.get(this)
      if (source) source.width = 0
      bitmaps.delete(this)
    }
  }
  globalThis.createImageBitmap = async function (source, ...args) {
    if (source instanceof ImageBitmap) source = bitmapSource(source)
    const options = args.length === 1 || args.length === 5 ? args.pop() : undefined
    if (args.length && args.length !== 4) throw new TypeError('Expected a crop rectangle')
    const [sx, sy, sw, sh] = args.length ? args.map(long) : [0, 0, source.naturalWidth ?? source.width, source.naturalHeight ?? source.height]
    const width = Math.abs(sw), height = Math.abs(sh)
    if (!width || !height) throw new DOMException('Empty image', 'InvalidStateError')
    const w = options?.resizeWidth ?? Math.ceil(width * (options?.resizeHeight ?? height) / height)
    const h = options?.resizeHeight ?? Math.ceil(height * w / width)
    checkSize(w, h)
    const output = document.createElement('canvas')
    output.width = w
    output.height = h
    const settings = source instanceof ImageData ? { colorSpace: source.colorSpace,
      colorType: source.pixelFormat === 'rgba-float16' ? 'float16' : 'unorm8' } : undefined
    const ctx = output.getContext('2d', settings)
    if (!ctx) throw new DOMException('Image allocation failed', 'InvalidStateError')
    const x = Math.min(sx, sx + sw), y = Math.min(sy, sy + sh)
    if (options?.imageOrientation === 'flipY') { ctx.translate(0, h); ctx.scale(1, -1) }
    if (source instanceof ImageData && w === width && h === height && options?.imageOrientation !== 'flipY') {
      ctx.putImageData(source, -x, -y)
    } else {
      if (source instanceof ImageData) {
        const copy = document.createElement('canvas')
        copy.width = source.width
        copy.height = source.height
        copy.getContext('2d', settings).putImageData(source, 0, 0)
        source = copy
      }
      ctx.drawImage(source, x, y, width, height, 0, 0, w, h)
    }
    const bitmap = Object.create(ImageBitmap.prototype)
    bitmaps.set(bitmap, output)
    return bitmap
  }
  const types = { ImageData, ImageBitmap, TextMetrics, Path2D, CanvasRenderingContext2D, CanvasGradient, CanvasPattern }
  for (const [name, Type] of Object.entries(types)) Object.defineProperty(Type.prototype, Symbol.toStringTag, { value: name, configurable: true })
  Object.assign(globalThis, types)
})
