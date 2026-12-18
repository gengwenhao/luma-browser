import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, sep } from 'node:path'

function manifest(dir) {
  return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))
}

function dependency(dir, name) {
  for (let parent = dir; parent !== dirname(parent); parent = dirname(parent)) {
    const folder = join(parent, 'node_modules', name)
    if (existsSync(join(folder, 'package.json'))) return realpathSync(folder)
  }
}

// Copy just the installed production graph. A flat archive has no pnpm links or machine paths.
export function stageApp(root, app) {
  const modules = join(app, 'node_modules')
  const versions = new Map()
  const engine = manifest(join(root, 'packages/engine'))
  const desktop = manifest(join(root, 'apps/desktop'))
  if (engine.version !== desktop.version || engine.version !== manifest(root).version) {
    throw Error('Workspace versions must match before packaging')
  }

  function include(dir) {
    const pkg = manifest(dir)
    const dependencies = { ...pkg.dependencies, ...pkg.optionalDependencies }
    for (const name of Object.keys(dependencies)) {
      if (name === engine.name) continue
      // The SDL installer uses tar. The running app needs only the native and JavaScript bindings.
      if (pkg.name === '@kmamal/sdl' && name === 'tar') continue
      const src = dependency(dir, name)
      if (!src && pkg.optionalDependencies?.[name]) continue
      if (!src) throw Error('Missing runtime package ' + name)
      const info = manifest(src)
      if (versions.has(name)) {
        if (versions.get(name) !== info.version) throw Error('Cannot flatten two versions of ' + name)
        continue
      }
      versions.set(name, info.version)
      const dest = join(modules, name)
      cpSync(src, dest, {
        recursive: true, dereference: true,
        filter(file) {
          const parts = relative(src, file).split(sep)
          if (parts.includes('node_modules') || ['.git', '.DS_Store', '.npmrc'].includes(basename(file))) return false
          if (name === '@kmamal/sdl' && parts.length === 1 && ['scripts', 'build', 'sdl'].includes(parts[0])) return false
          return true
        },
      })
      include(src)
    }
  }

  for (const file of ['LICENSE', 'package.json', 'examples', 'apps/desktop/package.json', 'apps/desktop/src',
    'packages/engine/package.json', 'packages/engine/src', 'scripts/e2e.mjs']) {
    cpSync(join(root, file), join(app, file), { recursive: true, filter: file => basename(file) !== '.DS_Store' })
  }
  for (const dir of ['apps/desktop', 'packages/engine']) include(join(root, dir))

  // Keep TypeScript sources outside node_modules, where Node permits type stripping.
  const bridge = join(modules, engine.name)
  mkdirSync(bridge, { recursive: true })
  writeFileSync(join(bridge, 'package.json'), JSON.stringify({
    name: engine.name, version: engine.version, private: true, type: 'module', exports: './index.js',
  }))
  writeFileSync(join(bridge, 'index.js'), "export * from '../../../packages/engine/src/index.ts'\n")
  copyFileSync(join(root, 'scripts/release/THIRD-PARTY-NOTICES.txt'), join(app, 'THIRD-PARTY-NOTICES.txt'))
  writeFileSync(join(app, 'versions.json'), JSON.stringify({
    runtime: process.version, platform: process.platform, arch: process.arch,
    dependencies: Object.fromEntries([...versions].sort()),
  }, null, 2) + '\n')
}

export function stageNode(runtime, app) {
  const node = join(runtime, process.platform === 'win32' ? 'node.exe' : 'node')
  mkdirSync(runtime, { recursive: true })
  copyFileSync(process.execPath, node)
  const bin = dirname(process.execPath)
  const license = [join(bin, 'LICENSE'), join(bin, '../LICENSE')].find(path =>
    existsSync(path) && readFileSync(path, 'utf8').includes('Node.js'))
  if (!license) throw Error('Use the official Node.js distribution with its LICENSE file')
  copyFileSync(license, join(app, 'NODE-LICENSE.txt'))
  return node
}
