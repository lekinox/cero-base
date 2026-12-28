import test from 'brittle'
import fs from 'bare-fs'
import os from 'bare-os'
import path from 'bare-path'
import tui from 'bare-tui'

import { App } from '../src/app.js'
import { makeTools } from './helpers/index.js'

const release = { version: '1.0.0', source: 'src', request: 'req' }

function makeApp({ keys = ['ka', 'kb'], rows = [], ...session } = {}, opts) {
  const room = {
    keys: keys.map((key, i) => ({ id: `m${i}`, key, name: `member ${i}` })),
    get people() {
      return this.keys
    },
    holders(key) {
      const names = this.keys.filter((person) => person.key === key).map(({ name }) => name)
      return names.join(' + ') || 'Not here'
    },
    get others() {
      return this.keys.slice(1)
    },
    get copies() {
      return this.others.length
    },
    config: { publicKeys: keys },
    signatures: () => rows,
    invite: async () => 'code',
    addKey: async () => {}
  }
  const stub = {
    room,
    step: 'key',
    owner: true,
    signer: true,
    signed: false,
    quorum: 2,
    peers: 3,
    signatures: [],
    get count() {
      return `${this.signatures.length}/${this.quorum}`
    },
    live: { version: '1.0.0' },
    release,
    project: { pkg: { version: '1.0.0' }, next: () => '1.0.1', raise: () => {}, dir: '/work/chat' },
    status: { text: 'ready' },
    ...session
  }
  return new App({ session: { title: 'Chat', ...stub }, keys: { key: null }, retry: 1, ...opts })
}

function press(app, key) {
  return app.update({ type: 'key', is: (...names) => names.includes(key) })[1]
}

const MENUS = [
  ['key', {}, ['Create your signing key', 'Invite someone']],
  ['setup', {}, ['Release 1.0.0', 'Invite someone', 'Remove someone']],
  ['setup', { keys: ['ka'] }, ['Release 1.0.0', 'Invite someone']],
  ['build', {}, ['Release 1.0.0', 'Change who signs', 'Invite someone', 'Remove someone']],
  ['request', {}, ['Invite someone']],
  ['request', { keys: ['ka', 'kb', 'kc'] }, []],
  ['sign', { signed: true, waiting: 'Ana' }, []],
  ['sign', { owner: false, project: null, signer: false, joinable: true, waiting: '' }, []],
  ['sign', {}, ['Sign 1.0.0']],
  ['publish', {}, ['Publish 1.0.0']],
  ['publish', { signer: false }, []],
  ['publish', { owner: false, project: null }, ['Publish 1.0.0']],
  ['publish', { owner: false, project: null, signer: false }, []],
  ['live', {}, ['Release 1.0.1', 'Change who signs', 'Invite someone', 'Remove someone']],
  ['live', { owner: false, project: null, joinable: true }, ['Become a signer']],
  ['sign', { owner: false, project: null }, ['Sign 1.0.0']]
]

for (const [step, session, menu] of MENUS) {
  test(`menu: ${step} offers ${menu.join(', ') || 'nothing'} ${JSON.stringify(session)}`, (t) => {
    const app = makeApp({ step, ...session })
    t.alike(
      app.menu.map(({ text }) => text),
      menu
    )
    for (const text of menu) t.ok(app.view().includes(text))
  })
}

function select(app, name) {
  for (const _ of app.menu) if (app.selected.name !== name) press(app, 'down')
  return press(app, 'enter')
}

test('menu: moves inside its ends, and enter runs the selected one', (t) => {
  const app = makeApp({ step: 'live' })
  press(app, 'up')
  t.is(app.selected.name, 'release')
  press(app, 'down')
  press(app, 'enter')
  t.ok(app.view().includes('Who signs?'))
  press(app, 'esc')
  for (let i = 0; i < 5; i++) press(app, 'down')
  t.is(app.selected.name, 'remove')
})

