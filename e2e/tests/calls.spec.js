import { execSync } from 'child_process'
import { test, expect } from '../fixtures.js'

async function signUp(launch, name) {
  const app = await launch(name.toLowerCase())
  await app.page.getByPlaceholder('Your name').fill(name)
  await app.page.getByRole('button', { name: 'Continue' }).click()
  await expect(app.page.getByPlaceholder('Room name')).toBeVisible()
  return app
}

async function invite(page) {
  await page.getByRole('button', { name: 'Invite' }).click()
  const copy = page.getByRole('button', { name: 'Copy' })
  await expect(copy).toBeVisible()
  return copy.locator('xpath=preceding-sibling::span').textContent()
}

async function join(page, code) {
  await page.getByPlaceholder('Invite code').fill(code)
  await page.getByRole('button', { name: 'Join' }).click()
  await expect(page.getByPlaceholder('Message...')).toBeVisible()
}

// the first makes "clinic" and invites the others; all end up inside the room
async function clinic(launch, names) {
  const people = []
  for (const name of names) people.push(await signUp(launch, name))
  const [first, ...others] = people
  await first.page.getByPlaceholder('Room name').fill('clinic')
  await first.page.getByRole('button', { name: 'New' }).click()
  await expect(first.page.getByPlaceholder('Message...')).toBeVisible()
  for (const other of others) {
    await join(other.page, await invite(first.page))
    // the room screen offers a new invite once it is opened again
    await first.page.getByRole('button', { name: '←' }).click()
    await first.page.getByText('clinic', { exact: true }).click()
    await expect(first.page.getByPlaceholder('Message...')).toBeVisible()
  }
  return people
}

function call(page) {
  return page.getByRole('button', { name: 'Call', exact: true }).click()
}

// the whole app at once, its worker and windows with it: nothing it would do on a quit happens
function crash({ app }) {
  const { pid } = app.process()
  execSync(`pkill -KILL -P ${pid}; kill -KILL ${pid} || true`)
}

// how many of the page's videos play frames: its own camera, and each one it receives
function playing(page) {
  return page
    .locator('video')
    .evaluateAll(
      (videos) =>
        videos.filter((video) => video.videoWidth > 0 && video.currentTime > 0 && !video.paused)
          .length
    )
}

test('two people call each other in a room: each sees the other, a mute and a camera off show, one hangs up and calls again', async ({
  launch
}) => {
  const [alice, bob] = await clinic(launch, ['Alice', 'Bob'])
  await call(alice.page)
  await expect(alice.page.getByRole('button', { name: 'Hang up' })).toBeVisible()
  await call(bob.page)

  // its own camera and the other's, through the two workers
  await expect.poll(() => playing(alice.page)).toBe(2)
  await expect.poll(() => playing(bob.page)).toBe(2)
  await expect(alice.page.getByText('Bob', { exact: true })).toBeVisible()
  await expect(bob.page.getByText('Alice', { exact: true })).toBeVisible()

  await alice.page.getByRole('button', { name: 'Mute', exact: true }).click()
  await expect(bob.page.getByText('Alice · muted')).toBeVisible()
  await alice.page.getByRole('button', { name: 'Unmute' }).click()
  await expect(bob.page.getByText('Alice · muted')).toHaveCount(0)
  await alice.page.getByRole('button', { name: 'Camera off' }).click()
  await expect(bob.page.getByText('Alice · camera off')).toBeVisible()
  await alice.page.getByRole('button', { name: 'Camera on' }).click()
  await expect(bob.page.getByText('Alice · camera off')).toHaveCount(0)

  await bob.page.getByRole('button', { name: 'Hang up' }).click()
  await expect(bob.page.getByRole('button', { name: 'Call', exact: true })).toBeVisible()
  await expect.poll(() => playing(alice.page)).toBe(1)
  await expect(alice.page.getByRole('button', { name: 'Hang up' })).toBeVisible()

  await call(bob.page)
  await expect.poll(() => playing(alice.page)).toBe(2)
  await expect.poll(() => playing(bob.page)).toBe(2)
})

