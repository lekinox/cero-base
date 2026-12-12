import { CeroError } from '@cero-base/core/errors'

async function within(promise, ms, what) {
  if (!ms) return promise
  const { promise: late, reject } = Promise.withResolvers()
  const timer = setTimeout(() => reject(CeroError.TIMEOUT(what)), ms)
  return Promise.race([promise, late]).finally(() => clearTimeout(timer))
}

function overdue(promise, ms, what, onTimeout) {
  const timer = setTimeout(() => onTimeout(CeroError.TIMEOUT(what)), ms)
  return Promise.resolve(promise).finally(() => clearTimeout(timer))
}

async function until(emitters, check, signal) {
  let wake = () => {}
  const heard = () => wake()
  for (const emitter of emitters) emitter.on('update', heard)
  signal.addEventListener('abort', heard)
  try {
    while (!signal.aborted) {
      const next = new Promise((resolve) => (wake = resolve))
      if (await check()) return
      await next
    }
  } finally {
    for (const emitter of emitters) emitter.off('update', heard)
    signal.removeEventListener('abort', heard)
  }
}

export { within, overdue, until }
