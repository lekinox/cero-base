const hdiutil = '/usr/bin/hdiutil'
const diskutil = '/usr/sbin/diskutil'
export const bytes = 512 * 1024 * 1024

export function mount(dir, run) {
  const path = 'ram://' + bytes / 512
  const device = run(hdiutil, ['attach', '-nomount', '-nobrowse', path]).trim()
  if (!/^\/dev\/disk\d+$/.test(device)) throw new Error('Unexpected RAM device')

  const detach = () => run(hdiutil, ['detach', device])
  try {
    const disk = info(diskutil, device)
    const { images } = info(hdiutil)
    const matches = images.filter((image) =>
      image['system-entities'].some((entry) => entry['dev-entry'] === device)
    )
    // Never format a device based on its name alone.
    if (
      matches.length !== 1 ||
      matches[0]['image-path'] !== path ||
      disk.DeviceNode !== device ||
      disk.VirtualOrPhysical !== 'Virtual' ||
      disk.BusProtocol !== 'Disk Image' ||
      disk.WholeDisk !== true ||
      disk.Internal !== false ||
      disk.Size !== bytes ||
      disk.Content !== '' ||
      disk.FilesystemType ||
      disk.MountPoint !== ''
    ) {
      throw new Error('Expected a new empty RAM image')
    }
    run('/sbin/newfs_hfs', ['-v', 'CeroTemp', device])
    run(diskutil, ['mount', '-mountOptions', 'nobrowse,nodev,nosuid', '-mountPoint', dir, device])
    return detach
  } catch (error) {
    detach()
    throw error
  }

  function info(binary, ...args) {
    const plist = run(binary, ['info', '-plist', ...args])
    return JSON.parse(run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], plist))
  }
}
