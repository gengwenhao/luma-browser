import { MessageChannel, receiveMessageOnPort, Worker } from 'node:worker_threads'
import { once } from 'node:events'
import { loadImage } from '@napi-rs/canvas'
import { control, type Element } from '../../dom/index.ts'
import { isTarget, type Box, type Frame } from '../frame.ts'
import type { CreateRenderer } from '../index.ts'
import type { LayoutRequest, Reply, Snapshot } from './protocol.ts'
import { project } from './projection.ts'

function unpack(reply: Reply) {
  if ('error' in reply) throw new Error(reply.error)
  return reply.result
}

function frame(snapshot: Snapshot, elements: Map<number, Element>): Frame {
  const styles = new Map<number, Record<string, string>>()
  const clips = new Map<number, Box>()
  const boxes: Box[] = []
  for (const { id, order, css, ...rect } of snapshot.boxes.sort((a, b) => a.order - b.order)) {
    const node = elements.get(id)
    if (!node) continue
    styles.set(id, css)
    if (css.visibility === 'hidden') continue
    const clip = node.parent && clips.get(node.parent.nodeId)
    const box: Box = { ...rect, node, radius: 0, clip, inert: css['pointer-events'] === 'none', field: control(node) === 'text' }
    const px = (key: string) => parseFloat(css[key] ?? '') || 0
    const clientWidth = Math.max(0, rect.width - px('border-left-width') - px('border-right-width'))
    const clientHeight = Math.max(0, rect.height - px('border-top-width') - px('border-bottom-width'))
    box.metrics = { clientWidth, clientHeight,
      contentWidth: Math.max(0, clientWidth - px('padding-left') - px('padding-right')),
      contentHeight: Math.max(0, clientHeight - px('padding-top') - px('padding-bottom')) }
    if (node.tag !== 'html' && node.tag !== 'body' && ['hidden', 'clip', 'auto', 'scroll'].includes(css['overflow-y'] ?? '')) {
      clips.set(id, box)
    } else if (clip) clips.set(id, clip)
    boxes.push(box)
  }
  return {
    height: snapshot.height, boxes, targets: boxes.filter(isTarget), drawings: [],
    computedStyle: node => styles.get(node.nodeId) ?? {},
  }
}

export const createChromiumRenderer: CreateRenderer = async (doc, files) => {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { execArgv: [] })
  const lifetime = new AbortController()
  let version = -1
  let projection: ReturnType<typeof project>
  worker.on('error', error => lifetime.abort(error))
  worker.on('exit', () => lifetime.abort(new Error('Layout process exited')))

  function deadline(ms: number) {
    return AbortSignal.any([lifetime.signal, AbortSignal.timeout(ms)])
  }

  function dispose() {
    if (lifetime.signal.aborted) return
    lifetime.abort(new Error('Renderer closed'))
    worker.postMessage(null)
  }
  try {
    await once(worker, 'message', { signal: deadline(16000) })
  } catch (error) {
    dispose()
    throw error
  }

  function send(width: number, height: number, wake?: Int32Array<SharedArrayBuffer>) {
    lifetime.signal.throwIfAborted()
    if (width < 1 || width > 8192 || height > 8192) throw new Error('Unsupported viewport')
    let html: string | undefined
    if (version !== doc.revision) {
      projection = project(doc.body, doc.styles, files)
      html = projection.html
      version = doc.revision
    }
    const { port1, port2 } = new MessageChannel()
    const request: LayoutRequest = { width: Math.round(width), height: Math.round(height || 706), html, port: port2, wake }
    worker.postMessage(request, [port2])
    return { port: port1, elements: projection.elements }
  }

  // DOM reads are synchronous. A dedicated reply port prevents an in-flight paint from stealing this response.
  function measure(width: number, height: number) {
    const wake = new Int32Array(new SharedArrayBuffer(4))
    const { port, elements } = send(width, height, wake)
    try {
      if (Atomics.wait(wake, 0, 0, 1500) === 'timed-out') throw new Error('Layout read timed out')
      const reply = receiveMessageOnPort(port)?.message as Reply | undefined
      if (!reply) throw new Error('Layout read failed')
      return frame(unpack(reply), elements)
    } finally { port.close() }
  }

  async function present(width: number, height: number) {
    const { port, elements } = send(width, height)
    try {
      const [reply] = await once(port, 'message', { signal: deadline(10000) })
      const snapshot = unpack(reply)
      const surface = await loadImage(Buffer.from(snapshot.png!, 'base64'))
      return { ...frame(snapshot, elements), surface }
    } finally { port.close() }
  }

  return Object.assign(measure, { present, dispose })
}
