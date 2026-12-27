import test from 'brittle'

import { Home } from '../src/home.js'

function makeHome(answers, { name = null, key = null, apps = [], check, others = [] } = {}) {
  const asked = []
  const calls = []
  const stage = {
    ask: async (question) => {
      const items = typeof question.items === 'function' ? question.items() : question.items
      asked.push({ ...question, items })
      const answer = answers.shift()
      return items && typeof answer === 'string'
        ? items.findIndex(({ text }) => text === answer)
        : (answer ?? null)
    }
  }
  const person = { name, setName: async (value) => (person.name = value) }
  const keys = {
    key,
    create: async (password) => {
      calls.push(['create', password])
      keys.key = 'key'
    },
    check: check || (async () => {}),
    change: async (...args) => calls.push(['change', ...args])
  }
  const list = apps.map(({ id, name }) => ({ id, name }))
  const sessions = new Map(apps.map(({ id, title, status }) => [id, status && { title, status }]))
  const devices = {
    owned: [{ id: 'd0', name: 'laptop', here: true }, ...others],
    list: async () => devices.owned.slice(),
    owns: (code) => code.startsWith('device-'),
    remove: async (id) => {
      calls.push(['remove', id])
      devices.owned = devices.owned.filter((device) => device.id !== id)
    },
    link: async (code) => calls.push(['link', code])
  }
  const home = new Home({
    stage,
    devices,
    apps: { list, sessions, refresh: async () => {}, follow: () => {} },
    home: person,
    keys,
    computer: 'laptop',
    version: '1.0.0'
  })
  return { home, asked, calls, person }
}

test('welcome: a name, then a password, and nothing the next time', async (t) => {
  const { home, asked, calls, person } = makeHome(['JB', 'secret', 'secret'])
  await home.welcome()
  t.is(person.name, 'JB')
  t.alike(calls, [['create', 'secret']])
  t.ok(asked[1].text.includes('Hi JB'))
  t.ok(asked[1].secret && asked[2].secret)
  await home.welcome()
  t.is(asked.length, 3)
})

test('welcome: both can be skipped', async (t) => {
  const { home, calls, person } = makeHome([null, null])
  await home.welcome()
  t.is(person.name, 'laptop')
  t.alike(calls, [])
})

test('welcome: two different passwords are asked again', async (t) => {
  const { home, asked, calls } = makeHome(['one', 'two', 'one', 'one'], { name: 'JB' })
  await home.welcome()
  t.is(asked[2].error, 'They are not the same')
  t.alike(calls, [['create', 'one']])
})

test('choose: shows every app and what needs you', async (t) => {
  const apps = [
    { id: 'a', name: 'GateLink', status: { text: 'sign now', mine: true } },
    { id: 'b', name: 'Chat', status: { text: '1/2 signed', pending: true } },
    { id: 'c', name: '', title: 'Joined', status: { text: '1.0.0 is live' } }
  ]
  const { home, asked } = makeHome(['Chat'], { name: 'JB', apps })
  t.alike(await home.choose(null), { id: 'b' })
  t.alike(asked[0].items, [
    {
      id: 'a',
      text: 'GateLink',
      detail: 'sign now',
      mine: true,
      heading: 'Projects'
    },
    { id: 'b', text: 'Chat', detail: '1/2 signed', mine: undefined },
    { id: 'c', text: 'Joined', detail: '', mine: undefined },
    { id: 'join', text: 'Join a project' },
    { id: 'name', text: 'Name', detail: 'JB', heading: 'Settings' },
    { id: 'password', text: 'Password', detail: 'create' },
    { id: 'devices', text: 'Devices', detail: '1' }
  ])
})

test('choose: sets up this folder, and asks before taking over', async (t) => {
  const project = { name: 'Chat', multisig: null }
  t.alike(await makeHome(['Set up Chat']).home.choose(project), { project })
  const signed = { name: 'Chat', multisig: {} }
  const { home, asked } = makeHome(['Take over Chat', null, 'Take over Chat', true])
  t.alike(await home.choose(signed), { project: signed })
  t.ok(asked[1].text.includes('Take over'))
})

test('settings: the old password comes first', async (t) => {
  let tries = 0
  const check = async () => {
    if (++tries === 1) throw new Error('Wrong password')
  }
  const answers = ['Password', 'bad', 'old', 'new', 'new', null]
  const { home, asked, calls } = makeHome(answers, { name: 'JB', key: 'key', check })
  t.is(await home.choose(null), null)
  t.is(asked[2].error, 'Wrong password')
  t.alike(calls, [['change', 'old', 'new']])
  t.ok(asked.at(-1).note.includes('Password changed'))
})

test('choose: opens on the project of this folder', async (t) => {
  const apps = [
    { id: 'a', name: 'GateLink' },
    { id: 'b', name: 'Chat' }
  ]
  const { home, asked } = makeHome([null, null], { apps })
  home.selected = 'b'
  await home.choose(null)
  t.is(asked[0].at, 1)
  home.selected = 'gone'
  await home.choose(null)
  t.is(asked[1].at, 0)
})

test('devices: another one is removed after a yes, this one never', async (t) => {
  const others = [{ id: 'd1', name: 'desktop' }]
  const answers = ['Devices', 'laptop', 'desktop', null, 'desktop', true, null, null]
  const { home, asked, calls } = makeHome(answers, { name: 'JB', others })
  await home.choose(null)
  t.alike(calls, [['remove', 'd1']])
  t.is(asked.at(-1).items.at(-1).detail, '1')
})

test('join: the code of your own device links it', async (t) => {
  const code = 'npx @cero-base/cli join device-abc'
  const { home, calls } = makeHome(['Join a project', code, true, null], { name: 'JB' })
  await home.choose(null)
  t.alike(calls, [['link', 'device-abc']])
  const other = makeHome(['Join a project', code, null, null], { name: 'JB' })
  await other.home.choose(null)
  t.alike(other.calls, [], 'only after a yes')
})

test('link: refused where there are projects already', async (t) => {
  const { home, calls } = makeHome([], { name: 'JB', apps: [{ id: 'a', name: 'Chat' }] })
  await t.exception(home.link('device-abc'), /already has projects/)
  t.alike(calls, [])
})
