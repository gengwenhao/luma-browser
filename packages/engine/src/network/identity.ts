import manifest from '../../../../package.json' with { type: 'json' }

// Conventional desktop compatibility tokens. Luma is the product, independent of the layout engine.
export function desktopUserAgent(platform: NodeJS.Platform) {
  const system = platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7'
    : platform === 'win32' ? 'Windows NT 10.0; Win64; x64' : 'X11; Linux x86_64'
  return 'Mozilla/5.0 (' + system + ') AppleWebKit/537.36 (KHTML, like Gecko) Luma/' +
    manifest.version + ' Safari/537.36'
}

export const userAgents = {
  desktop: desktopUserAgent(process.platform),
  basic: 'node',
}
export type AgentMode = keyof typeof userAgents