test('three people on one call each see the two others, the call goes on as one leaves, and ends for all as one ends it', async ({
  launch
}) => {
  const people = await clinic(launch, ['Alice', 'Bob', 'Carol'])
  for (const { page } of people) await call(page)
  for (const { page } of people) await expect.poll(() => playing(page)).toBe(3)

  const [alice, bob, carol] = people
  await carol.page.getByRole('button', { name: 'Hang up' }).click()
  for (const { page } of [alice, bob]) await expect.poll(() => playing(page)).toBe(2)

  await alice.page.getByRole('button', { name: 'End call' }).click()
  for (const { page } of [alice, bob]) {
    await expect(page.getByRole('button', { name: 'Call', exact: true })).toBeVisible()
  }
})

test('going back from a room with a call asks first: left, the other stays on it, a call in a second room is its own, and the first is joined again', async ({
  launch
}) => {
  const [alice, bob] = await clinic(launch, ['Alice', 'Bob'])
  await call(alice.page)
  await call(bob.page)
  for (const { page } of [alice, bob]) await expect.poll(() => playing(page)).toBe(2)

  const asked = []
  alice.page.once('dialog', (dialog) => asked.push(dialog.message()) && dialog.dismiss())
  await alice.page.getByRole('button', { name: '←' }).click()
  expect(asked).toEqual(['Leave the call?'])
  await expect(alice.page.getByRole('button', { name: 'Hang up' })).toBeVisible()
  await expect.poll(() => playing(bob.page)).toBe(2)

  alice.page.once('dialog', (dialog) => dialog.accept())
  await alice.page.getByRole('button', { name: '←' }).click()
  await expect.poll(() => playing(bob.page)).toBe(1)
  await expect(bob.page.getByRole('button', { name: 'Hang up' })).toBeVisible()

  await alice.page.getByPlaceholder('Room name').fill('lobby')
  await alice.page.getByRole('button', { name: 'New' }).click()
  await call(alice.page)
  await expect.poll(() => playing(alice.page)).toBe(1)
  await expect.poll(() => playing(bob.page)).toBe(1)

  await alice.page.getByRole('button', { name: 'Hang up' }).click()
  // off the call, going back asks nothing
  await expect(alice.page.getByRole('button', { name: 'Call', exact: true })).toBeVisible()
  await alice.page.getByRole('button', { name: '←' }).click()
  await alice.page.getByText('clinic', { exact: true }).click()
  await call(alice.page)
  for (const { page } of [alice, bob]) await expect.poll(() => playing(page)).toBe(2)
})

test('an app that crashed on a call says so at its next launch: the call is joined again from there, or left', async ({
  launch
}) => {
  const [alice, bob] = await clinic(launch, ['Alice', 'Bob'])
  await call(alice.page)
  await call(bob.page)
  for (const { page } of [alice, bob]) await expect.poll(() => playing(page)).toBe(2)

  crash(alice)
  await expect.poll(() => playing(bob.page)).toBe(1)
  let again = await launch('alice', { storage: alice.storage })
  await expect(again.page.getByText('You have an ongoing call in clinic')).toBeVisible()
  await again.page.getByRole('button', { name: 'Join call' }).click()
  for (const { page } of [again, bob]) await expect.poll(() => playing(page)).toBe(2)

  crash(again)
  await expect.poll(() => playing(bob.page)).toBe(1)
  again = await launch('alice', { storage: alice.storage })
  await again.page.getByRole('button', { name: 'Leave call' }).click()
  await expect(again.page.getByText('You have an ongoing call')).toHaveCount(0)
  await expect(bob.page.getByText('Alice', { exact: true })).toHaveCount(0)
})

test('a screen shared on a call shows on the other side, and goes when it stops', async ({
  launch
}) => {
  const [alice, bob] = await clinic(launch, ['Alice', 'Bob'])
  await call(alice.page)
  await call(bob.page)
  await expect.poll(() => playing(bob.page)).toBe(2)

  await alice.page.getByRole('button', { name: 'Share screen' }).click()
  await expect(alice.page.getByRole('button', { name: 'Stop sharing' })).toBeVisible()
  await expect.poll(() => playing(bob.page)).toBe(3)
  await alice.page.getByRole('button', { name: 'Stop sharing' }).click()
  await expect.poll(() => playing(bob.page)).toBe(2)
})
