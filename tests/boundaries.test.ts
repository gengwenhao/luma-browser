import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { test } from 'node:test'
import ts from 'typescript'

const root = resolve(import.meta.dirname, '..')
const src = join(root, 'packages/engine/src')
const dependencies: Record<string, string[]> = {
  network: [],
  dom: [],
  runtime: ['dom'],
  render: ['dom'],
  page: ['network', 'dom', 'runtime', 'render'],
}

function* imports(directory: string) {
  for (const file of readdirSync(directory, { recursive: true, encoding: 'utf8' })) {
    if (!/\.[jt]s$/.test(file)) continue
    const source = join(directory, file)
    // Includes type imports, re-exports and dynamic imports with a literal path.
    for (const { fileName } of ts.preProcessFile(readFileSync(source, 'utf8')).importedFiles) {
      yield { source, specifier: fileName, target: resolve(dirname(source), fileName) }
    }
  }
}

test('engine modules only import allowed peers through their index.ts', () => {
  for (const { source, target, specifier } of imports(src)) {
    const from = relative(src, source).split(sep)[0]!
    const reason = relative(root, source) + ' imports ' + specifier
    assert.ok(!specifier.startsWith('@luma/'), reason)
    if (!specifier.startsWith('.')) continue
    if (source === join(src, 'network/identity.ts') && target === join(root, 'package.json')) continue
    const to = relative(src, target).split(sep)[0]!
    if (from === to) continue
    const allowed = from === 'index.ts' ? Object.keys(dependencies) : dependencies[from]
    assert.ok(allowed?.includes(to), reason)
    assert.equal(target, join(src, to, 'index.ts'), reason)
  }
})

test('the desktop and tests access the engine through its package entry only', () => {
  for (const dir of ['apps/desktop/src', 'tests']) {
    for (const { source, target, specifier } of imports(join(root, dir))) {
      const reason = relative(root, source) + ' imports ' + specifier
      if (specifier.startsWith('@luma/')) assert.equal(specifier, '@luma/engine', reason)
      assert.ok(!target.startsWith(join(root, 'packages') + sep), reason)
    }
  }
})