test('menu: the selected one stays when others appear', (t) => {
  const app = makeApp({ step: 'key' })
  press(app, 'down')
  app.session.step = 'live'
  t.is(app.selected.name, 'invite')
})

function write(app, text) {
  for (const sequence of text) app.update({ type: 'key', sequence, is: () => false })
  return press(app, 'enter')
}

test('key: asks for a password twice, and makes the key', async (t) => {
  const made = []
  const keys = { key: null, create: async (password) => made.push(password) }
  const app = makeApp({}, { keys })
  press(app, 'enter')
  t.ok(app.view().includes('Choose a password'))
  t.absent(write(app, 'quick'))
  t.absent(app.view().includes('quick'))
  t.absent(write(app, 'other'))
  t.ok(app.view().includes('They are not the same'))
  write(app, 'quick')
  app.update(await write(app, 'quick')())
  t.alike(made, ['quick'])
  t.ok(app.view().includes('Keep a copy'))
})

test('key: a key this computer has needs no password', async (t) => {
  const added = []
  const app = makeApp({}, { keys: { key: 'mine' } })
  app.session.room.addKey = async (key) => added.push(key)
  await press(app, 'enter')()
  t.alike(added, ['mine'])
})

test('sign: a wrong password is asked again, and esc cancels', async (t) => {
  const signed = []
  const sign = async (request, password) => {
    if (password === 'bad') {
      throw Object.assign(new Error('Wrong password'), { code: 'WRONG_PASSWORD' })
    }
    return 'sig'
  }
  const session = { step: 'sign', check: async () => {}, sign: async (sig) => signed.push(sig) }
  const app = makeApp(session, { keys: { key: 'ka', sign } })
  t.is(press(app, 'enter'), null)
  t.ok(app.view().includes('Are you sure you want to sign 1.0.0?'))
  app.update(await press(app, 'enter')())
  t.ok(app.view().includes('Password to sign 1.0.0'))
  app.update(await write(app, 'bad')())
  t.ok(app.view().includes('Wrong password'))
  t.ok(app.view().includes('Password to sign'))
  await write(app, 'good')()
  t.alike(signed, ['sig'])
  app.update({ type: 'finished' })
  press(app, 'enter')
  app.update(await press(app, 'enter')())
  press(app, 'esc')
  t.absent(app.back)
  t.ok(app.view().includes('Sign 1.0.0'))
})

function makeRelease(opts = {}) {
  const calls = []
  const work = (name, step) => async () => {
    calls.push(name)
    if (opts.fails === name) throw new Error('Failed')
    if (name === 'sign') app.session.signed = true
    app.session.step = step
  }
  const app = makeApp(
    {
      step: 'build',
      upload: work('upload', 'request'),
      request: work('request', 'sign'),
      check: async () => {},
      sign: work('sign', opts.alone ? 'publish' : 'sign'),
      publish: work('publish', 'live')
    },
    { keys: { key: 'ka', sign: async () => 'sig' } }
  )
  app.session.project.build = work('build', 'build')
  const drain = async (cmd) => {
    while (cmd) {
      const msg = await cmd()
      cmd = msg && app.update(msg)[1]
      if (app.confirming === 'sign') cmd = press(app, 'enter')
      if (app.asking) cmd = write(app, 'secret')
    }
  }
  return { app, calls, drain }
}

test('release: one enter goes up to publishing, which asks first', async (t) => {
  const { app, calls, drain } = makeRelease({ alone: true })
  await drain(press(app, 'enter'))
  t.alike(calls, ['build', 'upload', 'request', 'sign'])
  t.is(press(app, 'enter'), null)
  t.ok(app.view().includes('Are you sure you want to publish 1.0.0?'))
  await drain(press(app, 'enter'))
  t.is(calls.at(-1), 'publish')
})

test('release: does not publish by itself when the others have signed', async (t) => {
  const { app, calls, drain } = makeRelease()
  await drain(press(app, 'enter'))
  app.session.step = 'publish'
  await drain(app.synced())
  t.alike(calls, ['build', 'upload', 'request', 'sign'])
  t.ok(app.view().includes('Publish 1.0.0'))
})

