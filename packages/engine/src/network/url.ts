export function webURL(value: string, base?: string) {
  const url = new URL(value, base)
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Unsupported address')
  }
  return url
}

export class InsecureRedirect extends Error {
  readonly target: URL
  constructor(target: URL) {
    super('Insecure redirect')
    this.target = target
  }
}

export function redirectURL(value: string, base: string) {
  const next = webURL(value, base)
  if (new URL(base).protocol === 'https:' && next.protocol === 'http:') throw new InsecureRedirect(next)
  return next
}

export function typedURL(input: string) {
  const value = input.trim()
  if (!value || /[\r\n]/.test(value)) throw new Error('Invalid address')
  const qualified = /^[a-z][a-z0-9+.-]*:/i.test(value) && !/^[\w.-]+:\d+(?:[/?#]|$)/.test(value)
  return webURL(qualified ? value : 'https://' + value).href
}
