(({ read }) => {
  const userAgent = read(0, 'userAgent')
  const platform = userAgent.includes('Macintosh') ? 'MacIntel' : userAgent.includes('Windows') ? 'Win32' : 'Linux x86_64'
  const language = read(0, 'language')
  // HTML NavigatorPlugins exposes empty collections when there is no inline PDF viewer.
  class PluginArray {
    get length() { return 0 }
    item() { return null }
    namedItem() { return null }
    refresh() {}
    *[Symbol.iterator]() {}
  }
  class MimeTypeArray {
    get length() { return 0 }
    item() { return null }
    namedItem() { return null }
    *[Symbol.iterator]() {}
  }
  const plugins = new PluginArray(), mimeTypes = new MimeTypeArray()
  class Navigator {
    get userAgent() { return userAgent }
    get pdfViewerEnabled() { return false }
    get plugins() { return plugins }
    get mimeTypes() { return mimeTypes }
  }
  Object.assign(globalThis, { Navigator, PluginArray, MimeTypeArray })
  Object.defineProperty(globalThis, 'navigator', { value: Object.assign(new Navigator(), {
    platform, appName: 'Netscape', appVersion: userAgent.replace(/^Mozilla\//, ''),
    language, languages: [language], vendor: '', maxTouchPoints: 0, onLine: true,
  }) })

  // No worker runs in this profile. A page can query its state, but cannot
  // register a background script or intercept another document's requests.
  if (!isSecureContext) return
  class ServiceWorkerContainer extends EventTarget {
    #ready = new Promise(() => {})
    get controller() { return null }
    get ready() { return this.#ready }
    async getRegistrations() { return [] }
    async getRegistration(url = '') {
      if (new URL(url, location.href).origin !== location.origin) {
        throw new DOMException('Cross-origin worker scope', 'SecurityError')
      }
    }
    async register() { throw new DOMException('Service worker execution is unavailable', 'NotSupportedError') }
  }
  const workers = new ServiceWorkerContainer()
  Object.defineProperty(Navigator.prototype, 'serviceWorker', { enumerable: true, get: () => workers })
  globalThis.ServiceWorkerContainer = ServiceWorkerContainer
})
