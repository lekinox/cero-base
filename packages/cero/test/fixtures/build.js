import path from 'path'
import { fileURLToPath } from 'url'
import { build } from '../../src/build/index.js'
import { bundled, pulse } from '../../src/extensions/index.js'
import { fixture as schema } from './schema.js'
import { extensions } from './fields.js'
import { room, named, extensions as calls, wardOnly } from './calls.js'
import { app, next } from './app.js'

const here = path.dirname(fileURLToPath(import.meta.url))

await build(path.join(here, 'spec'), schema)
await build(path.join(here, 'pulse-spec'), schema, { extensions: [...bundled, pulse()] })
await build(path.join(here, 'fields-spec'), schema, { extensions })

const dir = path.join(here, 'app-spec')
await build(dir, app)
await build(path.join(dir, 'next'), app)
await build(path.join(dir, 'next'), next)

const call = path.join(here, 'calls-spec')
await build(call, room, { extensions: calls })
await build(path.join(call, 'plain'), room, { extensions: [] })
await build(path.join(call, 'typed'), named, { extensions: calls })
await build(path.join(call, 'limited'), named, { extensions: wardOnly })
