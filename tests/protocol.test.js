'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const { parse, validateSnapshot, MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, DEFAULT_OUTPUT_KIB } =
  require(path.join(plugin, 'lib/protocol'))
const apt = require('../doc/examples/apt.json')
const dnf = require('../doc/examples/dnf.json')
const doctor = require('../doc/examples/doctor.json')
const error = require('../doc/examples/error.json')
const aptV2 = require('../doc/examples/apt-v2.json')
const dnfV2 = require('../doc/examples/dnf-v2.json')
const doctorV2 = require('../doc/examples/doctor-v2.json')
const errorV2 = require('../doc/examples/error-v2.json')

function frame(value, version = 1) {
  return 'PATCHKIT/' + version + ' ' + JSON.stringify(value) + '\n'
}

function reject(value, code = 'INVALID_RESULT', exitCode = 0, action = 'scan', maxOutputKiB) {
  const output = typeof value === 'string' ? value : frame(value)
  assert.throws(() => parse(output, exitCode, action, maxOutputKiB), { message: code })
}

test('PATCHKIT/1 accepts supported collector versions for scans, diagnostics and errors', () => {
  const versions = ['0.1.0', '0.1.1', '0.1.2']
  for (const fixture of [apt, dnf, doctor, error]) {
    assert.equal(fixture.collector_version, '0.1.2')
    for (const collector_version of versions) {
      const value = { ...fixture, collector_version }
      if (value.status === 'error') reject(value, value.error.code, 1, value.action)
      else assert.deepEqual(parse(frame(value), 0, value.action), value)
    }
  }
  reject({ ...apt, collector_version: '0.1.3' }, 'UNSUPPORTED_PROTOCOL')
  reject({ ...apt, collector_version: '0.1.4' }, 'UNSUPPORTED_PROTOCOL')
  reject({ ...apt, collector_version: '0.1.5' }, 'UNSUPPORTED_PROTOCOL')
  reject({ ...apt, collector_version: '0.2.0' }, 'UNSUPPORTED_PROTOCOL')
})

test('scan retains verified reboot evidence', () => {
  const flag = { ...apt, reboot_required: true, reboot_source: '/run/reboot-required' }
  assert.deepEqual(parse(frame(flag), 0, 'scan'), flag)
})

test('accept empty success and consistent partial totals for either backend', () => {
  for (const fixture of [apt, dnf]) {
    const empty = { ...fixture, counts: { updates: 0, security_marked: 0, unclassified: 0 }, packages: [] }
    const partial = { ...fixture, packages: fixture.packages.slice(1), truncated: true }
    for (const data of [empty, partial]) assert.deepEqual(parse(frame(data), 0, 'scan'), data)
    reject({ ...empty, truncated: true })
    reject({ ...partial, truncated: false })
  }
})

test('Agent stderr may surround exactly one unambiguous protocol line', () => {
  const output = 'warning\r\n' + frame(apt).trimEnd() + '\r\n\nsecret stderr\n'
  assert.deepEqual(parse(output, 0, 'scan'), apt)
  reject(frame(apt) + frame(apt), 'DUPLICATE_RESULT')
  reject(frame(apt) + 'PATCHKIT/2 {}', 'DUPLICATE_RESULT')
  reject('x' + frame(apt), 'MISSING_RESULT')
  reject('PATCHKIT/2 {}', 'UNSUPPORTED_PROTOCOL')
  reject('PATCHKIT/1 {')
  reject(frame(apt).replace('{"schema"', '{"schema":8,"schema"'))
  reject(frame(apt).replace('"arch":', '"ar\\u0063h":"x","arch":'))
  reject('PATCHKIT/1 ' + '['.repeat(10000) + ']'.repeat(10000))
})

test('wire limit applies to UTF-8 bytes, including line endings', () => {
  const output = frame(apt).padEnd(65536)
  assert.deepEqual(parse(output, 0, 'scan', 64), apt)
  reject(output + ' ', 'OUTPUT_TOO_LARGE', 0, 'scan', 64)
  reject(output.slice(0, -2) + '中', 'OUTPUT_TOO_LARGE', 0, 'scan', 64)
  assert.deepEqual(parse(output + ' ', 0, 'scan'), apt)
})

