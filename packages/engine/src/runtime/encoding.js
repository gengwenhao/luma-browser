// Copy only the view's byte range. Encoded strings can contain embedded NULs.
(({ encode, decode, base64, random, uuid }) => {
  class TextEncoder {
    get encoding() { return 'utf-8' }
    encode(value = '') { return new Uint8Array(encode(JSON.stringify(String(value)))) }
    encodeInto(value, destination) {
      if (!(destination instanceof Uint8Array)) throw new TypeError('Expected Uint8Array')
      const text = String(value)
      const bytes = this.encode(text)
      let written = Math.min(bytes.length, destination.byteLength)
      while (written < bytes.length && (bytes[written] & 192) === 128) written--
      destination.set(bytes.subarray(0, written))
      const read = written === bytes.length ? text.length : new TextDecoder('utf-8', {ignoreBOM:true}).decode(destination.subarray(0, written)).length
      return { read, written }
    }
  }
  let next = 1
  class TextDecoder {
    #id = next++
    #encoding
    #fatal
    #ignoreBOM
    constructor(label = 'utf-8', options = {}) {
      this.#fatal = !!options.fatal
      this.#ignoreBOM = !!options.ignoreBOM
      try { this.#encoding = decode(0, null, String(label), Number(this.#fatal), Number(this.#ignoreBOM)) }
      catch { throw new RangeError('Unsupported encoding') }
    }
    get encoding() { return this.#encoding }
    get fatal() { return this.#fatal }
    get ignoreBOM() { return this.#ignoreBOM }
    decode(input = new ArrayBuffer(0), options = {}) {
      if (ArrayBuffer.isView(input)) input = input.buffer.slice(input.byteOffset, input.byteOffset + input.byteLength)
      if (!(input instanceof ArrayBuffer)) throw new TypeError('Expected a buffer')
      try {
        return JSON.parse(decode(this.#id, input, this.#encoding, Number(this.#fatal), Number(this.#ignoreBOM), Number(!!options.stream)))
      } catch { throw new TypeError('Cannot decode input') }
    }
  }
  class TextDecoderStream {
    constructor(label, options) {
      const decoder = new TextDecoder(label, options)
      const { readable, writable } = new TransformStream({
        transform(chunk, controller) {
          const text = decoder.decode(chunk, { stream: true })
          if (text) controller.enqueue(text)
        },
        flush(controller) {
          const text = decoder.decode()
          if (text) controller.enqueue(text)
        },
      })
      Object.assign(this, { readable, writable, encoding: decoder.encoding, fatal: decoder.fatal, ignoreBOM: decoder.ignoreBOM })
    }
  }
  class TextEncoderStream {
    constructor() {
      const encoder = new TextEncoder()
      let pending = ''
      const { readable, writable } = new TransformStream({
        transform(chunk, controller) {
          const text = pending + String(chunk)
          pending = /[\ud800-\udbff]$/.test(text) ? text.slice(-1) : ''
          if (text.length > pending.length) controller.enqueue(encoder.encode(text.slice(0, text.length - pending.length)))
        },
        flush(controller) { if (pending) controller.enqueue(encoder.encode(pending)) },
      })
      Object.assign(this, { readable, writable, encoding: encoder.encoding })
    }
  }
  function convert(input, direction) {
    try { return JSON.parse(base64(JSON.stringify(String(input)), direction)) }
    catch { throw new DOMException('Invalid character', 'InvalidCharacterError') }
  }
  const isSecureContext = location.protocol === 'https:' ||
    location.protocol === 'http:' && /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/.test(location.hostname)
  class Crypto {
    getRandomValues(array) {
      if (!ArrayBuffer.isView(array) || array instanceof DataView || array instanceof Float32Array || array instanceof Float64Array) {
        throw new DOMException('Expected an integer array', 'TypeMismatchError')
      }
      if (array.byteLength > 65536) throw new DOMException('Too many bytes', 'QuotaExceededError')
      if (array.byteLength) new Uint8Array(array.buffer, array.byteOffset, array.byteLength).set(new Uint8Array(random(array.byteLength)))
      return array
    }
  }
  if (isSecureContext) Crypto.prototype.randomUUID = () => uuid()
  Object.assign(globalThis, { TextEncoder, TextDecoder, TextEncoderStream, TextDecoderStream, atob: s => convert(s, 1), btoa: s => convert(s, 0),
    Crypto, crypto: new Crypto(), isSecureContext })
})
