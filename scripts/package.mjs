import { execFileSync } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import manifest from '../package.json' with { type: 'json' }
import { buildMacBridge } from '../apps/desktop/src/mac.ts'
import { iconset, windowsIcon } from './release/icon.mjs'
import { stageApp, stageNode } from './release/runtime.mjs'

const root = resolve(import.meta.dirname, '..')
const mac = process.platform === 'darwin'
if (!(mac && ['arm64', 'x64'].includes(process.arch)) && !(process.platform === 'win32' && process.arch === 'x64')) {
  throw Error('Build on macOS arm64/x64 or Windows x64')
}
const name = 'Luma-' + manifest.version + '-' + (mac ? 'macOS' : 'Windows') + '-' + process.arch
const temp = mkdtempSync(join(tmpdir(), 'luma-package-'))
const program = mac ? 'Luma.app' : 'Luma'
const dir = join(temp, program)
const resources = mac ? join(dir, 'Contents/Resources') : dir
const app = join(resources, 'app')
const runtime = mac ? join(dir, 'Contents/MacOS') : join(dir, 'runtime')
const archive = join(temp, name + '.zip')
const output = join(root, 'out/releases')

function run(file, args, cwd = temp, timeout = 120000) {
  execFileSync(file, args, { cwd, timeout, stdio: 'inherit', windowsHide: true })
}

function bundleMac(node) {
  buildMacBridge(join(app, 'apps/desktop/src/mac.node'), '@loader_path/../../../node_modules/@kmamal/sdl/dist')
  const icons = join(temp, 'Luma.iconset')
  iconset(icons)
  run('iconutil', ['-c', 'icns', '-o', join(resources, 'Luma.icns'), icons])
  writeFileSync(join(dir, 'Contents/Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Luma</string>
  <key>CFBundleDisplayName</key><string>Luma</string>
  <key>CFBundleIdentifier</key><string>io.github.gengwenhao.luma-browser</string>
  <key>CFBundleExecutable</key><string>Luma</string>
  <key>CFBundleIconFile</key><string>Luma.icns</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleShortVersionString</key><string>${manifest.version}</string>
  <key>CFBundleVersion</key><string>${manifest.version}</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>LSApplicationCategoryType</key><string>public.app-category.education</string>
</dict>
</plist>\n`)
  run('clang', ['-Os', '-arch', process.arch === 'x64' ? 'x86_64' : 'arm64',
    join(root, 'scripts/release/launcher.c'), '-o', join(runtime, 'Luma')])
  const sign = file => run('codesign', ['--force', '--sign', '-', '--timestamp=none', file])
  for (const file of readdirSync(app, { recursive: true })) {
    if (/\.(node|dylib)$/.test(file)) sign(join(app, file))
  }
  sign(node)
  sign(dir)
  run('ditto', ['-c', '-k', '--norsrc', '--keepParent', dir, archive])
}

function bundleWindows() {
  const csc = join(process.env.SystemRoot, 'Microsoft.NET/Framework64/v4.0.30319/csc.exe')
  windowsIcon(join(temp, 'Luma.ico'))
  run(csc, ['/nologo', '/target:winexe', '/platform:x64', '/optimize+', '/win32icon:Luma.ico',
    '/reference:System.Windows.Forms.dll', '/out:' + join(dir, 'Luma.exe'), join(root, 'scripts/release/Launcher.cs')])
  run('tar.exe', ['-a', '-cf', archive, program])
}

try {
  stageApp(root, app)
  const node = stageNode(runtime, app)
  if (mac) bundleMac(node)
  else bundleWindows()
  // Only publish a zip that launches from another directory without the development workspace.
  const extracted = join(temp, 'Clean install')
  mkdirSync(extracted)
  const copy = join(extracted, program)
  if (mac) {
    run('ditto', ['-x', '-k', archive, extracted])
    run('codesign', ['--verify', '--deep', '--strict', copy])
  } else run('tar.exe', ['-xf', archive, '-C', extracted])
  console.log('Testing the extracted ' + name)
  run(join(copy, mac ? 'Contents/MacOS/Luma' : 'Luma.exe'), ['--test-window'], extracted, 60000)
  if (!mac) run(join(copy, 'runtime/node.exe'), ['app/scripts/e2e.mjs'], copy, 60000)
  mkdirSync(output, { recursive: true })
  copyFileSync(archive, join(output, basename(archive)))
  console.log(join(output, basename(archive)))
} finally {
  rmSync(temp, { recursive: true, force: true, maxRetries: 3 })
}
