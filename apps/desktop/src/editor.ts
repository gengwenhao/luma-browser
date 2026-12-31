type Snapshot = { text: string; cursor: number; anchor: number }

// Store offsets in Unicode code points so Backspace never splits a surrogate pair.
export class Editor {
  text: string
  cursor: number
  anchor: number
  fieldId?: number
  #undo: Snapshot[] = []
  #redo: Snapshot[] = []

  constructor(text: string, fieldId?: number) {
    this.text = text
    this.cursor = Array.from(text).length
    this.anchor = fieldId === undefined ? 0 : this.cursor
    this.fieldId = fieldId
  }

  get selected() { return this.anchor !== this.cursor }
  get start() { return Math.min(this.anchor, this.cursor) }
  get end() { return Math.max(this.anchor, this.cursor) }
  get selection() { return Array.from(this.text).slice(this.start, this.end).join('') }

  #snapshot() { return { text: this.text, cursor: this.cursor, anchor: this.anchor } }

  insert(value: string, remove = 0) {
    const chars = Array.from(this.text)
    const start = this.start - (remove < 0 ? 1 : 0)
    const size = this.end - this.start + Math.abs(remove)
    const clean = Array.from(value.replace(/[\u0000-\u001f]/g, '')).slice(0, Math.max(0, 4096 - chars.length + size))
    if (!size && !clean.length) return
    this.#undo.push(this.#snapshot())
    if (this.#undo.length > 64) this.#undo.shift()
    this.#redo.length = 0
    chars.splice(start, size, ...clean)
    this.anchor = this.cursor = start + clean.length
    this.text = chars.join('')
  }

  key(key: string, shift = false) {
    const end = Array.from(this.text).length
    if (key === 'undo' || key === 'redo') {
      const from = key === 'undo' ? this.#undo : this.#redo
      const to = key === 'undo' ? this.#redo : this.#undo
      const entry = from.pop()
      if (entry) {
        to.push(this.#snapshot())
        Object.assign(this, entry)
      }
      return
    }
    if (key === 'selectAll') {
      this.anchor = 0
      this.cursor = end
      return
    }
    if (key === 'backspace' || key === 'delete') {
      if (this.selected) return this.insert('')
      if (key === 'backspace' && this.cursor > 0) this.insert('', -1)
      if (key === 'delete' && this.cursor < end) this.insert('', 1)
      return
    }
    if (key === 'left') this.cursor = this.selected && !shift ? this.start : Math.max(0, this.cursor - 1)
    if (key === 'right') this.cursor = this.selected && !shift ? this.end : Math.min(end, this.cursor + 1)
    if (key === 'home') this.cursor = 0
    if (key === 'end') this.cursor = end
    if (!shift) this.anchor = this.cursor
  }
}
