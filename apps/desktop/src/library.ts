import { readFile } from 'node:fs/promises'
import { defaultEngine, type Engine } from '@luma/engine'

export const startPage = 'luma://start'
export const lab = 'luma://lab'
export const home = 'luma://notes/coast'
const examples = new URL('../../../examples/', import.meta.url)

export async function loadArticle(address: string, width: number, engine: Engine = defaultEngine, height = 0) {
  if (address === startPage) {
    const [html, logo, sky] = await Promise.all([
      readFile(new URL('start.html', import.meta.url), 'utf8'),
      readFile(new URL('luma.svg', import.meta.url)),
      readFile(new URL('aurora.svg', import.meta.url)),
    ])
    return engine.openPage(html, width, { height, images: new Map([['luma.svg', logo], ['aurora.svg', sky]]) })
  }
  if (address === lab) {
    return engine.openPage(await readFile(new URL('scheduling.html', examples), 'utf8'), width, { height })
  }
  const name = new Map([[home, 'coast'], ['luma://notes/lake', 'lake']]).get(address)
  if (!name) throw new Error('Unknown local page')
  const html = await readFile(new URL(name + '.html', examples), 'utf8')
  const image = await readFile(new URL(name + '.svg', examples))
  return engine.openPage(html, width, { height, images: new Map([[name + '.svg', image]]) })
}
