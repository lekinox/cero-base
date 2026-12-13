import path from 'path'
import { fileURLToPath } from 'url'
import { build } from '../../src/build/index.js'
import { bundled, pulse } from '../../src/extensions/index.js'
import { fixture as schema } from './schema.js'
import { extensions } from './fields.js'
import theirs, { next } from '../ported/fixtures/schema.js'

const here = path.dirname(fileURLToPath(import.meta.url))

await build(path.join(here, 'spec'), schema)
await build(path.join(here, 'pulse-spec'), schema, { extensions: [...bundled, pulse()] })
await build(path.join(here, 'fields-spec'), schema, { extensions })

// the fixture of the tests under ported: the app, its next release beside it, the app with pulse
const ported = path.join(here, '../ported/fixtures/spec')
await build(ported, theirs)
await build(path.join(ported, 'next'), theirs)
await build(path.join(ported, 'next'), next)
await build(path.join(ported, 'pulse'), theirs, { extensions: [...bundled, pulse()] })
