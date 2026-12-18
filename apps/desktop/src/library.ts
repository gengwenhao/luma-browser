import { readFile } from 'node:fs/promises'
import { defaultEngine, type Engine } from '@luma/engine'

export const home = 'luma://notes/coast'
const examples = new URL('../../../examples/', import.meta.url)

export async function loadArticle(address: string, width: number, engine: Engine = defaultEngine) {
  const name = new Map([[home, 'coast'], ['luma://notes/lake', 'lake']]).get(address)
  if (!name) throw new Error('Unknown local page')
  const html = await readFile(new URL(name + '.html', examples), 'utf8')
  const image = await readFile(new URL(name + '.svg', examples))
  return engine.openPage(html, width, { images: new Map([[name + '.svg', image]]) })
}
