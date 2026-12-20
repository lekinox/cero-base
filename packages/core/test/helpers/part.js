import process from 'process'
import { partition } from './index.js'

const lists = []
for (const { file, part, count } of JSON.parse(process.env.CERO_TEST)) {
  lists.push(partition(part, count))
  await import(file)
}
console.log('# registered ' + JSON.stringify(lists))
