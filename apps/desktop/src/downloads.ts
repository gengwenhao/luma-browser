import { execFile } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { Readable } from 'node:stream'
import type { ReadableStream } from 'node:stream/web'
import { pipeline } from 'node:stream/promises'
import { promisify } from 'node:util'
import type { FileResponse } from '@luma/engine'
import type { Profile } from './profile.ts'

const execute = promisify(execFile)

export function suggestedName(value: string) {
  const safe = value.split(/[/\\]/).pop()!.replace(/[<>:"|?*\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^[. ]+|[. ]+$/g, '')
  if (!safe || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(safe)) return 'download'
  return Array.from(safe).slice(0, 100).join('')
}

export function fileName({ url, response }: FileResponse) {
  const value = response.headers.get('content-disposition') ?? ''
  const utf8 = /;\s*filename\*\s*=\s*utf-8'[^']*'([^;]+)/i.exec(value)?.[1]
  const plain = /;\s*filename\s*=\s*(?:"([^"]*)"|([^;]*))/i.exec(value)
  if (utf8) {
    try { return suggestedName(decodeURIComponent(utf8)) } catch { /* Try the fallback name. */ }
  }
  if (plain) return suggestedName(plain[1] ?? plain[2]!)
  const name = url.pathname.split('/').pop() || url.hostname
  try { return suggestedName(decodeURIComponent(name)) } catch { return suggestedName(name) }
}

// The proposed name is data, never part of the script. Only the native picker supplies a path.
async function chooseFile(name: string): Promise<string | undefined> {
  try {
    if (process.platform === 'darwin') {
      const script = 'on run argv\nreturn POSIX path of (choose file name with prompt "存储为" default name (item 1 of argv))\nend run'
      return (await execute('/usr/bin/osascript', ['-e', script, '--', name])).stdout.trimEnd()
    }
    if (process.platform === 'win32') {
      const script = '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Add-Type -AssemblyName System.Windows.Forms; ' +
        '$d=New-Object System.Windows.Forms.SaveFileDialog; $d.FileName=$env:LUMA_FILE; ' +
        'if ($d.ShowDialog() -eq "OK") { $d.FileName }'
      return (await execute('powershell.exe', ['-NoProfile', '-STA', '-Command', script],
        { env: { ...process.env, LUMA_FILE: name } })).stdout.trimEnd()
    }
    return (await execute('zenity', ['--file-selection', '--save', '--confirm-overwrite', '--filename=' + name])).stdout.trimEnd()
  } catch (error) {
    const { code, stderr } = error as { code: number; stderr?: string }
    if (stderr?.includes('(-128)') || process.platform === 'linux' && code === 1) return
    throw error
  }
}

export function revealFile(path: string) {
  if (process.platform === 'darwin') return execute('/usr/bin/open', ['-R', path])
  if (process.platform === 'win32') return execute('explorer.exe', ['/select,', path])
  return execute('xdg-open', [dirname(path)])
}

export type Transfer = {
  name: string; received: number; total: number; stop: AbortController; failed?: boolean
}

export class Downloads {
  readonly active = new Set<Transfer>()
  readonly #profile: Profile
  readonly #choose: typeof chooseFile
  onUpdate?: () => void

  constructor(profile: Profile, choose = chooseFile) {
    this.#profile = profile
    this.#choose = choose
  }

  async save(name: string, response: Response) {
    const item: Transfer = { name, received: 0, total: Number(response.headers.get('content-length')), stop: new AbortController() }
    this.active.add(item)
    this.onUpdate?.()
    const { signal } = item.stop
    let temp: string | undefined
    try {
      const path = await this.#choose(name)
      if (!path || signal.aborted) return
      item.name = basename(path)
      temp = join(dirname(path), '.luma-' + randomBytes(12).toString('hex') + '.part')
      const body = response.body ? Readable.fromWeb(response.body as ReadableStream<Uint8Array>) : Readable.from([])
      body.on('data', chunk => {
        item.received += chunk.length
        this.onUpdate?.()
      })
      await pipeline(body, createWriteStream(temp, { flags: 'wx', mode: 0o600 }), { signal })
      signal.throwIfAborted()
      await rename(temp, path)
      temp = undefined
      this.#profile.add('downloads', path, item.name)
    } catch {
      if (!signal.aborted) item.failed = true
    } finally {
      if (!response.bodyUsed) await response.body?.cancel().catch(() => {})
      if (temp) await rm(temp, { force: true }).catch(() => {})
      if (!item.failed) this.active.delete(item)
      this.onUpdate?.()
    }
  }
}
