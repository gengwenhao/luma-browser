import { spawnSync } from 'node:child_process'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { stripVTControlCharacters } from 'node:util'

const folder = 'out/qa'
const steps = ['check', 'e2e', 'smoke']
if (process.argv.includes('--release')) steps.push('release')
mkdirSync(folder, { recursive: true })
for (const file of ['result.json', 'check.log', 'e2e.log', 'smoke.log', 'release.log']) {
  rmSync(folder + '/' + file, { force: true })
}
const counts = {}
for (const step of steps) {
  const command = step === 'release' ? 'pnpm release test' : 'pnpm run ' + step
  const result = spawnSync(command, {
    shell: true,
    encoding: 'utf8', timeout: 180000, maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, NO_COLOR: '1' },
  })
  const log = stripVTControlCharacters([result.stdout, result.stderr, result.error?.message].join('\n'))
  const path = folder + '/' + step + '.log'
  writeFileSync(path, log)
  const count = key => Number(log.match(new RegExp('^(?:#|ℹ) ' + key + ' (\\d+)', 'm'))?.[1])
  counts[step] = step === 'check' ? count('pass') : (log.match(/^PASS /gm) ?? []).length
  if (step === 'release') counts[step] = Number(log.match(/^PASS release tests (\d+)/m)?.[1])
  const skipped = step === 'check' && (count('tests') !== counts.check || count('skipped') !== 0)
  if (result.status !== 0 || !counts[step] || skipped) {
    rmSync(folder + '/claude/passed.json', { force: true })
    if (process.env.CI && !process.env.LUMA_CC_QA) console.error(log)
    console.error('FAIL ' + step + ' (failed, skipped or missing tests), see ' + path)
    process.exit(1)
  }
  console.log('PASS ' + step + ' ' + counts[step])
}
writeFileSync(folder + '/result.json', JSON.stringify(counts) + '\n')
