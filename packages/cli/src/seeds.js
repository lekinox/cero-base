export class Seeds {
  constructor(follow) {
    this.follow = follow
    this.wanted = new Map()
    this.running = new Map()
    this.closed = false
  }

  keep(id, links, onchange) {
    if (this.closed) return
    this.wanted.set(id, { links, onchange })
    const all = new Set([...this.wanted.values()].flatMap((room) => room.links))
    for (const [link, seed] of this.running) if (!all.has(link)) seed.stop()
    for (const link of all) if (!this.running.has(link)) this.start(link)
  }

  start(link) {
    const seed = this.follow('seed', [link], {
      onevent: ({ tag, data }) => {
        if (tag !== 'stats' || seed.peers === data.peers) return
        seed.peers = data.peers
        for (const room of this.wanted.values()) if (room.links.includes(link)) room.onchange()
      }
    })
    seed.peers = 0
    this.running.set(link, seed)
    seed.done.catch(noop).finally(() => this.running.delete(link))
  }

  peers(link) {
    return this.running.get(link)?.peers || 0
  }

  close() {
    this.closed = true
    for (const seed of this.running.values()) seed.stop()
  }
}

function noop() {}
