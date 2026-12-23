'use strict'

const deployment = require('./deployment')

// Only canonical release numbers may be substituted into the Agent script.
function validVersion(value) {
  return typeof value === 'string' && /^(?:0|[1-9]\d{0,8})(?:\.(?:0|[1-9]\d{0,8})){2}$/.test(value)
}

function workerStatus(version, target = deployment.version) {
  if (!validVersion(version) || !validVersion(target)) return 'unknown'
  const current = version.split('.').map(Number)
  const desired = target.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    if (current[i] !== desired[i]) return current[i] < desired[i] ? 'outdated' : 'newer'
  }
  return 'current'
}

function validAgentUid(uid) {
  return Number.isInteger(uid) && uid >= 0 && uid < 4294967295
}

const steps = new Set([
  'PLATFORM', 'DIRECTORY', 'LOCK', 'CURRENT', 'HELPER_DOWNLOAD', 'HELPER_CHECKSUM',
  'DOWNLOAD', 'CHECKSUM', 'VERSION', 'POLICY', 'BACKUP', 'INSTALL', 'DOCTOR', 'CLEANUP',
])

function validDeploymentStep(step) {
  return steps.has(step)
}

const LOG_PREFIX = 'PATCHKIT-LOG/1 '
const MAX_LOG_LINES = 12
const MAX_LOG_LINE = 240
const MAX_RESULT = 4096

function parseDeploymentLog(lines) {
  if (!lines.length) return []
  if (lines.length > MAX_LOG_LINES) return null
  const log = []
  for (const line of lines) {
    if (!line.startsWith(LOG_PREFIX)) return null
    const text = line.slice(LOG_PREFIX.length)
    if (!text || text.length > MAX_LOG_LINE || !/^[\x20-\x7e]+$/.test(text)) return null
    log.push(text)
  }
  return log
}

function workerResult(run, e, row) {
  const raw = typeof row.result === 'string' && row.result.length <= MAX_RESULT
    ? row.result.replace(/\r\n/g, '\n').replace(/\n$/, '') : ''
  const lines = raw ? raw.split('\n') : []
  const output = lines.shift() || ''
  if (row.exit_code === -1 && output === 'Remote control is disabled.' && !lines.length)
    return { error: 'REMOTE_DISABLED' }
  if (run.action === 'version') {
    if (row.exit_code !== 0) return { error: 'START_FAILED' }
    if (lines.length) return { error: 'INVALID_RESULT' }
    return validVersion(output) ? { version: output } : { error: 'INVALID_RESULT' }
  }
  const upgrade = run.action === 'upgrade'
  const marker = upgrade ? 'PATCHKIT-UPGRADE/1 ' : 'PATCHKIT-DEPLOY/1 '
  const invalid = { error: 'DEPLOY_FAILED' }
  if (!output.startsWith(marker)) return invalid
  const log = parseDeploymentLog(lines)
  if (!log) return invalid
  const details = log.length ? { deployment_log: log } : {}
  const fields = output.slice(marker.length).split(' ')
  const status = fields.shift()
  if (status === 'OK' && (!run.digest || fields.shift() !== run.digest)) return invalid
  // In-flight v0.1.5 tasks carry no UID. Never infer one for a privilege grant.
  const meta = {}
  if (fields.length) {
    const uid = fields.shift()
    if (!/^(?:0|[1-9]\d{0,9})$/.test(uid) || !validAgentUid(Number(uid))) return invalid
    meta.agent_uid = Number(uid)
    if (row.exit_code === 1) {
      const step = fields.shift()
      if (!validDeploymentStep(step)) return invalid
      meta.deployment_step = step
    }
    if (fields.length) return invalid
  }
  if (row.exit_code === 0) {
    if (log.length) return invalid
    if (status === 'SETUP_REQUIRED' && meta.agent_uid !== 0) return { setup_required: true, ...meta }
    if (status === 'OK') return { version: run.worker_target || deployment.version, ...meta }
  }
  if (row.exit_code === 1) {
    if (upgrade && status === 'UPGRADE_ROLLED_BACK')
      return { error: status, version: e.worker_from, ...meta, ...details }
    if (/^(?:DEPLOY_(?:UNSUPPORTED|PERMISSION|DOWNLOAD|CHECKSUM|FAILED)|WORKER_CHANGED|UPGRADE_ROLLBACK_FAILED)$/.test(status))
      return { error: status, ...meta, ...details }
  }
  return invalid
}

module.exports = {
  validVersion, workerStatus, workerResult, validAgentUid, validDeploymentStep,
  parseDeploymentLog, MAX_LOG_LINES, MAX_LOG_LINE,
}
