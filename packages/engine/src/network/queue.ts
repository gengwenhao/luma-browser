// Hand a released slot directly to the oldest waiter. A queued request can
// be cancelled while waiting and must never reach the transport in that case.
export function requestQueue(limit: number) {
  const waiting: (() => void)[] = []
  let active = 0
  return async function run<T>(signal: AbortSignal, load: () => Promise<T>) {
    if (active >= limit) await new Promise<void>(resolve => waiting.push(resolve))
    else active++
    try {
      signal.throwIfAborted()
      return await load()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else active--
    }
  }
}
