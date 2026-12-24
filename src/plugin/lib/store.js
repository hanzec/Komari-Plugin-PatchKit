'use strict'
const fs = require('fs')
const path = require('path')
const { uuid, runId, taskId } = require('./identity')
const { validStoredPrefix } = require('./download')
const { validVersion, workerStatus, validAgentUid, validDeploymentStep } = require('./worker')
const { validPermissions } = require('./permissions')
const { validServices } = require('./services')
const { validStoredMaintenance } = require('./maintenance')
const { validateSnapshot } = require('./protocol')
const {
  MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, MAX_LOG_LINES, MAX_LOG_LINE, SHA256_PATTERN,
} = require('./catalog')

const HAS_COMMAND_HASH_ACTIONS = ['deploy', 'upgrade', 'permissions', 'maintenance', 'version']
const DEPLOYMENT_LOG_ACTIONS = ['deploy', 'upgrade', 'version']
const PERMISSION_ACTIONS = ['doctor', 'permissions']
const WAITING_STATUSES = ['sending', 'waiting']
const RUN_STATUSES = [
  'pending', 'sending', 'waiting', 'success', 'skipped', 'failed', 'unknown', 'timeout',
]
const PRINTABLE_LINE = /^[\x20-\x7e]+$/

function validCommandHash(value) {
  return typeof value === 'string' && SHA256_PATTERN.test(value)
}

function validAction(run) {
  if (run.action === 'maintenance') return validStoredMaintenance(run)
  if (run.action === 'scan') return true
  if (run.action === 'doctor') return run.source === 'manual' || run.source === 'auto'
  if (['version', 'permissions'].includes(run.action)) return run.source === 'manual'
  if (!SHA256_PATTERN.test(run.digest) || !validStoredPrefix(run.workerDownloadPrefix)) return false
  if (run.action === 'deploy') return run.source === 'manual'
  return run.action === 'upgrade' && validVersion(run.worker_target) && run.workerDownloadPrefix !== undefined
}

function validAgentUidField(run, e) {
  return validAgentUid(e.agent_uid) &&
    (run.action === 'deploy' || run.action === 'upgrade') &&
    (e.status === 'success' || e.status === 'failed' || (e.setup_required && e.agent_uid > 0))
}

function validDeploymentStepField(run, e) {
  return e.status === 'failed' && e.agent_uid !== undefined && validDeploymentStep(e.deployment_step)
}

// Bounded printable diagnostics attached to a failed deployment, upgrade or
// version probe. The Worker parser normalizes every line to this shape.
function validDeploymentLog(run, e) {
  return e.status === 'failed' && DEPLOYMENT_LOG_ACTIONS.includes(run.action) &&
    Array.isArray(e.deployment_log) && e.deployment_log.length > 0 && e.deployment_log.length <= MAX_LOG_LINES &&
    e.deployment_log.every((line) => typeof line === 'string' && line.length > 0 &&
      line.length <= MAX_LOG_LINE && PRINTABLE_LINE.test(line))
}

function validSetupEntry(run, e) {
  return e.setup_required === true && e.status === 'skipped' &&
    e.error === null && taskId(e.task_id) && !!e.command_hash && validVersion(run.worker_target) &&
    run.workerDownloadPrefix !== undefined && (run.action === 'deploy' ||
      (run.action === 'upgrade' && workerStatus(e.worker_from, run.worker_target) === 'outdated'))
}

function validRestartServices(run, e) {
  return !!(run.checkServices && e.remoteExecuted && validServices(e.restart_services))
}

function validEntryPermissions(run, e) {
  return PERMISSION_ACTIONS.includes(run.action) && validPermissions(e.permissions)
}

function validEntryCommandHash(run, e) {
  return !!((HAS_COMMAND_HASH_ACTIONS.includes(run.action) || run.checkPermissions || run.checkServices) &&
    validCommandHash(e.command_hash))
}

function validUpgradeSource(run, e) {
  return run.action !== 'upgrade' || e.status === 'skipped' ||
    workerStatus(e.worker_from, run.worker_target) === 'outdated'
}

function validEntry(run, e) {
  return (
    uuid(e.uuid) &&
    (e.agent_uid === undefined || validAgentUidField(run, e)) &&
    (e.deployment_step === undefined || validDeploymentStepField(run, e)) &&
    (e.deployment_log === undefined || validDeploymentLog(run, e)) &&
    (e.setup_required === undefined || validSetupEntry(run, e)) &&
    (run.action === 'maintenance' || (e.maintenance === undefined && e.events === undefined)) &&
    (e.remoteExecuted === undefined || e.remoteExecuted === true) &&
    (e.restart_services === undefined || validRestartServices(run, e)) &&
    (e.permissions === undefined || validEntryPermissions(run, e)) &&
    (e.worker_from == null || validVersion(e.worker_from)) &&
    (e.worker_version == null || validVersion(e.worker_version)) &&
    (e.command_hash === undefined || validEntryCommandHash(run, e)) &&
    validUpgradeSource(run, e) &&
    RUN_STATUSES.includes(e.status) &&
    (e.task_id === null || taskId(e.task_id)) &&
    (!WAITING_STATUSES.includes(e.status) || Number.isFinite(e.deadline)) &&
    (e.status !== 'waiting' || taskId(e.task_id))
  )
}

