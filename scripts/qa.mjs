import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

const folder = 'out/qa'
mkdirSync(folder, { recursive: true })
for (const file of ['result.json', 'check.log', 'e2e.log', 'smoke.log']) {
  rmSync(folder + '/' + file, { force: true })
}
const counts = {}
for (const step of ['check', 'e2e', 'smoke']) {
  const result = spawnSync('pnpm run ' + step, {
    shell: true,
    encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1' },
  })
  const log = stripVTControlCharacters([result.stdout, result.stderr, result.error?.message].join('\n'))
  const path = folder + '/' + step + '.log'
  writeFileSync(path, log)
  const count = key => Number(log.match(new RegExp('^(?:#|ℹ) ' + key + ' (\\d+)', 'm'))?.[1])
  counts[step] = step === 'check' ? count('pass') : (log.match(/^PASS /gm) ?? []).length
  const skipped = step === 'check' && (count('tests') !== counts.check || count('skipped') !== 0)
  if (result.status !== 0 || !counts[step] || skipped) {
    if (process.env.CI) console.error(log)
    console.error('FAIL ' + step + ' (failed, skipped or missing tests), see ' + path)
    process.exit(1)
  }
  console.log('PASS ' + step + ' ' + counts[step])
}
writeFileSync(folder + '/result.json', JSON.stringify(counts) + '\n')
