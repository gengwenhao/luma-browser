import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, statSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

const source = join(import.meta.dirname, 'mac.m')
const sdl = join(import.meta.dirname, '../node_modules/@kmamal/sdl')

export function buildMacBridge(output: string, rpath = join(sdl, 'dist')) {
  // Prebuilt bindings ship the dylib only. Use the binding's matching SDL SDK.
  const include = join(sdl, 'sdl/include')
  if (!existsSync(join(include, 'SDL_events.h'))) {
    execFileSync(process.execPath, [join(sdl, 'scripts/download-sdl.mjs')], { stdio: 'inherit', timeout: 120000 })
  }
  execFileSync('clang', [
    '-Os', '-arch', process.arch === 'x64' ? 'x86_64' : 'arm64',
    '-fobjc-arc', '-bundle', '-undefined', 'dynamic_lookup', '-framework', 'AppKit',
    '-I', join(dirname(process.execPath), '../include/node'), '-I', include,
    join(sdl, 'dist/libSDL2-2.0.0.dylib'), '-rpath', rpath, source, '-o', output,
  ], { stdio: 'inherit' })
}

export function macBridge(): () => 'window' | 'private' | 'restore' | 'quit' | undefined {
  const require = createRequire(import.meta.url)
  const bundled = join(import.meta.dirname, 'mac.node')
  if (existsSync(bundled)) return require(bundled)
  const local = join(import.meta.dirname, '../out/mac-' + process.arch + '.node')
  if (!existsSync(local) || statSync(local).mtimeMs < statSync(source).mtimeMs) {
    mkdirSync(dirname(local), { recursive: true })
    buildMacBridge(local)
  }
  return require(local)
}