test('failures expose only known codes and require nonzero exit', () => {
  reject('Remote control is disabled.', 'REMOTE_DISABLED', -1)
  reject('/opt/komari/patchkit/patchkit: not found', 'START_FAILED', 127)
  reject(error, 'EXIT_MISMATCH')
  for (const code of ['BUS_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'TIMEOUT', 'TRANSACTION_FAILED']) {
    reject({ ...error, error: { code, message: 'private text' } }, code, 1)
  }
  const legacy = { ...error, collector_version: '0.1.0' }
  reject({ ...legacy, error: { code: 'GI_MISSING', message: 'private text' } }, 'GI_MISSING', 1)
  reject({ ...error, error: { code: 'attacker controlled', message: 'private' } }, 'INVALID_RESULT', 1)
  reject(apt, 'EXIT_MISMATCH', 1)
  reject(apt, 'EXIT_MISMATCH', '0')
  reject(apt, 'ACTION_MISMATCH', 0, 'doctor')
  reject(apt, 'ACTION_MISMATCH', 0, 'apply')
  reject({ ...apt, schema: 2 }, 'UNSUPPORTED_PROTOCOL')
})

test('reject inconsistent totals, classification evidence, duplicate or unsafe packages', () => {
  const pkg = dnf.packages[0]
  for (const change of [
    { candidate: '1.0' },
    { arch: 'other' },
    { installed: ['1', '1'] },
    { installed: ['x\n'] },
    { id: pkg.id + ':https://user:password@repo/' },
    { id: pkg.id + ';extra' },
    { classification: 'security' },
    { classification: 'normal' },
    { evidence: 'packagekit.info.security' },
    { restart: 'maybe' },
    { private_note: 'private' },
  ]) {
    reject({ ...dnf, packages: [{ ...pkg, ...change }] })
  }
  reject({ ...apt, packages: [pkg, pkg], counts: { updates: 2, security_marked: 0, unclassified: 2 } })
  for (const counts of [
    { updates: 3, security_marked: -1, unclassified: 4 },
    { updates: 2.5, security_marked: 1.5, unclassified: 1 },
    { updates: 3, security_marked: 0, unclassified: 3 },
    { updates: 3, security_marked: 3, unclassified: 0 },
    { updates: 3, security_marked: 2, unclassified: 2 },
  ])
    reject({ ...apt, truncated: true, counts })
})

test('reject self-reported authority, unverified reboot hints and impossible dates', () => {
  for (const change of [
    { task_id: 'own' },
    { node_uuid: 'wrong' },
    { backend: 'yum' },
    { error: {} },
    { reboot_required: true },
    { reboot_source: '/run/reboot-required' },
    { metadata_refreshed_at: 'recent' },
    { collected_at: '2026-02-30T12:00:00Z' },
  ])
    reject({ ...apt, ...change })
  reject(
    { ...doctor, capabilities: { ...doctor.capabilities, install: true } },
    'INVALID_RESULT',
    0,
    'doctor'
  )
})

test('PATCHKIT/2 expands APT and DNF records and keeps the original schema', () => {
  for (const [compact, expanded] of [[aptV2, apt], [dnfV2, dnf]]) {
    const wire = 'warning\r\n' + frame(compact, 2).trimEnd() + '\r\nstderr\n'
    const result = parse(wire, 0, 'scan')
    assert.deepEqual(result, { ...expanded, schema: 2 })
    const partial = { ...compact, truncated: true, packages: compact.packages.slice(1) }
    assert.deepEqual(parse(frame(partial, 2), 0, 'scan'), {
      ...partial, packages: expanded.packages.slice(1),
    })
  }
  const empty = { ...aptV2, counts: { updates: 0, security_marked: 0, unclassified: 0 }, packages: [] }
  assert.deepEqual(parse(frame(empty, 2), 0, 'scan'), empty)
  assert.deepEqual(parse(frame(doctorV2, 2), 0, 'doctor'), doctorV2)
  reject(frame(errorV2, 2), 'BUS_UNAVAILABLE', 1)
  reject(frame(errorV2, 2), 'EXIT_MISMATCH')
  reject(frame(doctorV2, 2), 'ACTION_MISMATCH')
  reject(frame({ ...errorV2, error: { code: 'private', message: 'hidden' } }, 2), 'INVALID_RESULT', 1)
})

test('wire marker, schema and collector version must agree', () => {
  reject(frame(aptV2), 'UNSUPPORTED_PROTOCOL')
  reject(frame(apt, 2), 'UNSUPPORTED_PROTOCOL')
  reject(frame(aptV2, 3), 'UNSUPPORTED_PROTOCOL')
  reject(frame(aptV2, '02'), 'UNSUPPORTED_PROTOCOL')
  reject(frame(aptV2, 2) + frame(apt), 'DUPLICATE_RESULT')
  reject(frame(aptV2, 2) + 'PATCHKIT/3 {}', 'DUPLICATE_RESULT')
  for (const collector_version of ['0.1.0', '0.1.1', '0.1.9', '0.1.2\n', ['0.1.2']]) {
    for (const item of [aptV2, doctorV2, errorV2]) {
      reject(frame({ ...item, collector_version }, 2), 'UNSUPPORTED_PROTOCOL',
        item.status === 'error' ? 1 : 0, item.action)
    }
  }
  reject(frame({ ...aptV2, schema: 1 }))
  reject(frame({ ...apt, schema: 2 }, 2))
})

test('compact records allow only the four required fields and valid package identifiers', () => {
  const row = dnfV2.packages[0]
  const badRow = (pkg) => reject(frame({ ...dnfV2, packages: [pkg] }, 2))
  for (const field of ['id', 'installed', 'security', 'restart']) badRow({ ...row, [field]: undefined })
  for (const change of [
    { name: 'kernel-core' }, { classification: 'unknown' }, { evidence: 'packagekit.info.unmarked' },
    { security: 0 }, { security: 'false' }, { security: null }, { security: true },
    { restart: false }, { restart: 'unsupported' }, { installed: null }, { installed: '1' },
    { installed: ['1', '1'] }, { installed: ['1', 2] }, { installed: ['1\n'] },
    { ['__proto__']: { security: true } },
  ]) badRow({ ...row, ...change })
  for (const id of [
    null, 42, ';1;amd64;main', 'x;;amd64;main', 'x;1;;main', 'x;1;amd64', 'x;1;amd64;main;other',
    'x;1;amd64;https://secret@host', 'x;1;amd64;repo//secret', 'x;1;amd64;repo\n',
    'x;' + 'a'.repeat(513) + ';arch;', 'x;1;arch;' + 'a'.repeat(513), ';'.repeat(100000),
  ]) badRow({ ...row, id })
  reject(frame({ ...aptV2, packages: [row, row], counts: { updates: 2, security_marked: 0, unclassified: 2 } }, 2))
  reject(frame({ ...dnfV2, task_id: 'forged' }, 2))
  reject(frame({ ...dnfV2, truncated: true }, 2))
  reject(frame({ ...dnfV2, reboot_required: true }, 2))
  reject(frame(dnfV2, 2).replace('"security"', '"se\\u0063urity":true,"security"'))
  reject('PATCHKIT/2 ' + '['.repeat(10000) + ']'.repeat(10000))
})

test('wire budget is bounded, configurable and includes UTF-8 stderr and line endings', () => {
  assert.deepEqual([MIN_OUTPUT_KIB, DEFAULT_OUTPUT_KIB, MAX_OUTPUT_KIB], [64, 4096, 8192])
  const wire = frame(doctorV2, 2)
  for (const invalid of [0, 63, 64.5, 8193, '64', NaN, Infinity, null]) {
    reject(wire, 'INVALID_RESULT', 0, 'doctor', invalid)
  }
  for (const max of [64, 65, 8192, undefined]) {
    const bytes = (max ?? 4096) * 1024
    const exact = wire.padEnd(bytes)
    assert.deepEqual(parse(exact, 0, 'doctor', max), doctorV2)
    reject(exact + '\n', 'OUTPUT_TOO_LARGE', 0, 'doctor', max)
  }
  for (const text of ['é', '中', '🧪', 'é🧪中']) {
    const exact = text + '\r\n' + wire.padEnd(65536 - Buffer.byteLength(text) - 2)
    assert.deepEqual(parse(exact, 0, 'doctor', 64), doctorV2)
    reject(exact + ' ', 'OUTPUT_TOO_LARGE', 0, 'doctor', 64)
  }
  for (const broken of ['\ud800', '\udc00', '\ud800a']) reject(wire + broken, 'INVALID_RESULT', 0, 'doctor')
})

test('snapshots validate expanded successful payloads without interpreting them as wire records', () => {
  const full = parse(frame(aptV2, 2), 0, 'scan')
  for (const collector_version of ['0.1.3', '0.1.4', '0.1.5', '0.1.6', '0.1.7', '0.1.8']) {
    const current = parse(frame({ ...aptV2, collector_version }, 2), 0, 'scan')
    assert.deepEqual(current, { ...full, collector_version })
    assert.equal(validateSnapshot(current, 'scan'), current)
  }
  for (const valid of [apt, doctor, full, doctorV2]) {
    assert.equal(validateSnapshot(valid, valid.action), valid)
  }
  const first = full.packages[0]
  for (const invalid of [
    null, [], error, errorV2, aptV2, { ...full, collector_version: '0.1.1' }, { ...apt, collector_version: '0.1.3' },
    { ...full, schema: 3 }, { ...full, collected_at: 'today' }, { ...full, task_id: 'forged' },
    { ...full, packages: [first, first] }, { ...full, counts: dnfV2.counts },
    ...[{ restart: undefined }, { arch: 'other' }, { candidate: 'forged' }, { security: true },
        { evidence: 'packagekit.info.unmarked' }].map((change) => ({
      ...full, packages: [{ ...first, ...change }, full.packages[1]],
    })),
  ]) assert.throws(() => validateSnapshot(invalid, 'scan'))
  assert.throws(() => validateSnapshot(doctorV2, 'scan'), { message: 'ACTION_MISMATCH' })
  assert.throws(() => validateSnapshot(full, 'deploy'), { message: 'ACTION_MISMATCH' })
})

test('expanded snapshots may exceed even the largest configured wire limit', () => {
  const part = 'x'.repeat(512)
  const packages = Array.from({ length: 2800 }, (_, i) => ({
    id: part + ';' + part + ';' + part + ';' + i, installed: [], security: false, restart: null,
  }))
  const counts = { updates: packages.length, security_marked: 0, unclassified: packages.length }
  const wire = frame({ ...dnfV2, counts, packages }, 2)
  reject(wire, 'OUTPUT_TOO_LARGE')
  const full = parse(wire, 0, 'scan', 8192)
  assert.ok(JSON.stringify(full).length > MAX_OUTPUT_KIB * 1024)
  assert.equal(validateSnapshot(full, 'scan').packages.length, packages.length)
})
