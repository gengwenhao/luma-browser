import { parseArgs } from 'node:util'

const { values, positionals } = parseArgs({
  options: { basic: { type: 'boolean' } },
  allowPositionals: true,
})

export const address = positionals[0]
export const agentMode = values.basic ? 'basic' : 'desktop'
