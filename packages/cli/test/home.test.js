import test from 'brittle'

import { Home } from '../src/home.js'

function makeHome(answers, { name = null, key = null, apps = [], folders = {}, check } = {}) {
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
  const home = new Home({
    stage,
    apps: { list, sessions, folders },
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
    { id: 'a', name: 'GateLink', status: { text: 'your signature is needed', mine: true } },
    { id: 'b', name: 'Chat' },
    { id: 'c', name: '', title: 'Joined', status: { text: '1.0.0 is live' } }
  ]
  const { home, asked } = makeHome(['Chat'], { apps, folders: { a: '/work/gatelink' } })
  t.alike(await home.choose(null), { id: 'b' })
  t.alike(asked[0].items, [
    { text: 'GateLink', detail: 'your signature is needed', mine: true, dir: '/work/gatelink' },
    { text: 'Chat', detail: '…', mine: undefined, dir: undefined },
    { text: 'Joined', detail: '1.0.0 is live', mine: undefined, dir: undefined },
    { text: 'Join an app' },
    { text: 'Settings' }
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
  await home.settings()
  t.is(asked[2].error, 'Wrong password')
  t.alike(calls, [['change', 'old', 'new']])
  t.ok(asked.at(-1).note.includes('Password changed'))
})