function validRun(run, id) {
  return (
    run.id === id &&
    runId(id) &&
    uuid(run.actor) &&
    validAction(run) &&
    (run.checkPermissions === undefined || (run.action === 'doctor' && run.checkPermissions === true)) &&
    (run.checkServices === undefined || (run.action === 'scan' && run.checkServices === true && run.maxOutputKiB !== undefined)) &&
    (run.worker_target === undefined || validVersion(run.worker_target)) &&
    ['manual', 'schedule', 'auto'].includes(run.source) &&
    (run.maxOutputKiB === undefined ||
      (Number.isInteger(run.maxOutputKiB) && run.maxOutputKiB >= MIN_OUTPUT_KIB && run.maxOutputKiB <= MAX_OUTPUT_KIB)) &&
    Number.isFinite(run.created) &&
    Array.isArray(run.entries) &&
    run.entries.length > 0 &&
    run.entries.every((e) => validEntry(run, e))
  )
}

function store(root, now) {
  const file = (name) => path.join(root, name)
  const nodeFile = (id, name) => {
    if (!uuid(id) || !(runId(name) || ['latest', 'doctor', 'worker'].includes(name))) throw new Error('Invalid key')
    return 'nodes/' + id + '/' + name + '.json'
  }
  for (const dir of ['runs', 'nodes', 'audit']) fs.mkdirSync(file(dir), { recursive: true })

  // Writes are synchronous on Komari's single plugin event loop. No awaits
  // between reading current state, committing a transition and releasing a lock.
  function write(name, data) {
    const dest = file(name)
    fs.writeFileSync(dest + '.tmp', JSON.stringify({ version: 1, data }), 'utf8')
    fs.renameSync(dest + '.tmp', dest)
  }
  function read(name, valid) {
    const dest = file(name)
    if (!fs.existsSync(dest)) return null
    const raw = fs.readFileSync(dest, 'utf8')
    try {
      const doc = JSON.parse(raw)
      if (doc.version === 1 && valid(doc.data)) return doc.data
    } catch (_) {
      /* quarantine below */
    }
    fs.renameSync(dest, dest + '.corrupt-' + now())
    console.error('PatchKit: 已隔离损坏或不兼容的文件 ' + name)
    return null
  }
  function audit(event, fields) {
    const at = new Date(now()).toISOString()
    const line = JSON.stringify(Object.assign({ version: 1, at, event }, fields))
    fs.appendFileSync(file('audit/' + at.slice(0, 10) + '.jsonl'), line + '\n', 'utf8')
  }
  function snapshot(id, name) {
    return read(nodeFile(id, name), (data) => {
      if (
        data.uuid !== id ||
        !runId(data.id) ||
        (runId(name) && data.id !== name) ||
        !Number.isFinite(data.received)
      )
        return false
      // Expanded records on disk can be larger than the original compact wire
      // frame, and the administrator can reduce the limit between scans.
      validateSnapshot(data.payload, name === 'doctor' ? 'doctor' : 'scan')
      return true
    })
  }
  function saveSnapshot(id, run, payload, received) {
    const name = run.action === 'scan' ? 'latest' : 'doctor'
    const prev = snapshot(id, name)
    const snap = { uuid: id, id: run.id, received, payload }
    fs.mkdirSync(file('nodes/' + id), { recursive: true })
    if (name === 'latest') write(nodeFile(id, run.id), snap)
    if (!prev || prev.id <= run.id) write(nodeFile(id, name), snap)
    return snap
  }
  // Worker observations and an automatic retry hold outlive run retention.
  // Neither version probes nor deployments should replace a scan or doctor.
  function worker(id) {
    return read(nodeFile(id, 'worker'), (data) =>
      data.uuid === id && (data.version === null || validVersion(data.version)) &&
      (data.blocked === null || validVersion(data.blocked)) &&
      (data.checked === null || Number.isFinite(data.checked)))
  }
  function saveWorker(id, data) {
    const name = nodeFile(id, 'worker')
    fs.mkdirSync(file('nodes/' + id), { recursive: true })
    write(name, { ...data, uuid: id })
  }
  function runs() {
    const result = []
    for (const name of fs.readdirSync(file('runs')).sort()) {
      if (!/^\d{16}\.json$/.test(name)) continue
      const r = read('runs/' + name, (run) => validRun(run, name.slice(0, 16)))
      if (r) result.push(r)
    }
    return result
  }
  function save(run) {
    if (!validRun(run, run.id)) throw new Error('Invalid run')
    write('runs/' + run.id + '.json', run)
  }
  function remove(run) {
    for (const e of run.entries) {
      const snap = file(nodeFile(e.uuid, run.id))
      if (fs.existsSync(snap)) fs.unlinkSync(snap)
    }
    fs.unlinkSync(file('runs/' + run.id + '.json'))
  }
  function pruneAudit(before) {
    for (const name of fs.readdirSync(file('audit'))) {
      if (/^\d{4}-\d{2}-\d{2}\.jsonl$/.test(name) && name.slice(0, 10) < before) {
        fs.unlinkSync(file('audit/' + name))
      }
    }
  }
  function schedules() {
    return (
      read('schedule.json', (data) =>
        Object.keys(data).every(
          (key) => uuid(key) && uuid(data[key].actor) && Number.isFinite(data[key].next)
        )
      ) || {}
    )
  }
  function scheduleDisabled() {
    return (
      read('schedule-disabled.json', (data) => Array.isArray(data) && data.every(uuid)) || []
    )
  }
  return {
    runs,
    save,
    remove,
    snapshot,
    saveSnapshot,
    worker,
    saveWorker,
    audit,
    pruneAudit,
    schedules,
    saveSchedules: (data) => write('schedule.json', data),
    scheduleDisabled,
    saveScheduleDisabled: (data) => write('schedule-disabled.json', data),
  }
}

module.exports = {
  store, validRun, validAction, validEntry,
  validAgentUidField, validDeploymentStepField, validDeploymentLog, validSetupEntry,
  validRestartServices, validEntryPermissions, validEntryCommandHash, validUpgradeSource,
}
