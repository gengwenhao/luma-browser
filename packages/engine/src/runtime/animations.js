// Script animations share the page's render opportunity and timestamp with
// requestAnimationFrame. Handle 0 schedules a tick without a script callback.
((bridge, ids, installEffects, privateSlot) => {
  const { animation, animatedStyle } = bridge
  const owners = privateSlot(), active = new Set(), applied = new WeakMap()
  const effects = privateSlot(), dirty = new Set(), ticking = new Set()
  const order = new WeakMap(), state = new WeakMap(), replace = new Set()
  const events = []
  let now = performance.now(), scheduled = false, sampling = false, sequence = 0
  function requestTick() {
    if (!scheduled) scheduled = !!animation(0, 0)
  }
  class AnimationTimeline {}
  class DocumentTimeline extends AnimationTimeline {
    #origin
    constructor(options) {
      super()
      this.#origin = Number(options?.originTime ?? 0)
      if (!Number.isFinite(this.#origin)) throw new TypeError('Invalid origin time')
    }
    get currentTime() { return now - this.#origin }
  }
  const timeline = new DocumentTimeline()
  class AnimationPlaybackEvent extends Event {
    constructor(type, options) {
      super(type, options)
      this.currentTime = options?.currentTime ?? null
      this.timelineTime = options?.timelineTime ?? null
    }
  }
  function notify(player, type) {
    const event = new AnimationPlaybackEvent(type, { currentTime: player.currentTime, timelineTime: player.timeline?.currentTime })
    events.push([player, event])
    if (!sampling) requestTick()
  }
  function deferred() {
    let resolve, reject
    const promise = new Promise((done, fail) => { resolve = done; reject = fail })
    return { promise, resolve, reject }
  }
  function abort(task) {
    if (!task) return
    task.promise.catch(() => {})
    task.reject(new DOMException('Animation canceled', 'AbortError'))
  }
  function timeValue(value) {
    if (value instanceof CSSNumericValue) return value.unit === 'number' ? value.value : value.to('ms').value
    const n = +value
    if (!Number.isFinite(n)) throw new TypeError('Invalid time')
    return n
  }

  const stack = node => [...effects.get(node) ?? []].sort((a, b) => order.get(a) - order.get(b))
  // A finished fill survives until later fills cover every property on
  // the same target and pseudo-element. Persisted effects still cover others.
  function prune(node) {
    const covered = new Map(), removed = []
    for (const player of stack(node).reverse()) {
      if (!player.timeline || player.pending || player.playState !== 'finished') continue
      const effect = player.effect
      if (effect.getComputedTiming().progress === null) continue
      const key = effect.pseudoElement
      if (!covered.has(key)) covered.set(key, new Set())
      const keys = covered.get(key)
      const properties = [...effect.properties()]
      if (player.replaceState === 'active' && properties.every(p => keys.has(p))) removed.push(player)
      else for (const p of properties) keys.add(p)
    }
    for (const player of removed.reverse()) {
      state.set(player, 'removed')
      active.delete(player)
      effects.get(node).delete(player)
      dirty.add(node)
      queueMicrotask(() => notify(player, 'remove'))
    }
  }
  function paint(node) {
    if (!node) return
    const groups = Object.create(null)
    for (const player of stack(node)) {
      const effect = player.effect
      const timing = effect.getComputedTiming()
      if (timing.progress != null) effect.sample(timing, groups[effect.pseudoElement?.slice(2) ?? ''] ??= Object.create(null))
    }
    const text = Object.keys(groups).length ? JSON.stringify(groups) : ''
    if (text !== (applied.get(node) ?? '')) {
      animatedStyle(ids.get(node), text)
      applied.set(node, text)
    }
  }
  function refresh(player, oldTarget, sampling) {
    if (!player) return
    const target = player.effect?.target
    if (player.replaceState === 'removed' || player.playState === 'idle' || player.playState === 'finished' && !player.pending &&
        player.effect?.getComputedTiming().progress == null) active.delete(player)
    else active.add(player)
    if (oldTarget && oldTarget !== target) {
      effects.get(oldTarget)?.delete(player)
      paint(oldTarget)
    }
    if (target) {
      if (!effects.has(target)) effects.set(target, new Set())
      if (active.has(player)) effects.get(target).add(player)
      else effects.get(target).delete(player)
      if (sampling) dirty.add(target)
      else paint(target)
    }
    if (player.timeline && (player.pending || player.playState === 'running' && player.playbackRate)) {
      ticking.add(player)
      requestTick()
    } else ticking.delete(player)
    if (target && active.has(player) && player.playState === 'finished') {
      replace.add(target)
      if (!sampling) requestTick()
    }
  }
  const updates = privateSlot()
  const pseudo = installEffects(bridge, ids, owners, (player, oldTarget) => updates.get(player)?.(oldTarget))

  class Animation extends EventTarget {
    #effect = null
    #start = null
    #hold = null
    #rate = 1
    #pendingRate = null
    #task = null
    #ready
    #done = null
    #finished = false
    id = ''
    onfinish = null
    oncancel = null
    onremove = null
    constructor(effect = null, source = timeline) {
      super()
      if (source !== null && !(source instanceof AnimationTimeline)) throw new TypeError('Invalid timeline')
      this.timeline = source
      order.set(this, sequence++)
      updates.set(this, target => this.#update(target))
      this.effect = effect
    }
    get replaceState() { return state.get(this) ?? 'active' }
    persist() {
      state.set(this, 'persisted')
      refresh(this)
    }
    get effect() { return this.#effect }
    set effect(value) {
      if (value != null && !(value instanceof AnimationEffect)) throw new TypeError('Invalid effect')
      if (value === this.#effect) return
      const old = this.#effect
      if (old) owners.delete(old)
      if (value) {
        const other = owners.get(value)
        if (other) other.effect = null
        owners.set(value, this)
      }
      this.#effect = value ?? null
      this.#update(old?.target)
    }
    get #end() { return this.#effect?.getComputedTiming().endTime ?? 0 }
    get #clock() { return this.timeline?.currentTime ?? null }
    get startTime() { return this.#start }
    set startTime(value) {
      const time = this.currentTime
      this.#start = value == null ? null : timeValue(value)
      this.#complete()
      this.#hold = value == null || !this.#rate ? time : null
      this.#update()
    }
    get currentTime() {
      if (this.#hold !== null) return this.#hold
      return this.#start === null || this.#clock === null ? null : (this.#clock - this.#start) * this.#rate
    }
    set currentTime(value) {
      if (value == null) {
        if (this.currentTime !== null) throw new TypeError('Cannot clear current time')
        return
      }
      const time = timeValue(value)
      if (this.#task?.action === 'pause') {
        this.#start = null
        this.#complete()
      }
      if (this.#start === null || !this.#rate || this.#clock === null) this.#hold = time
      else { this.#start = this.#clock - time / this.#rate; this.#hold = null }
      this.#update()
    }
    get playbackRate() { return this.#rate }
    set playbackRate(value) {
      if (!Number.isFinite(+value)) throw new TypeError('Invalid playback rate')
      const time = this.currentTime
      this.#pendingRate = null
      this.#rate = +value
      if (time !== null) this.currentTime = time
    }
    get pending() { return !!this.#task }
    get ready() { return this.#ready ??= Promise.resolve(this) }
    get finished() {
      if (!this.#done) {
        this.#done = deferred()
        if (this.#finished) this.#done.resolve(this)
      }
      return this.#done.promise
    }
    get playState() {
      const t = this.currentTime
      if (t === null && this.#start === null && !this.pending) return 'idle'
      if (this.#task?.action === 'pause' || this.#start === null && !this.pending) return 'paused'
      if (t !== null && (this.#rate > 0 && t >= this.#end || this.#rate < 0 && t <= 0)) return 'finished'
      return 'running'
    }
    #update(oldTarget, sync = false, sampling = false) {
      const finished = this.playState === 'finished' && !this.pending
      if (finished && this.#hold === null) this.#hold = this.currentTime
      if (finished && !this.#finished) {
        const complete = () => {
          if (this.#finished || this.playState !== 'finished' || this.pending) return
          this.#finished = true
          this.#done?.resolve(this)
          notify(this, 'finish')
        }
        if (sync) complete()
        else queueMicrotask(complete)
      } else if (!finished && this.#finished) {
        this.#done = null
        this.#finished = false
        if (!this.pending && this.#rate && this.#start !== null && this.#clock !== null) this.#hold = null
      }
      refresh(this, oldTarget, sampling)
    }
    #pend(action) {
      this.#task ??= deferred()
      this.#task.action = action
      this.#ready = this.#task.promise
      this.#update()
    }
    #complete() {
      this.#rate = this.#pendingRate ?? this.#rate
      this.#pendingRate = null
      this.#task?.resolve(this)
      this.#task = null
    }
    play() {
      const time = this.currentTime
      if (this.#rate < 0 && (time === null || time <= 0 || time > this.#end)) {
        if (!Number.isFinite(this.#end)) throw new DOMException('Infinite animation', 'InvalidStateError')
        this.#hold = this.#end
      } else if (time === null || this.#rate > 0 && (time < 0 || time >= this.#end)) this.#hold = 0
      else if (this.playState === 'running') return
      if (this.#hold !== null) this.#start = null
      this.#pend('play')
    }
    pause() {
      if (this.playState === 'paused') return
      if (this.currentTime === null && this.#rate < 0 && !Number.isFinite(this.#end)) {
        throw new DOMException('Infinite animation', 'InvalidStateError')
      }
      if (this.currentTime === null) this.#hold = this.#rate < 0 ? this.#end : 0
      this.#pend('pause')
    }
    reverse() {
      if (this.#clock === null) throw new DOMException('Inactive timeline', 'InvalidStateError')
      this.playbackRate = -this.#rate
      this.play()
    }
    updatePlaybackRate(rate) {
      if (!Number.isFinite(+rate)) throw new TypeError('Invalid playback rate')
      if (!this.pending && this.playState !== 'running') { this.playbackRate = rate; return }
      this.#pendingRate = +rate
      if (!this.pending) this.#pend('play')
    }
    finish() {
      const rate = this.#pendingRate ?? this.#rate
      if (!rate || rate > 0 && !Number.isFinite(this.#end)) throw new DOMException('Cannot finish', 'InvalidStateError')
      this.#complete()
      this.#hold = this.#rate < 0 ? 0 : this.#end
      if (this.#clock !== null) this.#start = this.#clock - this.#hold / this.#rate
      this.#update(null, true)
    }
    cancel() {
      if (this.playState === 'idle') return
      abort(this.#task)
      abort(this.#done)
      if (this.#task) this.#ready = undefined
      this.#start = this.#hold = this.#task = this.#done = this.#pendingRate = null
      this.#finished = false
      refresh(this)
      notify(this, 'cancel')
    }
    tick() {
      if (this.#clock === null || !this.pending && this.playState === 'paused') return
      if (this.#task) {
        const pause = this.#task.action === 'pause'
        // Capture the position under the old rate, then rebase the start
        // time against this frame so a rate change cannot jump the playhead.
        if (pause || this.#pendingRate !== null) this.#hold = this.currentTime
        this.#complete()
        if (pause) {
          this.#start = null
        } else if (this.#hold !== null) {
          this.#start = this.#clock - (this.#rate ? this.#hold / this.#rate : 0)
          if (this.#rate) this.#hold = null
        }
      }
      if (this.playState === 'finished' && this.#hold === null) this.#hold = this.#rate < 0 ? 0 : this.#end
      this.#update(null, false, true)
    }
  }

  const animations = (root, subtree, selector) => Array.from(active).filter(player => {
    const target = player.effect?.target
    if (!target || player.effect.getComputedTiming().progress == null &&
      (!player.playbackRate || player.playState === 'finished')) return false
    return target?.isConnected && (subtree && root.contains(target) || target === root && player.effect.pseudoElement === selector)
  })
  Object.defineProperty(Document.prototype, 'timeline', { get() { return this === document ? timeline : null } })
  Document.prototype.getAnimations = function () { return animations(this, true) }
  Element.prototype.getAnimations = function (options) { return animations(this, options?.subtree, pseudo(options?.pseudoElement)) }
  Element.prototype.animate = function (frames, options) {
    const effect = new KeyframeEffect(this, frames, options)
    const player = new Animation(effect, options?.timeline === undefined ? this.ownerDocument.timeline : options.timeline)
    if (options?.id !== undefined) player.id = String(options.id)
    player.play()
    return player
  }
  Object.assign(globalThis, { Animation, AnimationTimeline, DocumentTimeline, AnimationPlaybackEvent })
  for (const type of [Animation, AnimationEffect, KeyframeEffect, AnimationTimeline, DocumentTimeline, AnimationPlaybackEvent]) {
    Object.defineProperty(type.prototype, Symbol.toStringTag, { value: type.name, configurable: true })
  }
  return function* (time) {
    now = time
    scheduled = false
    if (ticking.size || replace.size) {
      sampling = true
      try {
        for (const player of [...ticking]) player.tick()
        for (const target of replace) prune(target)
        replace.clear()
        for (const target of dirty) paint(target)
        dirty.clear()
        // Resolve ready/finished promises before dispatching playback
        // events. Both steps run before the first animation frame callback.
        yield
      } finally { sampling = false }
    }
    for (const [player, event] of events.splice(0)) {
      player.dispatchEvent(event)
      yield
    }
  }
})
