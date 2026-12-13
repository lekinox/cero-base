import { _android } from '@playwright/test'

const devices = await _android.devices()
const device = devices.find(
  (d) => d.serial() === process.env.ANDROID_SERIAL && d.serial().startsWith('emulator-')
)
try {
  if (!device) throw new Error('Set ANDROID_SERIAL to a test emulator')
  const launch = () => device.shell('am start -S -W -n com.lekinox.cerochat2/.MainActivity')
  const room = 'Room' + Date.now()
  const message = { clazz: 'android.widget.TextView', text: 'Hello' }

  await launch()
  await device.fill({ text: 'Room name' }, room)
  await device.tap({ text: 'New' })
  await device.wait({ text: 'Invite' })
  await device.tap({ text: 'Message...' })
  await device.shell('input text ' + message.text)
  await device.tap({ text: 'Send' })
  await device.wait(message)

  await launch()
  await device.tap({ text: room })
  await device.wait(message)
} finally {
  // The instrumentation process keeps its ADB connection open after device.close().
  await device?.shell('am force-stop com.microsoft.playwright.androiddriver')
  await Promise.all(devices.map((device) => device.close()))
}
