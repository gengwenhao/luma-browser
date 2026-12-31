import { execFile } from 'node:child_process'
import { BlockList, isIP } from 'node:net'
import { promisify } from 'node:util'
import { EnvHttpProxyAgent, getGlobalDispatcher, setGlobalDispatcher } from 'undici'

export function desktopProxy(settings: string, env = process.env) {
  const fields = new Map<string, string>()
  const exceptions = ['localhost', '*.localhost', '::1', env.no_proxy ?? env.NO_PROXY ?? '']
  const subnets = new BlockList()
  subnets.addSubnet('127.0.0.0', 8)
  for (const line of settings.split('\n')) {
    const [key, value] = line.trim().split(' : ')
    if (!key || !value) continue
    if (!/^\d+$/.test(key)) {
      fields.set(key, value)
      continue
    }
    const [ip, prefix] = value.split('/')
    const version = ip && isIP(ip)
    if (version && prefix && /^\d+$/.test(prefix) && +prefix <= (version === 4 ? 32 : 128)) {
      subnets.addSubnet(ip, +prefix, version === 4 ? 'ipv4' : 'ipv6')
    } else exceptions.push(value)
  }
  function endpoint(key: string) {
    const host = fields.get(key + 'Proxy')
    const port = Number(fields.get(key + 'Port'))
    if (fields.get(key + 'Enable') !== '1' || !host || !Number.isInteger(port) || port < 1 || port > 65535) return ''
    return 'http://' + (isIP(host) === 6 ? '[' + host + ']' : host) + ':' + port
  }
  const httpProxy = env.http_proxy ?? env.HTTP_PROXY ?? endpoint('HTTP')
  const httpsProxy = env.https_proxy ?? env.HTTPS_PROXY ?? endpoint('HTTPS')
  if (!httpProxy && !httpsProxy) return
  const direct = getGlobalDispatcher()
  let agent: EnvHttpProxyAgent
  try { agent = new EnvHttpProxyAgent({ httpProxy, httpsProxy, noProxy: exceptions.join(',') }) }
  catch { return }
  const local = fields.get('ExcludeSimpleHostnames') === '1' || exceptions.includes('<local>')
  // Undici understands domain exceptions, but not macOS subnets or single-label hosts.
  return agent.compose(dispatch => (opts, handler) => {
    const url = new URL(opts.origin!)
    const host = url.hostname.replace(/^\[|\]$/g, '')
    const version = isIP(host)
    const bypass = version ? subnets.check(host, version === 4 ? 'ipv4' : 'ipv6') : local && !host.includes('.')
    if (bypass || (url.protocol === 'https:' && !httpsProxy)) return direct.dispatch(opts, handler)
    return dispatch(opts, handler)
  })
}

// Only the desktop process installs a dispatcher. Embedders retain their own fetch settings.
export async function configureProxy() {
  const settings = process.platform === 'darwin'
    ? await promisify(execFile)('/usr/sbin/scutil', ['--proxy'], { timeout: 1000 }).then(r => r.stdout, () => '')
    : ''
  const proxy = desktopProxy(settings)
  if (proxy) setGlobalDispatcher(proxy)
}
