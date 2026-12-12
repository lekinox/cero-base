import { CeroError } from '@cero-base/core/errors'

async function within(promise, ms, what) {
  let timer = null
  const late = new Promise((resolve, reject) => {
    if (ms) timer = setTimeout(() => reject(CeroError.TIMEOUT(what)), ms)
  })
  try {
    return await Promise.race([promise, late])
  } finally {
    clearTimeout(timer)
  }
}

async function overdue(promise, ms, what, onerror) {
  const timer = setTimeout(() => onerror(CeroError.TIMEOUT(what)), ms)
  try {
    return await promise
  } finally {
    clearTimeout(timer)
  }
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
