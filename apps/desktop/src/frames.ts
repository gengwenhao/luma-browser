// The native window system may keep the event pump inside a resize gesture.
// Present during that callback, then draw the final size even if the gesture stops between frames.
export function createFrameScheduler(draw: () => void, now = () => performance.now()) {
  const interval = 1000 / 60
  let last = -Infinity
  let timer: ReturnType<typeof setTimeout> | undefined
  let drawing = false
  let closed = false

  function present() {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (closed || drawing) return
    drawing = true
    last = now()
    try { draw() } finally { drawing = false }
  }

  function invalidate() {
    if (closed || timer) return
    const delay = Math.max(0, interval - (now() - last))
    timer = setTimeout(present, delay)
  }

  function resize() {
    if (!drawing && now() - last >= interval - 1) present()
    else invalidate()
  }

  return {
    invalidate, resize, present,
    close() {
      closed = true
      if (timer) clearTimeout(timer)
      timer = undefined
    },
  }
}
