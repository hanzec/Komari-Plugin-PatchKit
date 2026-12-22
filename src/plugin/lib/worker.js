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
  if (row.exit_code === 0 && output === marker + 'SETUP_REQUIRED') return { setup_required: true }
  if (row.exit_code === 0 && output === marker + 'OK ' + run.digest) {
    return { version: run.worker_target || deployment.version }
  }
  if (row.exit_code === 1 && output.startsWith(marker)) {
    const error = output.slice(marker.length)
    if (upgrade && error === 'UPGRADE_ROLLED_BACK') return { error, version: e.worker_from }
    if (/^(?:DEPLOY_(?:UNSUPPORTED|PERMISSION|DOWNLOAD|CHECKSUM|FAILED)|WORKER_CHANGED|UPGRADE_ROLLBACK_FAILED)$/.test(error))
      return { error }
  }
  return { error: 'DEPLOY_FAILED' }
}

module.exports = { validVersion, workerStatus, workerResult }
