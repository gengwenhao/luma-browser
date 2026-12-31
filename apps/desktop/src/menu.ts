import type { Browser } from './browser.ts'
import type { Command } from './commands.ts'
import type { Profile } from './profile.ts'
import { startPage } from './library.ts'

export type MenuItem = {
  label: string
  key?: string
  run: () => void
  disabled?: boolean
  group?: boolean
  zoom?: boolean
}

const mac = process.platform === 'darwin'
const mod = mac ? '⌘' : 'Ctrl+'
const shift = mac ? '⇧⌘' : 'Ctrl+Shift+'

export function menuItems(tab: Browser, profile: Profile, run: (command: Command) => void) {
  function item(label: string, command: Command, key = '', group = false, disabled = false): MenuItem {
    return { label, run: () => run(command), key, group, disabled }
  }
  const bookmark = profile.library.bookmarks.some(entry => entry.url === tab.address)
    ? '移除当前书签' : '添加书签'
  const addBookmark = item(bookmark, 'bookmark', mod + 'D', false, tab.address === startPage)
  const restore = item('重新打开关闭的标签页', 'restore', shift + 'T', false, !profile.closed.length)
  const source = item('查看网页源代码', 'source', mac ? '⌥⌘U' : 'Ctrl+U', true)
  const console = item('控制台', 'console', mac ? '⌥⌘J' : 'Ctrl+Shift+J')
  const newTab = item('新建标签页', 'new', mod + 'T')
  const save = item('网页另存为…', 'save', mod + 'S')
  const find = item('在网页中查找', 'find', mod + 'F')
  return {
    main: [
      newTab, item('新建窗口', 'window', mod + 'N'), item('新建隐私窗口', 'private', shift + 'N'), restore,
      item('历史记录', 'history', mac ? '⌘Y' : 'Ctrl+H', true, profile.private),
      item('下载内容', 'downloads', mac ? '⇧⌘J' : 'Ctrl+J'),
      item('书签管理', 'bookmarks', mac ? '⌥⌘B' : 'Ctrl+Shift+O'), addBookmark,
      { ...item('网页缩放', 'reset', '', true), zoom: true },
      find, save, item('全屏', 'fullscreen', mac ? '⌃⌘F' : 'F11'),
      source, console, item('清除 Cookie…', 'clearCookies', '', true),
    ],
    tab: [newTab, restore, item('复制标签页', 'duplicate', '', true),
      item('关闭标签页', 'close', mod + 'W'), item('关闭其他标签页', 'otherTabs'), item('关闭右侧标签页', 'rightTabs')],
    page: [item('后退', 'back', mac ? '⌘[' : 'Alt+←', false, !tab.can('back')),
      item('前进', 'forward', mac ? '⌘]' : 'Alt+→', false, !tab.can('forward')),
      item('重新加载', 'reload', mod + 'R'), { ...addBookmark, group: true }, find, save, source, console],
  }
}
