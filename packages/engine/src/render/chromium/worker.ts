import { parentPort } from 'node:worker_threads'
import { chromium } from 'playwright-core'
import type { LayoutRequest, Reply, Snapshot } from './protocol.ts'

const channel = parentPort!
const browser = await chromium.launch({
  channel: process.env.LUMA_CHROME_PATH ? undefined : 'chrome',
  executablePath: process.env.LUMA_CHROME_PATH,
  headless: true, chromiumSandbox: true, timeout: 12000,
  args: ['--disable-background-networking', '--disable-extensions'],
})
const context = await browser.newContext({ viewport: null, javaScriptEnabled: false, serviceWorkers: 'block', offline: true })
await context.route('**/*', route => route.abort())
const page = await context.newPage()
const session = await context.newCDPSession(page)
await session.send('Emulation.setScriptExecutionDisabled', { value: true })
const { frameTree } = await session.send('Page.getFrameTree')
let viewportWidth = 0, viewportHeight = 0
const properties = ['display', 'visibility', 'pointer-events', 'color', 'background-color', 'font-size', 'line-height',
  'font-weight', 'width', 'height', 'position', 'opacity', 'transform', 'overflow-x', 'overflow-y', 'box-sizing',
  ...['top', 'left', 'bottom', 'right'].flatMap(side => ['padding-' + side, 'border-' + side + '-width'])]

async function layout({ width, height, html, wake }: LayoutRequest) {
  // Use one CDP session for emulation and capture. Two viewport owners can produce
  // correct layout boxes but a cropped or repeated bottom strip on macOS.
  if (width !== viewportWidth || height !== viewportHeight) {
    await session.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false })
    viewportWidth = width
    viewportHeight = height
  }
  if (html !== undefined) await session.send('Page.setDocumentContent', { frameId: frameTree.frame.id, html })
  const { documents, strings } = await session.send('DOMSnapshot.captureSnapshot', {
    computedStyles: properties, includePaintOrder: true,
  })
  const { nodes, layout, contentHeight } = documents[0]!
  const result: Snapshot = { height: Math.max(height, Math.ceil(contentHeight ?? 0)), boxes: [] }
  for (const [index, node] of layout.nodeIndex.entries()) {
    const attrs = nodes.attributes?.[node]
    if (!attrs || strings[attrs[0]!] !== 'data-luma-node') continue
    const id = Number(strings[attrs[1]!])
    const [x = 0, y = 0, w = 0, h = 0] = layout.bounds[index]!
    const css: Record<string, string> = {}
    layout.styles[index]?.forEach((value, i) => { css[properties[i]!] = strings[value] ?? '' })
    result.boxes.push({ id, x, y, width: w, height: h, css, order: layout.paintOrders?.[index] ?? 0 })
  }
  if (!wake) {
    if (width * result.height > 16_777_216 || result.height > 16384) throw new Error('Chromium frame exceeds the pixel limit')
    const { data } = await session.send('Page.captureScreenshot', {
      format: 'png', captureBeyondViewport: true, optimizeForSpeed: true,
      clip: { x: 0, y: 0, width, height: result.height, scale: 1 },
    })
    result.png = data
  }
  return result
}

async function handle(request: LayoutRequest) {
  let reply: Reply
  try { reply = { result: await layout(request) } }
  catch (error) { reply = { error: String(error).slice(0, 240) } }
  request.port.postMessage(reply)
  request.port.close()
  if (request.wake) {
    Atomics.store(request.wake, 0, 1)
    Atomics.notify(request.wake, 0)
  }
}

let queue = Promise.resolve()
channel.on('message', (request: LayoutRequest | null) => {
  if (!request) {
    channel.close()
    void browser.close()
    return
  }
  queue = queue.then(() => handle(request))
})
channel.postMessage('ready')
