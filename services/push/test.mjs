import assert from 'assert/strict'
import { execFileSync } from 'child_process'
import { join } from 'path'

const push = import.meta.dirname
const mirror = join(push, '../mirror')
const home = '/home/app/.blind-push-gateway'

function compose(cwd, ...flags) {
  const args = ['compose', '-f', 'docker-compose.yml', ...flags, 'config', '--format', 'json']
  const env = { ...process.env, COMPOSE_PROFILES: '', PUSH_GATEWAY_KEY: 'public-key' }
  return JSON.parse(execFileSync('docker', args, { cwd, env })).services
}

function gateway(services, dir) {
  const { build, volumes } = services['push-gateway']
  assert.equal(build.context, push)
  const mount = (file) => volumes.find(({ target }) => target === join(home, file))
  for (const file of ['config.json', 'service-account.json']) {
    assert.equal(mount(file).source, join(dir, file))
    assert.equal(mount(file).read_only, true)
  }
  assert.equal(mount('storage').source, 'push-gateway-data')
}

const alone = compose(push)
assert.deepEqual(Object.keys(alone), ['push-gateway'])
gateway(alone, push)

const peer = compose(mirror)
assert.deepEqual(Object.keys(peer), ['blind-peer'])
assert.equal(peer['blind-peer'].environment.PUSH_GATEWAY_KEY, 'public-key')

const together = compose(mirror, '--profile', 'push')
assert.deepEqual(together['blind-peer'], peer['blind-peer'])
gateway(together, join(mirror, 'gateway'))
