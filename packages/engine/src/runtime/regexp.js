// QuickJS lacks the legacy capture properties used by older script loaders.
// Keep the last successful match in this realm, never on the Node constructor.
(() => {
  if ('$1' in RegExp) return
  const prototype = RegExp.prototype
  const exec = Function.prototype.call.bind(prototype.exec)
  const slice = Function.prototype.call.bind(Array.prototype.slice)
  let groups = []
  prototype.exec = {
    exec(input) {
      const match = exec(this, input)
      if (match && Object.getPrototypeOf(this) === prototype) groups = slice(match, 1, 10)
      return match
    },
  }.exec
  for (let i = 1; i <= 9; i++) {
    Object.defineProperty(RegExp, '$' + i, { configurable: true, get: () => groups[i - 1] ?? '' })
  }
})
