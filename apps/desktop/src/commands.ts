import type { Action } from './toolbar.ts'
import type { Collection } from './profile.ts'

export type Panel = Collection | 'source' | 'console' | 'find'
export type Command = Action | Panel | 'new' | 'window' | 'private' | 'close' | 'closeWindow' | 'restore' |
  'duplicate' | 'otherTabs' | 'rightTabs' | 'previous' | 'next' | 'address' | 'search' | 'save' | 'bookmark' |
  'fullscreen' | 'minimize' | 'quit' | 'menu' | 'larger' | 'smaller' | 'reset' | 'findNext' | 'findPrevious' |
  'moveLeft' | 'moveRight' | 'clearCookies'

type Modifiers = { key: string | null; ctrl?: number; super?: number; alt?: number; shift?: number; altgr?: number }

export function shortcut(e: Modifiers, editing: boolean): Command | number | undefined {
  const { key, ctrl, alt, shift } = e
  const mod = ctrl || e.super
  if (!key || e.altgr) return
  if (key === 'f11' || ctrl && e.super && key === 'f') return 'fullscreen'
  if (key === 'f12' || mod && (e.super && alt || ctrl && shift) && ['j', 'i'].includes(key)) return 'console'
  if (key === 'f5' || key === 'refresh') return 'reload'
  if (key === 'f6' || alt && key === 'd') return 'address'
  if (key === 'f3' || mod && key === 'g') return shift ? 'findPrevious' : 'findNext'
  if (key === 'back' || key === 'forward') return key
  if (key === 'menu' || alt && (key === 'f' || key === 'e')) return 'menu'
  if (alt && key === 'home') return 'home'
  if (mod && key === 'tab') return shift ? 'previous' : 'next'
  if (mod && key === 'pageUp') return shift ? 'moveLeft' : 'previous'
  if (mod && key === 'pageDown') return shift ? 'moveRight' : 'next'
  if (e.super && (alt && key === 'left' || shift && key === '[')) return 'previous'
  if (e.super && (alt && key === 'right' || shift && key === ']')) return 'next'
  if (alt || mod && !editing) {
    if (key === 'left') return 'back'
    if (key === 'right') return 'forward'
  }
  if (!mod) return
  if (/^[1-9]$/.test(key)) return Number(key)
  if (key === 't') return shift ? 'restore' : 'new'
  if (key === 'w' || key === 'f4') return shift ? 'closeWindow' : 'close'
  if (key === 'n') return shift ? 'private' : 'window'
  if (e.super && key === 'y' || ctrl && key === 'h') return 'history'
  if (e.super && alt && key === 'b' || ctrl && shift && key === 'o') return 'bookmarks'
  if (e.super && key === 'q') return 'quit'
  if (e.super && key === 'm') return 'minimize'
  const keys: Record<string, Command> = {
    l: 'address', k: 'search', e: 'search', r: 'reload', d: 'bookmark', s: 'save',
    f: 'find', j: 'downloads', u: 'source', '[': 'back', ']': 'forward',
    '=': 'larger', '+': 'larger', '-': 'smaller', '0': 'reset',
  }
  return keys[key]
}

const webKeys: Record<string, string> = {
  left: 'ArrowLeft', right: 'ArrowRight', up: 'ArrowUp', down: 'ArrowDown', return: 'Enter', enter: 'Enter',
  tab: 'Tab', escape: 'Escape', backspace: 'Backspace', delete: 'Delete', home: 'Home', end: 'End',
  pageUp: 'PageUp', pageDown: 'PageDown', space: ' ',
}

// Browser shortcuts, the address bar and panels consume their own keystrokes.
export function pageKey(e: Modifiers & { capslock?: number; repeat?: number }) {
  if (!e.key || e.super || e.ctrl && !e.altgr) return
  let key = webKeys[e.key]
  if (e.key.length === 1) key = !!e.shift !== !!e.capslock ? e.key.toUpperCase() : e.key
  if (key) return { key, shiftKey: !!e.shift, altKey: !!e.alt, repeat: !!e.repeat }
}
