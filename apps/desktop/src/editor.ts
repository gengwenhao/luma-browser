// Store offsets in Unicode code points so Backspace never splits a surrogate pair.
export class Editor {
  text: string
  cursor: number
  selected: boolean
  fieldId?: number

  constructor(text: string, fieldId?: number) {
    this.text = text
    this.cursor = Array.from(text).length
    this.selected = fieldId === undefined
    this.fieldId = fieldId
  }

  insert(value: string) {
    const chars = this.selected ? [] : Array.from(this.text)
    if (this.selected) this.cursor = 0
    const clean = Array.from(value.replace(/[\u0000-\u001f]/g, '')).slice(0, Math.max(0, 4096 - chars.length))
    chars.splice(this.cursor, 0, ...clean)
    this.cursor += clean.length
    this.text = chars.join('')
    this.selected = false
  }

  key(key: string) {
    const chars = Array.from(this.text)
    if (key === 'selectAll') {
      this.selected = true
      this.cursor = chars.length
      return
    }
    if (key === 'left') this.cursor = this.selected ? 0 : Math.max(0, this.cursor - 1)
    if (key === 'right') this.cursor = this.selected ? chars.length : Math.min(chars.length, this.cursor + 1)
    if (key === 'home') this.cursor = 0
    if (key === 'end') this.cursor = chars.length
    if (key === 'backspace' || key === 'delete') {
      if (this.selected) return this.insert('')
      if (key === 'delete') chars.splice(this.cursor, 1)
      else if (this.cursor > 0) chars.splice(--this.cursor, 1)
      this.text = chars.join('')
    }
    this.selected = false
  }
}
