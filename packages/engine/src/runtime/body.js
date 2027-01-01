// Bytes stay in QuickJS. Keep the original bytes private so readers and clones
// cannot change the payload of another Blob, Request or Response.
(() => {
  const blobs = new WeakMap()
  const bodies = new WeakMap()
  const urls = new Map()
  const encode = text => new TextEncoder().encode(text)
  function bytes(part) {
    if (part instanceof Blob) return blobs.get(part)
    if (part instanceof ArrayBuffer) return new Uint8Array(part)
    if (ArrayBuffer.isView(part)) return new Uint8Array(part.buffer, part.byteOffset, part.byteLength)
    return encode(String(part))
  }
  function join(parts) {
    const length = parts.reduce((n, chunk) => n + chunk.byteLength, 0)
    const result = new Uint8Array(length)
    let offset = 0
    for (const chunk of parts) { result.set(chunk, offset); offset += chunk.byteLength }
    return result
  }
  function stream(data, consume) {
    return new ReadableStream({
      type: 'bytes',
      pull(controller) {
        consume?.()
        if (data.length) controller.enqueue(data.slice())
        controller.close()
      },
      cancel() { consume?.() },
    })
  }
  class Blob {
    #type
    constructor(parts = [], options = {}) {
      const type = String(options.type ?? '')
      this.#type = /[^\x20-\x7e]/.test(type) ? '' : type.toLowerCase()
      blobs.set(this, join(Array.from(parts, bytes)))
    }
    get type() { return this.#type }
    get size() { return blobs.get(this).length }
    slice(start, end, type = '') { return new Blob([blobs.get(this).subarray(start, end)], { type }) }
    stream() { return stream(blobs.get(this)) }
    async arrayBuffer() { return blobs.get(this).slice().buffer }
    async bytes() { return blobs.get(this).slice() }
    async text() { return new TextDecoder().decode(blobs.get(this)) }
    get [Symbol.toStringTag]() { return 'Blob' }
  }
  class File extends Blob {
    constructor(parts, name, options = {}) {
      super(parts, options)
      Object.defineProperties(this, {
        name: { value: String(name) }, lastModified: { value: Number(options.lastModified ?? Date.now()) },
      })
    }
    get [Symbol.toStringTag]() { return 'File' }
  }
  class FileReader extends EventTarget {
    readyState = 0
    result = null
    error = null
    #task
    abort() {
      this.result = null
      if (this.readyState !== 1) return
      clearTimeout(this.#task)
      this.readyState = 2
      this.dispatchEvent(new ProgressEvent('abort'))
      if (this.readyState !== 1) this.dispatchEvent(new ProgressEvent('loadend'))
    }
    #read(blob, convert) {
      if (!blobs.has(blob)) throw new TypeError('Expected a Blob')
      if (this.readyState === 1) throw new DOMException('Read in progress', 'InvalidStateError')
      this.readyState = 1
      this.result = this.error = null
      const task = this.#task = setTimeout(() => {
        this.dispatchEvent(new ProgressEvent('loadstart'))
        if (this.readyState !== 1 || this.#task !== task) return
        const size = { lengthComputable: true, loaded: blob.size, total: blob.size }
        this.dispatchEvent(new ProgressEvent('progress', size))
        if (this.readyState !== 1 || this.#task !== task) return
        try { this.result = convert(blobs.get(blob)) }
        catch { this.error = new DOMException('Cannot read file', 'NotReadableError') }
        this.readyState = 2
        this.dispatchEvent(new ProgressEvent(this.error ? 'error' : 'load', size))
        if (this.readyState !== 1) this.dispatchEvent(new ProgressEvent('loadend', size))
      })
    }
    readAsArrayBuffer(blob) { this.#read(blob, data => data.slice().buffer) }
    readAsText(blob, label) { this.#read(blob, data => new TextDecoder(label).decode(data)) }
    readAsDataURL(blob) {
      this.#read(blob, data => {
        let value = ''
        for (let i = 0; i < data.length; i += 4096) value += String.fromCharCode(...data.subarray(i, i + 4096))
        return 'data:' + (blob.type || 'application/octet-stream') + ';base64,' + btoa(value)
      })
    }
  }
  const states = { EMPTY: 0, LOADING: 1, DONE: 2 }
  Object.assign(FileReader, states)
  Object.assign(FileReader.prototype, states)
  function token() { return Array.from(crypto.getRandomValues(new Uint32Array(4)), n => n.toString(16).padStart(8, '0')).join('') }
  URL.createObjectURL = blob => {
    if (!blobs.has(blob)) throw new TypeError('Expected a Blob')
    if (urls.size >= 64) throw new DOMException('Too many object URLs', 'QuotaExceededError')
    const url = 'blob:' + location.origin + '/' + token()
    urls.set(url, blob)
    return url
  }
  URL.revokeObjectURL = url => { urls.delete(String(url).split('#')[0]) }

  function entry(name, value, filename) {
    if (value instanceof Blob) {
      if (!(value instanceof File) || filename !== undefined) value = new File([value], filename ?? value.name ?? 'blob',
        { type: value.type, lastModified: value.lastModified })
    } else {
      if (filename !== undefined) throw new TypeError('Expected a Blob')
      value = String(value)
    }
    return [String(name), value]
  }
  class FormData {
    #list = []
    constructor(form, submitter) {
      if (form === undefined) return
      if (!(form instanceof HTMLFormElement)) throw new TypeError('Expected a form')
      if (submitter && (submitter.form !== form || (submitter.type || 'submit') !== 'submit')) throw new TypeError('Invalid submitter')
      const controls = Object.getOwnPropertyDescriptor(HTMLFormElement.prototype, 'elements').get.call(form)
      for (const field of controls) {
        if (!['input', 'textarea', 'button', 'select'].includes(field.localName)) continue
        const type = field.type || 'submit'
        if (field.disabled || !field.name || /^(button|reset|image)$/.test(type) ||
          type === 'submit' && field !== submitter || /^(checkbox|radio)$/.test(type) && !field.checked) continue
        if (field.localName === 'select') {
          for (const option of field.selectedOptions) {
            if (!option.disabled && !option.closest('optgroup[disabled]')) this.append(field.name, option.value)
          }
        } else if (type === 'file') {
          if (!field.files.length) this.append(field.name, new File([], '', { type: 'application/octet-stream' }))
          else for (const file of field.files) this.append(field.name, file)
        }
        else this.append(field.name, field.value)
      }
      const event = new Event('formdata', { bubbles: true })
      event.formData = this
      EventTarget.prototype.dispatchEvent.call(form, event)
    }
    append(name, value, filename) { this.#list.push(entry(name, value, filename)) }
    delete(name) { this.#list = this.#list.filter(([key]) => key !== String(name)) }
    get(name) { return this.#list.find(([key]) => key === String(name))?.[1] ?? null }
    getAll(name) { return this.#list.filter(([key]) => key === String(name)).map(([, value]) => value) }
    has(name) { return this.get(name) !== null }
    set(name, value, filename) {
      const item = entry(name, value, filename)
      const index = this.#list.findIndex(([key]) => key === item[0])
      this.delete(item[0])
      this.#list.splice(index < 0 ? this.#list.length : index, 0, item)
    }
    *entries() { for (const item of this.#list) yield item.slice() }
    *keys() { for (const [key] of this.#list) yield key }
    *values() { for (const [, value] of this.#list) yield value }
    [Symbol.iterator]() { return this.entries() }
    forEach(fn, self) { for (const [name, value] of this.#list) fn.call(self, value, name, this) }
    get [Symbol.toStringTag]() { return 'FormData' }
  }
  function multipart(form) {
    const boundary = '----Luma' + token()
    const chunks = []
    const lines = value => value.replace(/\r\n?|\n/g, '\r\n')
    const escape = value => value.replace(/[\r\n"]/g, encodeURIComponent)
    for (const [name, value] of form) {
      let header = '--' + boundary + '\r\nContent-Disposition: form-data; name="' + escape(lines(name)) + '"'
      if (value instanceof File) {
        header += '; filename="' + escape(value.name) + '"\r\nContent-Type: ' + (value.type || 'application/octet-stream')
      }
      chunks.push(encode(header + '\r\n\r\n'), value instanceof File ? bytes(value) : encode(lines(value)), encode('\r\n'))
    }
    chunks.push(encode('--' + boundary + '--\r\n'))
    return { data: join(chunks), type: 'multipart/form-data; boundary=' + boundary }
  }
  function extract(body) {
    if (body instanceof FormData) return multipart(body)
    if (body instanceof Blob) return { data: bytes(body), type: body.type }
    if (body instanceof ArrayBuffer || ArrayBuffer.isView(body)) return { data: bytes(body).slice() }
    if (body instanceof ReadableStream) {
      if (body.locked) throw new TypeError('Stream already locked')
      return { stream: body }
    }
    const mime = body instanceof URLSearchParams ? 'application/x-www-form-urlencoded' : 'text/plain'
    return { data: encode(String(body)), type: mime + ';charset=UTF-8' }
  }
  function available(owner) {
    const slot = bodies.get(owner)
    if (slot?.used || slot?.stream?.locked) throw new TypeError('Body already read')
    return slot
  }
  function copy(owner) {
    const slot = available(owner)
    if (!slot) return null
    if (slot.data) return slot.data
    const [left, right] = slot.stream.tee()
    slot.stream = left
    return right
  }
  function take(owner) {
    const slot = available(owner)
    if (!slot) return
    if (!slot.data) throw new TypeError('Streaming uploads are unavailable')
    slot.used = true
    if (slot.stream) slot.stream.cancel()
    return slot.data.buffer
  }
  class Body {
    constructor(body, headers) {
      this.headers = new Headers(headers)
      if (body == null) return
      const slot = extract(body)
      if (slot.type && !this.headers.has('content-type')) this.headers.set('content-type', slot.type)
      bodies.set(this, slot)
    }
    get body() {
      const slot = bodies.get(this)
      if (!slot) return null
      return slot.stream ??= stream(slot.used ? new Uint8Array() : slot.data, () => { slot.used = true })
    }
    get bodyUsed() { return !!bodies.get(this)?.used }
    async bytes() {
      const slot = available(this)
      if (!slot) return new Uint8Array()
      slot.used = true
      if (!slot.stream) return slot.data.slice()
      const reader = slot.stream.getReader()
      const chunks = []
      for (;;) {
        const { value, done } = await reader.read()
        if (done) return join(chunks)
        if (!(value instanceof Uint8Array)) throw new TypeError('Expected byte chunks')
        chunks.push(value)
      }
    }
    async arrayBuffer() { return (await this.bytes()).buffer }
    async text() { return new TextDecoder().decode(await this.bytes()) }
    async json() { return JSON.parse(await this.text()) }
    async blob() { return new Blob([await this.bytes()], { type: this.headers.get('content-type') ?? '' }) }
    async formData() {
      const type = this.headers.get('content-type')?.split(';')[0].trim().toLowerCase()
      const text = new TextDecoder('utf-8', { ignoreBOM: true }).decode(await this.bytes())
      if (type !== 'application/x-www-form-urlencoded') throw new TypeError('Expected URL-encoded data')
      const form = new FormData()
      // The form parser treats a leading '?' as data, unlike the URL query constructor.
      for (const [key, value] of new URLSearchParams('&' + text)) form.append(key, value)
      return form
    }
  }
  Object.assign(globalThis, { Blob, File, FileReader, FormData })
  return { Body, copy, take, urls, bytes }
})