test('publish: esc says no, and the question goes when someone else did it', (t) => {
  const app = makeApp({ step: 'publish', publish: () => t.fail() })
  press(app, 'enter')
  press(app, 'esc')
  t.absent(app.confirming || app.back)
  press(app, 'enter')
  app.session.step = 'live'
  t.is(press(app, 'enter'), null)
  app.session.step = 'publish'
  press(app, 'enter')
  app.session.step = 'live'
  app.synced()
  t.absent(app.confirming)
})

test('release: after a failure nothing goes on by itself', async (t) => {
  const { app, calls, drain } = makeRelease({ fails: 'sign' })
  await drain(press(app, 'enter'))
  app.session.step = 'publish'
  await drain(app.synced())
  t.is(calls.at(-1), 'sign')
  t.ok(app.view().includes('Publish 1.0.0'))
})

test('release: signs only with the signers seen at enter', async (t) => {
  const { app, drain } = makeRelease({ alone: true })
  const seen = []
  app.session.check = async (release, shown) => seen.push(shown)
  app.session.shown = 'before'
  const cmd = press(app, 'enter')
  app.session.shown = 'after'
  await drain(cmd)
  t.alike(seen, ['before'])
})

test('release: opening cero does not publish by itself', (t) => {
  const app = makeApp({ step: 'publish' })
  app.init()
  t.absent(app.busy)
  t.absent(app.synced())
})

test('view: the owner has nothing to press while it is copied', (t) => {
  const app = makeApp({ step: 'request' })
  t.alike(
    app.menu.map(({ name }) => name),
    ['invite']
  )
})

test('view: a guest who cannot act is only offered to quit', (t) => {
  for (const step of ['setup', 'request', 'publish', 'live']) {
    const view = makeApp({ step, owner: false, signer: false, project: null }).view()
    t.ok(view.includes('esc back'), step)
    t.absent(/enter|invite/.test(view), step)
  }
})

test('view: someone who signed sees who is missing', (t) => {
  const app = makeApp({ step: 'sign', signed: true, waiting: 'Ana' })
  t.ok(app.view().includes('Waiting for Ana'))
  t.absent(app.view().includes('Sign 1.0.0'))
})

test('press: esc does nothing while publishing', (t) => {
  const app = makeApp({ step: 'publish' })
  press(app, 'enter')
  press(app, 'enter')
  t.is(app.busy, 'Publishing')
  t.is(press(app, 'esc'), null)
  t.ok(app.view().includes('do not close'))
})

test('view: draws every step at width 30', (t) => {
  for (const step of ['key', 'setup', 'build', 'request', 'sign', 'publish', 'live']) {
    for (const owner of [true, false]) {
      const app = makeApp({ step, owner, rows: [{ id: 'src/m0', signature: 'sig' }] })
      app.update({ type: 'resize', width: 30 })
      t.execution(() => app.view(), `${step} ${owner ? 'owner' : 'guest'}`)
    }
  }
})

test(
  'share: copies the invite only when c is pressed',
  { skip: os.platform() === 'win32' },
  async (t) => {
    const out = path.join(await t.tmp(), 'out')
    const tool = `cat > ${out}`
    await makeTools(t, { pbcopy: tool, 'wl-copy': tool }, '/bin')
    const app = makeApp({ step: 'setup' })
    app.update(await select(app, 'invite')())
    t.ok(app.view().includes('npx @cero-base/cli join code'))
    t.absent(fs.existsSync(out))
    app.update(await press(app, 'c')())
    t.ok(app.view().includes('Copied'))
    t.is(fs.readFileSync(out, 'utf8'), 'npx @cero-base/cli join code')
    press(app, 'esc')
    t.ok(app.view().includes('Release 1.0.0'))
  }
)

