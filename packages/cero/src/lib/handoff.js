const HANDED = ['remote-contiguous-length', 'peer-remove', 'close']

function out(core) {
  return !!core.closing || core.peers.length === 0 || core.remoteContiguousLength >= core.length
}

async function handoff(databases, ms, held) {
  const cores = databases
    .map((database) => database?.bee?.local)
    .filter((core) => core && !out(core))
  if (cores.length === 0) return
  await new Promise((resolve) => {
    const check = () => cores.every(out) && done()
    const done = () => {
      clearTimeout(timer)
      for (const core of cores) for (const name of HANDED) core.off(name, check)
      held(null)
      resolve()
    }
    const timer = setTimeout(done, ms)
    for (const core of cores) for (const name of HANDED) core.on(name, check)
    held(done)
  })
}

export { handoff }
