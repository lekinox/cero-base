import test from 'brittle'
import { mount } from '../../../../scripts/ram.js'

const device = '/dev/disk123'
const info = {
  DeviceNode: device,
  VirtualOrPhysical: 'Virtual',
  BusProtocol: 'Disk Image',
  WholeDisk: true,
  Internal: false,
  Size: 512 * 1024 * 1024,
  MountPoint: '',
  Content: ''
}

function image({ attached = device, path, disk, fail, duplicate } = {}) {
  const calls = []
  const drive = { 'dev-entry': attached }
  const entry = { 'image-path': path ?? 'ram://1048576', 'system-entities': [drive] }
  const images = duplicate ? [entry, entry] : [entry]

  function run(binary, args, input) {
    const name = binary.split('/').pop()
    if (name === 'plutil') return JSON.stringify(input)
    const cmd = name === 'newfs_hfs' ? name : args[0]
    calls.push(cmd)
    if (cmd === fail) throw new Error(cmd)
    if (cmd === 'attach') return attached
    if (cmd === 'info') {
      return name === 'hdiutil' ? { images } : { ...info, DeviceNode: attached, ...disk }
    }
  }

  return { run, calls }
}

test('runner: only a fresh RAM image can be formatted', (t) => {
  for (const options of [
    { attached: '/dev/disk123s1' },
    { attached: device + '\n/dev/disk124' },
    { duplicate: true },
    { path: '/tmp/existing.dmg' },
    { disk: { DeviceNode: '/dev/disk124' } },
    { disk: { Internal: true } },
    { disk: { VirtualOrPhysical: 'Physical' } },
    { disk: { BusProtocol: 'USB' } },
    { disk: { WholeDisk: false } },
    { disk: { Size: 0 } },
    { disk: { Content: 'Apple_HFS' } },
    { disk: { FilesystemType: 'apfs' } },
    { disk: { MountPoint: '/Volumes/other' } }
  ]) {
    const { run, calls } = image(options)
    t.exception(() => mount('/tmp/test', run))
    t.absent(calls.includes('newfs_hfs'))
  }
})

test('runner: the new image is detached after use or a failed setup', (t) => {
  const { run, calls } = image()
  const close = mount('/tmp/test', run)
  t.alike(calls, ['attach', 'info', 'info', 'newfs_hfs', 'mount'])
  close()
  t.is(calls.at(-1), 'detach')
  for (const fail of ['info', 'newfs_hfs', 'mount']) {
    const broken = image({ fail })
    t.exception(() => mount('/tmp/test', broken.run))
    t.is(broken.calls.at(-1), 'detach')
  }
})
