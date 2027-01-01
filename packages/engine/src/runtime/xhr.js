// Asynchronous XHR uses the same page request queue, cancellation and origin rules as fetch.
((_bridge, _ids, _privateSlot, _shapes, _files, xhr) => {
  class XMLHttpRequest extends EventTarget {
    #controller
    #method
    #url
    #headers
    #response
    #timeout
    #sent = false
    readyState = 0
    status = 0
    statusText = ''
    responseURL = ''
    responseType = ''
    timeout = 0
    withCredentials = false

    #state(value) {
      this.readyState = value
      this.dispatchEvent(new Event('readystatechange'))
    }
    #reset() {
      this.#controller?.abort()
      this.#controller = this.#response = undefined
      this.#sent = false
      clearTimeout(this.#timeout)
      this.status = 0
      this.statusText = this.responseURL = ''
      this.response = null
    }
    open(method, url, async = true) {
      if (!async) throw new DOMException('Synchronous requests are unavailable', 'InvalidAccessError')
      this.#reset()
      this.#method = String(method).toUpperCase()
      this.#url = new URL(url, location.href).href
      this.#headers = new Headers()
      this.#state(1)
    }
    setRequestHeader(name, value) {
      if (this.readyState !== 1 || this.#sent) throw new DOMException('Request not open', 'InvalidStateError')
      this.#headers.append(name, value)
    }
    getResponseHeader(name) { return this.#response?.headers.get(name) ?? null }
    getAllResponseHeaders() {
      return [...(this.#response?.headers ?? [])].map(([k, v]) => k + ': ' + v + '\r\n').join('')
    }
    get responseText() {
      if (this.responseType && this.responseType !== 'text') throw new DOMException('Expected text', 'InvalidStateError')
      return this.response ?? ''
    }
    #finish(type) {
      this.#sent = false
      this.#controller = undefined
      clearTimeout(this.#timeout)
      this.#state(4)
      this.dispatchEvent(new Event(type))
      this.dispatchEvent(new Event('loadend'))
    }
    #stop(type) {
      const active = this.#sent
      this.#reset()
      if (active) this.#finish(type)
    }
    abort() {
      this.#stop('abort')
      this.readyState = 0
    }
    send(body = null) {
      if (this.readyState !== 1 || this.#sent) throw new DOMException('Request not open', 'InvalidStateError')
      const controller = this.#controller = new AbortController()
      this.#sent = true
      if (this.timeout > 0) this.#timeout = setTimeout(() => this.#stop('timeout'), this.timeout)
      this.dispatchEvent(new Event('loadstart'))
      xhr(this.#url, {
        signal: controller.signal, method: this.#method, headers: this.#headers,
        body: this.#method === 'POST' ? body : null,
        credentials: this.withCredentials ? 'include' : 'omit',
      }).then(async response => {
        if (controller !== this.#controller) return
        this.#response = response
        this.status = response.status
        this.statusText = response.statusText
        this.responseURL = response.url
        this.#state(2)
        let value
        if (this.responseType === 'arraybuffer') value = await response.arrayBuffer()
        else if (this.responseType === 'blob') value = await response.blob()
        else if (this.responseType === 'json') {
          try { value = await response.json() } catch { value = null }
        } else if (!this.responseType || this.responseType === 'text') value = await response.text()
        else throw new TypeError('Unsupported response type')
        if (controller !== this.#controller) return
        this.response = value
        if (response.body) this.#state(3)
        if (controller === this.#controller) this.#finish('load')
      }).catch(() => { if (controller === this.#controller) this.#stop('error') })
    }
  }
  const states = { UNSENT: 0, OPENED: 1, HEADERS_RECEIVED: 2, LOADING: 3, DONE: 4 }
  Object.assign(XMLHttpRequest, states)
  Object.assign(XMLHttpRequest.prototype, states)
  globalThis.XMLHttpRequest = XMLHttpRequest
})
