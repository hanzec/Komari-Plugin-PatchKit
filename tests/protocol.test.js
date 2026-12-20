'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const { parse } = require(path.join(plugin, 'lib/protocol'))
const apt = require('./fixtures/apt.json')
const dnf = require('./fixtures/dnf.json')
const doctor = require('./fixtures/doctor.json')
const error = require('./fixtures/error.json')

function frame(value) {
  return 'PATCHKIT/1 ' + JSON.stringify(value) + '\n'
}

function reject(value, code = 'INVALID_RESULT', exitCode = 0, action = 'scan') {
  const output = typeof value === 'string' ? value : frame(value)
  assert.throws(() => parse(output, exitCode, action), { message: code })
}

test('APT and DNF fixtures retain versions, architecture, reboot evidence and unknowns', () => {
  for (const value of [apt, dnf, doctor]) {
    assert.equal(value.collector_version, '0.1.1')
    assert.deepEqual(parse(frame(value), 0, value.action), value)
    const legacy = { ...value, collector_version: '0.1.0' }
    assert.deepEqual(parse(frame(legacy), 0, legacy.action), legacy)
  }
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
  assert.deepEqual(parse(output, 0, 'scan'), apt)
  reject(output + ' ', 'OUTPUT_TOO_LARGE')
  reject(output.slice(0, -2) + '中', 'OUTPUT_TOO_LARGE')
})

test('failures expose only known codes and require nonzero exit', () => {
  reject('Remote control is disabled.', 'REMOTE_DISABLED', -1)
  reject('/opt/komari/patchkit/patchkit: not found', 'START_FAILED', 127)
  assert.equal(error.collector_version, '0.1.1')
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
  reject({ ...apt, collector_version: '0.2.0' }, 'UNSUPPORTED_PROTOCOL')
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
