'use strict'

// PATCHKIT/1 and PATCHKIT/2. Never expose raw output or error.message to the UI.
const {
  MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, DEFAULT_OUTPUT_KIB,
  BACKENDS, RESTART_HINTS, CLASSIFICATION_EVIDENCE, ERROR_CODES, COLLECTOR_VERSIONS,
  REMOTE_DISABLED_TEXT,
} = require('./catalog')
const BASE = ['schema', 'collector_version', 'action', 'status', 'backend', 'collected_at', 'error']

function check(valid, code) {
  if (!valid) throw new Error(code || 'INVALID_RESULT')
}

function fields(obj, required, optional) {
  check(obj !== null && typeof obj === 'object' && !Array.isArray(obj))
  const keys = Object.keys(obj)
  check(required.every((key) => keys.indexOf(key) >= 0))
  check(keys.every((key) => required.indexOf(key) >= 0 || key === optional))
}

function timestamp(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value))
  const date = new Date(value)
  check(!isNaN(date.getTime()) && date.toISOString() === value.slice(0, -1) + '.000Z')
}

function atom(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._+:~^%-]{1,512}$/.test(value)
}

function validatePackage(pkg, seen, schema, compact) {
  if (compact) fields(pkg, ['id', 'installed', 'security', 'restart'], 'evidence')
  else fields(pkg, ['id', 'name', 'arch', 'candidate', 'installed', 'classification', 'evidence'], 'restart')
  // Bound the split even if an invalid ID consists entirely of separators.
  check(typeof pkg.id === 'string' && pkg.id.length <= 4 * 512 + 3)
  const parts = pkg.id.split(';')
  check(parts.length === 4 && atom(parts[0]) && atom(parts[1]) && atom(parts[2]))
  check(/^[A-Za-z0-9._+:~^%/-]{0,512}$/.test(parts[3]) && parts[3].indexOf('//') < 0)
  check(!seen.has(pkg.id))
  seen.add(pkg.id)
  check(Array.isArray(pkg.installed) && pkg.installed.every(atom))
  check(new Set(pkg.installed).size === pkg.installed.length)
  check((schema === 1 && pkg.restart === undefined) || RESTART_HINTS.includes(pkg.restart))
  if (compact) {
    check(typeof pkg.security === 'boolean')
    // Old compact frames omitted evidence; restore the legacy default. New
    // frames must report an actual InfoEnum that agrees with the boolean.
    const hasEvidence = pkg.evidence !== undefined
    if (hasEvidence) {
      check(CLASSIFICATION_EVIDENCE.includes(pkg.evidence))
      check(pkg.security === (pkg.evidence === 'packagekit.info.security'))
    }
    return {
      id: pkg.id,
      name: parts[0],
      arch: parts[2],
      installed: pkg.installed,
      candidate: parts[1],
      classification: pkg.security ? 'security' : 'unknown',
      evidence: hasEvidence
        ? pkg.evidence
        : pkg.security ? 'packagekit.info.security' : 'packagekit.info.unmarked',
      restart: pkg.restart,
    }
  }
  check(parts[0] === pkg.name && parts[1] === pkg.candidate && parts[2] === pkg.arch)
  check(CLASSIFICATION_EVIDENCE.includes(pkg.evidence))
  check(
    (pkg.classification === 'security' && pkg.evidence === 'packagekit.info.security') ||
      (pkg.classification === 'unknown' && pkg.evidence !== 'packagekit.info.security')
  )
  return pkg
}

function validateScan(data, compact) {
  fields(
    data,
    BASE.concat(['metadata_refreshed_at', 'counts', 'reboot_required', 'truncated', 'packages']),
    'reboot_source'
  )
  if (data.metadata_refreshed_at !== null) timestamp(data.metadata_refreshed_at)
  check(
    (data.reboot_required === true && data.reboot_source === '/run/reboot-required') ||
      (data.reboot_required === null && data.reboot_source == null)
  )
  check(typeof data.truncated === 'boolean' && Array.isArray(data.packages))
  const counts = data.counts
  fields(counts, ['updates', 'security_marked', 'unclassified'])
  for (const key of Object.keys(counts)) {
    check(Number.isInteger(counts[key]) && counts[key] >= 0 && counts[key] <= 2147483647)
  }
  check(counts.updates === counts.security_marked + counts.unclassified)
  const length = data.packages.length
  check(data.truncated ? length < counts.updates : length === counts.updates)
  const seen = new Set()
  let marked = 0
  for (let i = 0; i < length; i++) {
    const pkg = validatePackage(data.packages[i], seen, data.schema, compact)
    if (compact) data.packages[i] = pkg
    if (pkg.classification === 'security') marked++
  }
  // For truncated results each visible subtotal must fit its declared total.
  check(marked <= counts.security_marked && length - marked <= counts.unclassified)
}

function validateDoctor(data) {
  fields(data, BASE.concat(['packagekit_version', 'capabilities']))
  check(
    typeof data.packagekit_version === 'string' &&
      /^\d{1,10}\.\d{1,10}\.\d{1,10}$/.test(data.packagekit_version)
  )
  const caps = data.capabilities
  fields(caps, ['query', 'refresh', 'detail', 'simulate', 'install'])
  check(caps.query === true && (typeof caps.detail === 'boolean' || caps.detail === 'unknown'))
  check(caps.refresh === 'unknown' && caps.simulate === 'unknown' && caps.install === 'unknown')
}

