'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const { createRequire } = require('node:module')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const catalog = require(path.join(plugin, 'lib/catalog'))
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
    const values = [
      ...catalog.COLLECTOR_VERSIONS[1].map((collector_version) => ({ ...v1, collector_version })),
      ...catalog.COLLECTOR_VERSIONS[2].map((collector_version) => ({ ...v2, collector_version })),
    ]
    for (const value of values) {
      assert.ok(validate(value), ajv.errorsText(validate.errors))
      const wire = 'PATCHKIT/' + value.schema + ' ' + JSON.stringify(value) + '\n'
      if (value.error) assert.throws(() => parse(wire, 1, value.action), { message: value.error.code })
      else assert.deepEqual(parse(wire, 0, value.action), expectedRecord(v1, value))
    }
  }
})

function expectedRecord(v1, value) {
  const expected = {
    ...v1, schema: value.schema, collector_version: value.collector_version,
  }
  if (value.schema === 2 && Array.isArray(value.packages)) {
    expected.packages = v1.packages.map((pkg) => {
      const compact = value.packages.find((item) => item.id === pkg.id)
      return {
        ...pkg,
        evidence: compact.evidence === undefined
          ? (compact.security ? 'packagekit.info.security' : 'packagekit.info.unmarked')
          : compact.evidence,
      }
    })
  }
  return expected
}

test('JSON Schema and the plugin accept actual InfoEnum evidence and reject mismatches', () => {
  const legacy = require('../doc/examples/apt.json')
  const compact = require('../doc/examples/apt-v2.json')
  for (const evidence of catalog.CLASSIFICATION_EVIDENCE.filter((item) => item !== 'packagekit.info.security')) {
    const expanded = { ...legacy, packages: [legacy.packages[0], { ...legacy.packages[1], evidence }] }
    assert.ok(validate(expanded), ajv.errorsText(validate.errors))
    const wire = 'PATCHKIT/1 ' + JSON.stringify(expanded) + '\n'
    assert.deepEqual(parse(wire, 0, 'scan'), expanded)
    const compactValue = {
      ...compact, packages: [compact.packages[0], { ...compact.packages[1], evidence }],
    }
    assert.ok(validate(compactValue), ajv.errorsText(validate.errors))
    const parsed = parse('PATCHKIT/2 ' + JSON.stringify(compactValue) + '\n', 0, 'scan')
    assert.equal(parsed.packages[1].evidence, evidence)
    assert.equal(parsed.packages[1].classification, 'unknown')
  }
  for (const invalid of [
    { ...compact, packages: [{ ...compact.packages[0], evidence: 'packagekit.info.bugfix' }, compact.packages[1]] },
    { ...compact, packages: [compact.packages[0], { ...compact.packages[1], evidence: 'packagekit.info.security' }] },
    { ...compact, packages: [compact.packages[0], { ...compact.packages[1], evidence: 'packagekit.info.bogus' }] },
    { ...legacy, packages: [{ ...legacy.packages[0], evidence: 'packagekit.info.unmarked' }, legacy.packages[1]] },
    { ...legacy, packages: [legacy.packages[0], { ...legacy.packages[1], evidence: 'packagekit.info.security' }] },
    { ...legacy, packages: [legacy.packages[0], { ...legacy.packages[1], evidence: 'InfoEnum.bugfix' }] },
  ]) {
    assert.equal(validate(invalid), false, JSON.stringify(invalid.packages[0].evidence))
  }
})

test('JSON Schema rejects mixed package formats, unknown versions and unexpected properties', () => {
  const legacy = require('../doc/examples/apt.json')
  const compact = require('../doc/examples/apt-v2.json')
  const row = compact.packages[0]
  for (const invalid of [
    ...catalog.COLLECTOR_VERSIONS[2]
      .filter((version) => !catalog.COLLECTOR_VERSIONS[1].includes(version))
      .map((collector_version) => ({ ...legacy, collector_version })),
    ...catalog.COLLECTOR_VERSIONS[1]
      .filter((version) => !catalog.COLLECTOR_VERSIONS[2].includes(version))
      .map((collector_version) => ({ ...compact, collector_version })),
    { ...compact, collector_version: '0.1.11' },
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
