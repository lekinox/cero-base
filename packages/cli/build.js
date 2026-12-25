import { fileURLToPath } from 'url'
import { build } from '@cero-base/cero/build'

import { schema } from './src/schema.js'

const out = fileURLToPath(new URL('./spec', import.meta.url))
await build(out, schema, { extensions: '../src/extensions.js' })
