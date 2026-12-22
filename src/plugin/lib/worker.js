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

function workerResult(run, e, row) {
  const output = typeof row.result === 'string' && row.result.length <= 256
    ? row.result.replace(/\r?\n$/, '') : ''
  if (row.exit_code === -1 && output === 'Remote control is disabled.') return { error: 'REMOTE_DISABLED' }
  if (run.action === 'version') {
    if (row.exit_code !== 0) return { error: 'START_FAILED' }
    return validVersion(output) ? { version: output } : { error: 'INVALID_RESULT' }
  }
  const upgrade = run.action === 'upgrade'
  const marker = upgrade ? 'PATCHKIT-UPGRADE/1 ' : 'PATCHKIT-DEPLOY/1 '
  const invalid = { error: 'DEPLOY_FAILED' }
  if (!output.startsWith(marker)) return invalid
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
    if (status === 'SETUP_REQUIRED' && meta.agent_uid !== 0) return { setup_required: true, ...meta }
    if (status === 'OK') return { version: run.worker_target || deployment.version, ...meta }
  }
  if (row.exit_code === 1) {
    if (upgrade && status === 'UPGRADE_ROLLED_BACK') return { error: status, version: e.worker_from, ...meta }
    if (/^(?:DEPLOY_(?:UNSUPPORTED|PERMISSION|DOWNLOAD|CHECKSUM|FAILED)|WORKER_CHANGED|UPGRADE_ROLLBACK_FAILED)$/.test(status))
      return { error: status, ...meta }
  }
  return invalid
}

module.exports = { validVersion, workerStatus, workerResult, validAgentUid, validDeploymentStep }