test('share: prints the whole invite when it cannot be copied', async (t) => {
  const app = makeApp({ step: 'setup' })
  app.update(await select(app, 'invite')())
  const [, cmd] = app.update({ type: 'copied', ok: false })
  t.is(cmd, tui.quit)
  t.is((await app.leave()).type, 'finished')
  t.ok(app.view().includes('Quit to see it whole'))
})

test('view: a signature that is still being checked says so', (t) => {
  const rows = [{ id: '1.0.1/m1', signature: 'one' }]
  const app = makeApp({ step: 'sign', signed: true, checking: true, waiting: 'x', rows })
  const view = app.view()
  t.ok(view.includes('Checking signatures'))
  t.absent(view.includes('Waiting for'))
  t.ok(/member 1.*checking/.test(view))
  t.ok(/member 0.*waiting/.test(view))
})

test('press: a guest cannot invite', (t) => {
  t.is(press(makeApp({ step: 'live', owner: false, project: null }), 'enter'), null)
})

test('synced: looks again while a signature could not be checked', async (t) => {
  const app = makeApp({ step: 'sign', unchecked: true })
  const again = app.update({ type: 'synced' })[1]
  t.alike(await again(), { type: 'changed' })
})

test('synced: rests once every signature is checked', (t) => {
  t.is(makeApp({ step: 'sign', unchecked: false }).update({ type: 'synced' })[1], null)
})

test('finish: asks for signatures again until the release is copied', async (t) => {
  let tries = 0
  const request = async () => {
    if (++tries === 1) throw new Error('Not copied yet')
  }
  const app = makeApp({ step: 'request', request })
  const failed = await app.next()()
  t.ok(failed.error)
  const again = app.update(failed)[1]
  t.is((await again()).error, undefined)
  t.is(tries, 2)
})

test('signers: a person can be left out, and esc goes back', async (t) => {
  const chosen = []
  const setup = async (...args) => chosen.push(args)
  const app = makeApp({ step: 'live', keys: ['ka', 'kb', 'kc'], setup })
  select(app, 'signers')
  t.ok(app.view().includes('Check each code'))
  t.ok(app.view().includes('kb'), 'shows the key')
  t.is(press(app, 'esc'), null)
  t.absent(app.chosen)
  select(app, 'signers')
  press(app, 'down')
  press(app, 'space')
  press(app, 'enter')
  t.ok(app.view().includes('must sign?'))
  await press(app, 'enter')()
  t.alike(chosen, [[['ka', 'kc'], 2]])
})

test('signers: cannot change while a release is being signed', (t) => {
  const app = makeApp({ step: 'sign' })
  t.absent(app.menu.some(({ name }) => name === 'signers'))
})

test('view: signers see who signs after a move', (t) => {
  const app = makeApp({ step: 'sign', next: 'link' })
  app.session.room.config = {
    publicKeys: ['ka'],
    quorum: 1,
    next: { publicKeys: ['ka', 'stranger'], quorum: 2 }
  }
  const view = app.view()
  t.ok(view.includes('From the next release'))
  t.ok(view.includes('stranger'))
})

test('signers: someone who joins while choosing is not included', async (t) => {
  const chosen = []
  const app = makeApp({ step: 'live', setup: async (keys) => chosen.push(...keys) })
  select(app, 'signers')
  app.session.room.keys = [{ id: 'm9', key: 'stranger', name: 'Ana' }, ...app.session.room.keys]
  t.absent(app.view().includes('stranger'))
  press(app, 'enter')
  await press(app, 'enter')()
  t.alike(chosen, ['ka', 'kb'])
})

test('view: a key or a name cannot write to the terminal', (t) => {
  const app = makeApp({ step: 'setup' })
  app.session.room.keys = [{ id: 'm0', key: '\x1b[2Jevil', name: 'Ana\x1b[1A' }]
  t.absent(app.view().includes('\x1b[2J') || app.view().includes('\x1b[1A'))
})

test('signers: one person is not asked how many must sign', async (t) => {
  const calls = []
  const app = makeApp({ step: 'live', setup: async (...args) => calls.push(args) })
  select(app, 'signers')
  press(app, 'down')
  press(app, 'space')
  await press(app, 'enter')()
  t.alike(calls, [[['ka'], 1]])
})

