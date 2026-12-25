import fs from 'bare-fs'

export function read(file) {
  if (!fs.existsSync(file)) return null
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  } catch {
    throw new Error(`${file} is damaged. Bring back an older copy.`)
  }
}

export function write(file, data) {
  const next = `${file}.next`
  fs.writeFileSync(next, JSON.stringify(data, null, 2) + '\n')
  fs.renameSync(next, file)
}
