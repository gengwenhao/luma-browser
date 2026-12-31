import type { MessagePort } from 'node:worker_threads'
import type { Rect } from '../frame.ts'

export type Snapshot = {
  height: number
  boxes: (Rect & { id: number; css: Record<string, string>; order: number })[]
  png?: string
}

export interface LayoutRequest {
  width: number
  height: number
  html?: string
  port: MessagePort
  // Synchronous reads wait only for geometry. Painting always goes through the asynchronous path.
  wake?: Int32Array<SharedArrayBuffer>
}

export type Reply = { result: Snapshot } | { error: string }
