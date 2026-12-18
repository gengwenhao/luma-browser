import { mkdir, writeFile } from 'node:fs/promises'
import { rasterize } from '@luma/render'
import { Browser } from './browser.ts'
import { address, agentMode } from './options.ts'
import { home, loadArticle } from './library.ts'

const width = 1000
await mkdir('out', { recursive: true })
if (address) await captureWeb(address)
else await captureArticle()

async function captureWeb(address: string) {
  const browser = await Browser.start(width, 760, agentMode)
  try {
    await browser.open(address)
    if (browser.status) throw new Error(browser.status)
    await writeFile('out/page.png', browser.draw().toBuffer('image/png'))
    console.log('out/page.png')
  } finally {
    await browser.close()
  }
}

async function captureArticle() {
  const page = await loadArticle(home, width)
  try {
    for (const name of ['coast', 'expanded']) {
      if (name === 'expanded') {
        const button = page.frame.targets.find(box => box.node.tag === 'button')!
        page.pointerDown(button.x + 8, button.y + 8)
        page.pointerUp(button.x + 8, button.y + 8)
      }
      if (page.errors.length) throw new Error(page.errors.join('\n'))
      const output = 'out/' + name + '.png'
      await writeFile(output, rasterize(page.frame, width).toBuffer('image/png'))
      console.log(output)
    }
  } finally {
    page.close()
  }
}
