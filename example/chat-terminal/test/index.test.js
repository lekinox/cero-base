import test from 'brittle'
import { execFile, spawn } from 'child_process'
import { once } from 'events'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'
import { fileURLToPath } from 'url'
import { promisify } from 'util'
import createTestnet from '@hyperswarm/testnet'

const here = dirname(fileURLToPath(import.meta.url))
const CLI = join(here, '..', 'index.js')
// hyperdht's NAT check samples 3 nodes before a same-host connect; a peer of a 3-node testnet
// knows 2, the check fails and the host drops the connection the LAN shortcut already won
const NODES = 4

const run = promisify(execFile)

async function example(t, file) {
  const dir = mkdtempSync(join(here, 'demo-'))
  t.teardown(() => rmSync(dir, { recursive: true, force: true }), { order: 101 })
  const net = await createTestnet(NODES)
  t.teardown(() => net.destroy(), { order: 100 })
  const guide = readFileSync(join(here, '../../..', file), 'utf8')
  const bootstrap = `bootstrap: ${JSON.stringify(net.bootstrap)}`
  for (const [, name, code] of guide.matchAll(/```js\n\/\/ (\w+\.js)\n([\s\S]*?)\n```/g)) {
    const local = code
      .replaceAll(', spec)', ', spec, {})')
      .replaceAll(', spec, {', `, spec, { ${bootstrap}, `)
    for (const line of local.split('\n')) {
      if (line.includes('cero(') && !line.includes(bootstrap))
        throw new Error('Missing local test network')
    }
    writeFileSync(join(dir, name), local)
  }
  await run(process.execPath, ['build.js'], { cwd: dir })
  return dir
}

for (const [file, expected] of [
  ['app.js', ['Hello, Cero!', 'Hello, Cero! true', 'null']],
  ['peers.js', ['See you on Saturday!']],
  ['pair.js', ['true', 'true']]
]) {
  test(`the README example ${file} runs as written`, async (t) => {
    const cwd = await example(t, 'README.md')
    const { stdout } = await run(process.execPath, [file], { cwd, timeout: 30000 })
    t.alike(stdout.trim().split(/\r?\n/), expected)
  })
}

test('the quickstart chat saves messages, quits and reopens', { timeout: 60000 }, async (t) => {
  const dir = await example(t, 'docs/quickstart.md')
  const alice = launch(t, ['alice'], dir)
  const invite = await waitFor(alice, (line) => line.startsWith('Room invite '))
  alice.stdin.write('Hello Bob\n')
  await waitFor(alice, (line) => line === 'you> Hello Bob')
  const bob = launch(t, ['bob', invite.slice('Room invite '.length)], dir)
  await waitFor(bob, (line) => line === 'peer> Hello Bob')
  bob.stdin.write('Hi\x07 Alice\n')
  await waitFor(alice, (line) => line === 'peer> Hi Alice')
  for (const peer of [alice, bob]) {
    const exited = once(peer, 'exit')
    peer.stdin.write('/quit\n')
    t.is((await exited)[0], 0, 'quit exits with stdin still open')
  }

  const again = launch(t, ['bob'], dir)
  await waitFor(again, (line) => line === 'peer> Hello Bob')
  await waitFor(again, (line) => line === 'you> Hi Alice')
  t.pass('Bob has both messages while Alice is offline')
})

test('two terminal instances pair + exchange messages', { timeout: 120000 }, async (t) => {
  const net = await createTestnet(NODES)
  t.teardown(() => net.destroy(), { order: 100 })
  const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

  const host = launch(t, [
    '--create',
    '--name',
    'host',
    '--storage',
    tmp(),
    '--bootstrap',
    bootstrap
  ])
  // invite is a single z32 line, well over 40 chars, no spaces, no leading '#'
  const inv = await waitFor(host, (line) => /^[a-z0-9]{60,}$/.test(line))

  const storage = await t.tmp()
  const args = ['--name', 'guest', '--storage', storage, '--bootstrap', bootstrap]
  const guest = launch(t, ['--join', inv, ...args])

  // Wait for guest to print its boot banner ("# room: ...") so we know it's wired
  await waitFor(guest, (line) => line.startsWith('# room:'))

  host.stdin.write('hello from host\n')
  await waitFor(guest, (line) => line.includes('hello from host'))
  t.pass('guest saw host message')

  guest.stdin.write('hi back\n')
  await waitFor(host, (line) => line.includes('hi back'))
  t.pass('host saw guest message')

  for (const peer of [host, guest]) {
    const exited = once(peer, 'exit')
    peer.stdin.write('/quit\n')
    t.is((await exited)[0], 0)
  }
  const again = launch(t, args)
  await waitFor(again, (line) => line.includes('hello from host'))
  await waitFor(again, (line) => line.includes('hi back'))
  t.pass('the guest reopened the conversation with the host offline')
})