test('signers: space checks and unchecks, and one is needed', (t) => {
  const app = makeApp({ step: 'live', setup: async () => t.fail() })
  select(app, 'signers')
  press(app, 'up')
  press(app, 'space')
  t.alike(app.picked, ['kb'])
  press(app, 'down')
  press(app, 'down')
  press(app, 'space')
  t.absent(press(app, 'enter'))
  t.ok(app.view().includes('Choose at least one'))
  press(app, 'space')
  t.absent(app.view().includes('Choose at least one'))
  t.alike(app.picked, ['kb'])
})

test('signers: a wrong number is asked again', (t) => {
  const app = makeApp({ step: 'live', setup: async () => t.fail() })
  select(app, 'signers')
  press(app, 'enter')
  app.input.setValue('5')
  t.absent(press(app, 'enter'))
  t.ok(app.view().includes('From 1 to 2'))
  t.ok(app.view().includes('must sign?'))
})

test('setup: one person is not asked how many', async (t) => {
  const calls = []
  const app = makeApp({ step: 'setup', keys: ['ka'], setup: async (...args) => calls.push(args) })
  press(app, 'enter')
  await press(app, 'enter')()
  t.alike(calls, [[['ka'], 1]])
})

test('view: codes show only when choosing who signs', (t) => {
  for (const width of [30, 80]) {
    const app = makeApp({ step: 'live', keys: ['abcdefghijkl', 'mnopqrstuvwx'] })
    app.session.room.keys[1].name = '\u202e' + 'Ana '.repeat(30)
    app.update({ type: 'resize', width })
    const { publicKeys } = app.session.room.config
    for (const key of publicKeys) t.absent(app.view().includes(key))
    select(app, 'signers')
    const rows = app
      .view()
      .replace(/\x1b\[[0-9;]*m/g, '')
      .split('\n')
    for (const key of publicKeys) {
      const row = rows.find((line) => line.includes(key))
      t.ok(row && row.length <= Math.max(30, width - 4), `at ${width}`)
    }
    t.absent(app.view().includes('\u202e'))
  }
})

test('view: a project shows its status, folder and members', (t) => {
  const app = makeApp({ step: 'live' })
  app.session.room.keys.push({ id: 'm2', key: 'kc', name: 'Ana' })
  const view = app.view().replace(/\x1b\[[0-9;]*m/g, '')
  for (const text of ['ready', '1.0.0', '/work/chat', 'Members']) {
    t.ok(view.includes(text), text)
  }
  t.ok(/member 0 +signer/.test(view))
  t.absent(/Ana +signer/.test(view), 'joined, but does not sign')
})

test('remove: asks first, and esc keeps the person', async (t) => {
  const app = makeApp({ step: 'live', keys: ['ka', 'kb'] })
  const gone = []
  app.session.room.remove = async (id) => gone.push(id)
  app.session.room.keys.push({ id: 'm2', key: '', name: 'Ana' })
  select(app, 'remove')
  press(app, 'down')
  t.is(press(app, 'enter'), null)
  t.ok(app.view().includes('Are you sure you want to remove Ana?'))
  press(app, 'up')
  press(app, 'esc')
  press(app, 'esc')
  t.absent(app.removing)
  t.alike(gone, [])
  select(app, 'remove')
  press(app, 'down')
  press(app, 'enter')
  await press(app, 'enter')()
  t.alike(gone, ['m2'])
  t.is(app.notice, 'Ana was removed')
})

test('remove: someone who signs cannot be removed', (t) => {
  const app = makeApp({ step: 'live' })
  app.session.room.remove = () => t.fail()
  select(app, 'remove')
  press(app, 'enter')
  press(app, 'enter')
  t.ok(app.view().includes('member 1 signs'))
  t.absent(app.removing.sure)
})

test('view: someone who was removed can only go back', (t) => {
  const app = makeApp({ step: 'live', owner: false, project: null })
  app.session.room.removed = true
  t.alike(app.menu, [])
  t.absent(app.view().includes('keep open'))
})

test('members: someone who copies a key is shown beside its owner, and can go', async (t) => {
  const gone = []
  const app = makeApp({ step: 'live', keys: ['ka', 'kb'] })
  app.session.room.keys.push({ id: 'm2', key: 'kb', name: 'Mallory' })
  app.session.room.remove = async (id) => gone.push(id)
  for (const name of ['member 1', 'Mallory']) t.ok(app.view().includes(name))
  select(app, 'signers')
  t.alike(app.picked, ['ka', 'kb'])
  press(app, 'esc')
  select(app, 'remove')
  press(app, 'down')
  press(app, 'enter')
  t.ok(app.view().includes('Are you sure you want to remove Mallory?'))
  await press(app, 'enter')()
  t.alike(gone, ['m2'])
})

test('menu: a project opens at the top again', (t) => {
  const app = makeApp({ step: 'live' })
  press(app, 'down')
  press(app, 'esc')
  app.init()
  t.is(app.selected.name, 'release')
})

test('release: the first one asks who signs, then goes on by itself', async (t) => {
  const { app, calls, drain } = makeRelease({ alone: true })
  app.session.step = 'setup'
  app.session.setup = async () => {
    calls.push('setup')
    app.session.step = 'build'
    app.session.shown = 'chosen'
  }
  const seen = []
  app.session.check = async (release, shown) => seen.push(shown)
  press(app, 'enter')
  t.ok(app.view().includes('Who signs?'))
  press(app, 'enter')
  await drain(press(app, 'enter'))
  t.alike(calls, ['setup', 'build', 'upload', 'request', 'sign'])
  t.alike(seen, ['chosen'])
})

test('release: esc while choosing who signs goes back', async (t) => {
  const { app, calls, drain } = makeRelease()
  app.session.step = 'setup'
  press(app, 'enter')
  press(app, 'esc')
  t.absent(app.onward || app.back)
  app.session.step = 'build'
  await drain(app.synced())
  t.alike(calls, [])
})

test('view: says when nothing was released yet', (t) => {
  t.ok(makeApp({ step: 'build', live: null }).view().includes('none yet'))
})

test('view: shows who signed and who has not', (t) => {
  const rows = [{ id: 'src/m0', signature: 'sig' }]
  const app = makeApp({ step: 'sign', rows, signatures: ['sig'] })
  const view = () => app.view().replace(/\x1b\[[0-9;]*m/g, '')
  t.ok(/✔ member 0 +signed/.test(view()))
  t.ok(/○ member 1 +waiting/.test(view()))
  app.session.step = 'publish'
  t.absent(/waiting|member 1/.test(view()), 'enough have signed')
})

test('finish: a failure always says something', (t) => {
  const app = makeApp({ step: 'build' })
  const fail = (error) => {
    app.update({ type: 'finished', error })
    return app.view()
  }
  t.ok(fail(new Error('')).includes('Something went wrong'))
  t.ok(fail(Object.assign(new Error(''), { code: 'EIO' })).includes('EIO'))
  t.ok(fail(new Error('ENOSPC: no space left on device')).includes('Your disk is full'))
})

test('view: a step reads as done only when it is', (t) => {
  const plain = (step) => {
    const app = makeApp({ step, signatures: ['a', 'b'] })
    return app.view().replace(/\x1b\[[0-9;]*m/g, '')
  }
  t.ok(/○ Sign 1.0.0\n/.test(plain('request')))
  t.ok(/○ Publish 1.0.0\n/.test(plain('sign')), 'shown but not yet possible')
  t.ok(/✔ Signed 2\/2/.test(plain('publish')))
  t.is(plain('publish').split('Publish').length, 2, 'the next step is said once')
  t.ok(/› Publish 1.0.0/.test(plain('publish')))
  t.ok(/› Sign 1.0.0/.test(plain('sign')))
  for (const step of ['request', 'sign', 'publish']) t.absent(plain(step).includes('Published'))
})

test('chaos: random keys never act without a yes', async (t) => {
  const steps = ['key', 'setup', 'build', 'request', 'sign', 'publish', 'live']
  const keys = ['up', 'down', 'space', 'esc', 'c', 'x', 'enter', 'enter', 'enter']
  const random = (list) => list[Math.floor(Math.random() * list.length)]
  const wrong = []
  let shown = ''
  const allow = (name, text) => async () => {
    if (!shown.includes(text)) wrong.push(`${name} after: ${shown}`)
  }
  const app = makeApp(
    {
      keys: ['ka', 'kb', 'kc'],
      waiting: 'Ana',
      setup: allow('setup', 'sign'),
      request: async () => {},
      check: allow('check', 'Are you sure you want to sign'),
      sign: async () => {
        await allow('sign', 'Password to sign')()
        app.session.signed = true
      },
      publish: allow('publish', 'want to publish'),
      upload: async () => {}
    },
    { keys: { key: 'ka', sign: async () => 'sig' } }
  )
  app.session.project.build = async () => {}
  app.session.room.remove = allow('remove', 'Are you sure you want to remove')
  app.session.room.keys.push({ id: 'm9', key: '', name: 'Guest' })
  const follow = async (cmd) => {
    if (cmd === tui.quit || typeof cmd !== 'function') return
    const msg = await cmd()
    if (msg) await follow(app.update(msg)[1])
  }
  for (let i = 0; i < 5000; i++) {
    if (Math.random() < 0.1) app.session.step = random(steps)
    if (Math.random() < 0.1) app.session.signed = !app.session.signed
    if (Math.random() < 0.1) app.session.owner = !app.session.owner
    if (Math.random() < 0.05) app.update({ type: 'resize', width: random([30, 44, 80]) })
    const key = random(keys)
    shown = app.view().replace(/\x1b\[[0-9;]*m/g, '')
    const msg = { type: 'key', sequence: key, is: (...names) => names.includes(key) }
    const [, cmd] = app.update(msg)
    if (app.pending) app.pending = null
    app.back = false
    app.busy ||= ''
    if (app.session.step !== 'request') await follow(cmd)
  }
  t.alike(wrong, [])
  for (let i = 0; i < 5 && !app.back; i++) press(app, 'esc')
  t.ok(app.back || app.busy, 'esc always leads out')
})

test('stress: with 60 members the selected one and the menu are on screen', (t) => {
  const keys = Array.from({ length: 60 }, (_, i) => `k${i}`)
  const app = makeApp({ step: 'live', keys })
  const lines = () => app.view().split('\n').length
  t.ok(lines() <= 24)
  select(app, 'signers')
  for (let i = 0; i < 40; i++) press(app, 'down')
  t.ok(app.view().includes('member 40'))
  t.ok(lines() <= 24)
  press(app, 'esc')
  select(app, 'remove')
  for (let i = 0; i < 40; i++) press(app, 'down')
  t.ok(app.view().includes('member 41'))
  t.ok(lines() <= 24)
})

test('view: two people with the same name show their codes', (t) => {
  const app = makeApp({ step: 'sign', keys: ['ka', 'kb', 'kc'] })
  const { keys, config } = app.session.room
  config.publicKeys = ['ka']
  t.absent(app.view().includes('ka'))
  keys[1].name = keys[0].name
  t.ok(app.view().includes('ka'), 'also when only one of them signs')
})

test('signers: a long list says what is out of view and how many are chosen', (t) => {
  const app = makeApp({ step: 'live', keys: Array.from({ length: 14 }, (_, i) => `k${i}`) })
  select(app, 'signers')
  t.ok(app.view().includes('↓ 4 more'))
  for (let i = 0; i < 13; i++) press(app, 'down')
  t.ok(app.view().includes('↑ 4 more'))
  press(app, 'enter')
  t.ok(app.view().includes('How many of 14 must sign?'))
})
