import { execFileSync, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' }).trimEnd()
const cleanCommit = () => git('status', '--porcelain') ? null : git('rev-parse', 'HEAD')
const commit = cleanCommit()
const temp = mkdtempSync(join(tmpdir(), 'luma-qa-'))
const report = 'out/qa/claude'
const release = process.argv.includes('--release')
const command = release ? 'pnpm qa --release' : 'pnpm qa'
mkdirSync(report, { recursive: true })
for (const file of ['passed.json', 'result.json', 'check.log', 'e2e.log', 'smoke.log', 'release.log']) {
  rmSync(report + '/' + file, { force: true })
}

try {
  // Give the test process a fresh workspace without Git credentials, old reports or editor files.
  const files = git('ls-files', '-z', '--cached', '--others', '--exclude-standard', '--',
    'apps', 'packages', 'examples', 'scripts', 'tests', 'LICENSE', 'package.json',
    'pnpm-workspace.yaml', 'pnpm-lock.yaml', 'tsconfig.json')
  for (const file of files.split('\0')) {
    if (!file || !existsSync(file) || file.split('/').some(part => part.startsWith('.'))) continue
    const dest = join(temp, file)
    mkdirSync(dirname(dest), { recursive: true })
    copyFileSync(file, dest)
  }
  const env = { ...process.env, LUMA_CC_QA: '1' }
  for (const name of ['GITEE_TOKEN', 'GITEE_ACCESS_TOKEN', 'GH_TOKEN', 'GITHUB_TOKEN', 'NODE_AUTH_TOKEN', 'NPM_TOKEN']) {
    delete env[name]
  }
  const install = spawnSync('pnpm install --frozen-lockfile --offline', {
    cwd: temp, env, encoding: 'utf8', timeout: 120000, shell: true,
  })
  if (install.status !== 0) throw Error('Offline install failed. Run pnpm install --frozen-lockfile first. ' +
    (install.error?.message ?? install.stderr.slice(-450)))

  const cc = spawnSync('claude', [
    '-p', 'Run exactly `' + command + '` once. Reply with only PASS or FAIL and the counts printed by the command.',
    '--system-prompt', 'Run the requested local QA command only. Do not change files, retry or investigate.',
    '--tools', 'Bash', '--allowedTools', 'Bash(' + command + ')', '--permission-mode', 'dontAsk',
    '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence',
    '--max-turns', '3', '--effort', 'low', '--output-format', 'json',
  ], { cwd: temp, env, encoding: 'utf8', timeout: 600000 })
  const output = join(temp, 'out/qa')
  if (existsSync(output)) cpSync(output, report, { recursive: true })
  if (cc.error) throw cc.error
  const answer = JSON.parse(cc.stdout || '{}')
  if (cc.status !== 0 || answer.is_error || !existsSync(join(output, 'result.json'))) {
    const failed = ['release', 'smoke', 'e2e', 'check'].find(k => existsSync(join(output, k + '.log')))
    throw Error(failed ? 'QA failed. See ' + report + '/' + failed + '.log' : 'Claude Code did not run QA.')
  }
  const counts = JSON.parse(readFileSync(join(output, 'result.json'), 'utf8'))
  const required = ['check', 'e2e', 'smoke']
  if (release) required.push('release')
  if (!required.every(k => counts[k] > 0)) throw Error('Incomplete QA results')
  if (commit && cleanCommit() !== commit) throw Error('Workspace changed during QA')
  const record = { commit, counts, platform: process.platform, arch: process.arch, node: process.version }
  writeFileSync(report + '/passed.json', JSON.stringify(record, null, 2) + '\n')
  console.log('Claude Code PASS', commit?.slice(0, 8) ?? 'working tree', counts)
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
