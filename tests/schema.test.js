'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
// CMake installs dev tools under the build tree; none of them ship in the ZIP.
const dev = createRequire(path.resolve(plugin, '../src/plugin/npm/package.json'))
const Ajv = dev('ajv/dist/2020')
const ajv = new Ajv({ strict: true, strictRequired: false })
dev('ajv-formats')(ajv)
const validate = ajv.compile(require('../doc/result.schema.json'))
const { parse } = require(path.join(plugin, 'lib/protocol'))

test('JSON Schema and the plugin accept matching frames and reconstruct identical scan records', () => {
  for (const name of ['apt', 'dnf', 'doctor', 'error']) {
    const v1 = require('../doc/examples/' + name + '.json')
    const v2 = require('../doc/examples/' + name + '-v2.json')
    for (const value of [v1, v2, { ...v2, collector_version: '0.1.3' }, { ...v2, collector_version: '0.1.4' }, { ...v2, collector_version: '0.1.5' }, { ...v2, collector_version: '0.1.6' }, { ...v2, collector_version: '0.1.7' }, { ...v2, collector_version: '0.1.8' }]) {
      assert.ok(validate(value), ajv.errorsText(validate.errors))
      const wire = 'PATCHKIT/' + value.schema + ' ' + JSON.stringify(value) + '\n'
      if (value.error) assert.throws(() => parse(wire, 1, value.action), { message: value.error.code })
      else assert.deepEqual(parse(wire, 0, value.action), {
        ...v1, schema: value.schema, collector_version: value.collector_version,
      })
    }
  }
})

test('JSON Schema rejects mixed package formats, unknown versions and unexpected properties', () => {
  const legacy = require('../doc/examples/apt.json')
  const compact = require('../doc/examples/apt-v2.json')
  const row = compact.packages[0]
  for (const invalid of [
    { ...legacy, collector_version: '0.1.3' },
    { ...legacy, collector_version: '0.1.4' },
    { ...legacy, collector_version: '0.1.5' },
    { ...legacy, collector_version: '0.1.8' },
    { ...compact, collector_version: '0.1.1' },
    { ...compact, collector_version: '0.1.9' },
    { ...compact, schema: 3 },
    { ...compact, packages: legacy.packages },
    { ...legacy, packages: compact.packages },
    { ...compact, packages: [{ ...row, security: 1 }] },
    { ...compact, packages: [{ ...row, name: 'spoof' }] },
    { ...compact, packages: [{ ...row, id: 'not-a-package-id' }] },
    { ...compact, packages: [{ ...row, installed: ['1', '1'] }] },
    { ...require('../doc/examples/error-v2.json'), packages: [] },
    { ...require('../doc/examples/doctor-v2.json'), packages: [] },
    { ...compact, secret: 'unexpected' },
  ]) assert.equal(validate(invalid), false)
})