test(
  'a second machine links as a device of the first, by invite, approved there',
  { timeout: 120000 },
  async (t) => {
    const net = await createTestnet(NODES)
    t.teardown(() => net.destroy(), { order: 100 })
    const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

    const host = launch(t, ['--name', 'host', '--storage', tmp(), '--bootstrap', bootstrap])
    const you = await waitFor(host, (line) => line.startsWith('# you:'))
    const roomInvite = await waitFor(host, (line) => /^[a-z0-9]{60,}$/.test(line))
    host.stdin.write('/link\n')
    const invite = await waitFor(
      host,
      (line) => /^[a-z0-9]{60,}$/.test(line) && line !== roomInvite
    )

    const device = launch(t, ['--link', invite, '--storage', tmp(), '--bootstrap', bootstrap])
    const asked = await waitFor(device, (line) => line.startsWith('# device request '))
    const id = asked.split(' ')[3].replace(':', '')
    await waitFor(host, (line) => line.startsWith(`# device request ${id}:`))
    t.pass('the host shows the same request id')

    host.stdin.write(`/approve ${id}\n`)
    await waitFor(host, (line) => line === `# device request ${id} approved`)
    const linked = await waitFor(device, (line) => line.startsWith('# you:'))
    t.is(
      linked.slice(linked.indexOf('(')),
      you.slice(you.indexOf('(')),
      'the same identity on both machines'
    )
  }
)

test("a peer's name and text print without their control bytes", { timeout: 120000 }, async (t) => {
  const net = await createTestnet(NODES)
  t.teardown(() => net.destroy(), { order: 100 })
  const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

  const host = launch(t, ['--name', 'ho\x1b[2Jst', '--storage', tmp(), '--bootstrap', bootstrap])
  const inv = await waitFor(host, (line) => /^[a-z0-9]{60,}$/.test(line))
  const guest = launch(t, ['--join', inv, '--storage', tmp(), '--bootstrap', bootstrap])
  await waitFor(guest, (line) => line.startsWith('# room:'))

  host.stdin.write('\x1b]0;owned\x07hello\n')
  const line = await waitFor(guest, (line) => line.includes('hello'))
  t.absent(/\p{Cc}/u.test(line), 'no control bytes reach the terminal')
})

test('the phrase is read from stdin, not from the command line', { timeout: 120000 }, async (t) => {
  const net = await createTestnet(NODES)
  t.teardown(() => net.destroy(), { order: 100 })
  const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

  const host = launch(t, ['--name', 'host', '--storage', tmp(), '--bootstrap', bootstrap])
  const you = await waitFor(host, (line) => line.startsWith('# you:'))
  const shown = await waitFor(host, (line) => line.startsWith('# phrase'))
  const phrase = shown.slice(shown.indexOf(': ') + 2)

  const device = launch(t, ['--phrase', '--storage', tmp(), '--bootstrap', bootstrap])
  device.stdin.write(phrase + '\n')
  const recovered = await waitFor(device, (line) => line.startsWith('# you:'))
  t.is(recovered.slice(recovered.indexOf('(')), you.slice(you.indexOf('(')), 'the same identity')
})

test('an empty line for the phrase creates no identity', { timeout: 120000 }, async (t) => {
  const net = await createTestnet(NODES)
  t.teardown(() => net.destroy(), { order: 100 })
  const bootstrap = net.bootstrap.map((b) => `${b.host}:${b.port}`).join(',')

  const device = launch(t, ['--phrase', '--storage', tmp(), '--bootstrap', bootstrap])
  const exited = new Promise((resolve) => device.on('exit', resolve))
  device.stdin.write('\n')
  t.is(await exited, 1, 'refused')
  t.absent(
    device.lines.some((line) => line.startsWith('# you:')),
    'no identity'
  )
})

function tmp() {
  return mkdtempSync(join(tmpdir(), 'chat-terminal-test-'))
}

function launch(t, args, cwd) {
  const proc = spawn(process.execPath, [cwd ? 'chat.js' : CLI, ...args], { cwd })
  proc.lines = []
  proc.waiters = []
  let buf = ''
  proc.stdout.on('data', (chunk) => {
    buf += chunk.toString('utf8')
    let i
    while ((i = buf.indexOf('\n')) !== -1) {
      const line = buf.slice(0, i)
      buf = buf.slice(i + 1)
      proc.lines.push(line)
      for (const w of proc.waiters.splice(0)) {
        if (w.pred(line)) w.resolve(line)
        else proc.waiters.push(w)
      }
    }
  })
  proc.stderr.on('data', (chunk) => {
    process.stderr.write(`[${args[0]}] ${chunk}`)
  })
  t.teardown(() => {
    proc.kill('SIGTERM')
  })
  return proc
}

function waitFor(proc, pred, timeoutMs = 60000) {
  for (const line of proc.lines) if (pred(line)) return Promise.resolve(line)
  return new Promise((resolve, reject) => {
    const w = { pred, resolve }
    proc.waiters.push(w)
    const t = setTimeout(() => {
      proc.waiters = proc.waiters.filter((x) => x !== w)
      reject(new Error(`timeout waiting for line. saw:\n${proc.lines.join('\n')}`))
    }, timeoutMs)
    const orig = w.resolve
    w.resolve = (line) => {
      clearTimeout(t)
      orig(line)
    }
  })
}

test('the cheat sheet chat saves and reads a message', async (t) => {
  const cwd = await example(t, 'docs/cheatsheet.md')
  const { stdout } = await run(process.execPath, ['app.js'], { cwd, timeout: 30000 })
  t.is(stdout.trim(), 'Hello, Cero!')
})