function countKeys(value) {
  if (!value || typeof value !== 'object') return 0
  if (Array.isArray(value)) {
    let count = 0
    for (const item of value) count += countKeys(item)
    return count
  }
  const keys = Object.keys(value)
  let count = keys.length
  for (const key of keys) count += countKeys(value[key])
  return count
}

// Bound nesting before JSON.parse and reject duplicate keys, even escaped ones.
function decode(source) {
  let quoted = false,
    depth = 0,
    members = 0
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (quoted && c === '\\') i++
    else if (c === '"') quoted = !quoted
    else if (!quoted) {
      if (c === '{' || c === '[') check(++depth <= 4)
      if (c === '}' || c === ']') depth--
      if (c === ':') members++
    }
  }
  let data
  try {
    data = JSON.parse(source)
  } catch (_) {
    throw new Error('INVALID_RESULT')
  }
  check(data && typeof data === 'object' && !Array.isArray(data) && countKeys(data) === members)
  return data
}

function validateEnvelope(data, action) {
  check(data && typeof data === 'object' && !Array.isArray(data))
  const versions = data.schema === 1 || data.schema === 2 ? COLLECTOR_VERSIONS[data.schema] : null
  check(!!versions && versions.includes(data.collector_version), 'UNSUPPORTED_PROTOCOL')
  check(data.action === action, 'ACTION_MISMATCH')
  timestamp(data.collected_at)
}

function validateSuccess(data, compact) {
  check(data.status === 'ok' && data.error === null && BACKENDS.includes(data.backend))
  if (data.action === 'scan') validateScan(data, compact)
  else validateDoctor(data)
  return data
}

// Persisted rows are already expanded, even for schema 2. A new wire budget
// must never invalidate a previously accepted snapshot.
function validateSnapshot(data, action) {
  check(action === 'scan' || action === 'doctor', 'ACTION_MISMATCH')
  validateEnvelope(data, action)
  return validateSuccess(data, false)
}

// The plugin runtime does not require Buffer or TextEncoder. Count the extra
// UTF-8 bytes beyond each UTF-16 code unit without making an encoded copy.
function checkWireSize(output, maxOutputKiB) {
  check(Number.isInteger(maxOutputKiB) && maxOutputKiB >= MIN_OUTPUT_KIB && maxOutputKiB <= MAX_OUTPUT_KIB)
  const limit = maxOutputKiB * 1024
  let bytes = output.length
  check(bytes <= limit, 'OUTPUT_TOO_LARGE')
  if (!/[^\x00-\x7f]/.test(output)) return
  for (let i = 0; i < output.length; i++) {
    const c = output.charCodeAt(i)
    if (c < 0x80) continue
    if (c >= 0xd800 && c <= 0xdfff) {
      const low = output.charCodeAt(++i)
      check(c < 0xdc00 && low >= 0xdc00 && low <= 0xdfff)
    }
    bytes += c < 0x800 ? 1 : 2
    check(bytes <= limit, 'OUTPUT_TOO_LARGE')
  }
}

function parse(output, exitCode, action, maxOutputKiB = DEFAULT_OUTPUT_KIB) {
  check(action === 'scan' || action === 'doctor', 'ACTION_MISMATCH')
  check(Number.isInteger(exitCode), 'EXIT_MISMATCH')
  check(typeof output === 'string', 'MISSING_RESULT')
  checkWireSize(output, maxOutputKiB)
  if (exitCode === -1 && output.trim() === REMOTE_DISABLED_TEXT) {
    throw new Error('REMOTE_DISABLED')
  }
  // Agent output can include stderr. Avoid splitting a large stream into lines.
  const marker = /(?:^|\n)PATCHKIT\//g
  check(marker.test(output), exitCode === 0 ? 'MISSING_RESULT' : 'START_FAILED')
  const start = marker.lastIndex
  check(!marker.test(output), 'DUPLICATE_RESULT')
  const version = output.slice(start, start + 2)
  check(version === '1 ' || version === '2 ', 'UNSUPPORTED_PROTOCOL')
  const end = output.indexOf('\n', start)
  const data = decode(output.slice(start + 2, end === -1 ? output.length : end))
  check(data.schema === Number(version[0]), 'UNSUPPORTED_PROTOCOL')
  validateEnvelope(data, action)
  if (data.status === 'error') {
    check(exitCode !== 0, 'EXIT_MISMATCH')
    fields(data, BASE)
    check(data.backend === null || BACKENDS.includes(data.backend))
    fields(data.error, ['code', 'message'])
    check(ERROR_CODES.includes(data.error.code))
    check(typeof data.error.message === 'string' && data.error.message.length <= 256)
    throw new Error(data.error.code)
  }
  check(exitCode === 0, 'EXIT_MISMATCH')
  return validateSuccess(data, data.schema === 2)
}

module.exports = { parse, decode, validateSnapshot, MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, DEFAULT_OUTPUT_KIB }
