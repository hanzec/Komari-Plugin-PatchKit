'use strict'

const { uuid, runId, submittedTask, fetchedTask } = require('./identity')
const { version } = require('./deployment')
const { decode } = require('./protocol')
const { resolveWorker } = require('./permissions')
const {
  MAINTENANCE_MAX_EVENTS, MAINTENANCE_MAX_RESULT, MAINTENANCE_MAX_SAMPLE_EVENTS, REMOTE_DISABLED_TEXT,
} = require('./catalog')

const STATUS = resolveWorker + '\n"$worker" status'
const operations = ['update', 'upgrade', 'upgrade-package']
const stages = ['starting', 'downloading', 'installing', 'configuring', 'finished']
const APT_HELPER = '/opt/komari/patchkit/apt-maintenance'
const DNF_HELPER = '/opt/komari/patchkit/dnf-maintenance'
const PERMISSION_REQUIRED = 'PATCHKIT_PERMISSION_REQUIRED'
const SUDO_MISSING = 'PATCHKIT_SUDO_MISSING'
const UNSUPPORTED = 'PATCHKIT_UNSUPPORTED'
const object = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const name = (v) => typeof v === 'string' && /^[a-z0-9][a-z0-9.+-]{0,253}[a-z0-9+]$/.test(v)
const timestamp = (v) => Number.isInteger(v) && v > 0 && v <= 253402300799

function validRequest(m) {
  return object(m) && m.confirmed === true &&
    (m.operation === 'upgrade-package'
      ? Object.keys(m).length === 3 && name(m.package)
      : Object.keys(m).length === 2 && ['status', 'update', 'upgrade'].includes(m.operation))
}

// Rules a non-root Agent needs for the requested maintenance action. The
// helper receives `update` for a refresh, `upgrade` for all packages and
// `upgrade-package` for one package; the remaining rule is checked so a
// partial grant never runs an action that could be rejected midway.
function requiredRules(operation) {
  if (operation === 'update') return ['update']
  if (operation === 'upgrade') return ['upgrade', 'upgrade-package']
  return ['upgrade-package', 'upgrade']
}

// Read-only sudo policy check runs inside the maintenance task before the
// Worker is invoked. Root Agents skip it because the C++ Worker installs and
// runs hooks directly. The helper and manager are chosen from the local node.
function permissionCheck(rules) {
  return [
    'if [ "$(/usr/bin/id -u)" != "0" ]; then',
    '  if [ -x /usr/bin/apt-get ] || [ -x /usr/bin/apt ]; then',
    '    helper=' + APT_HELPER,
    '  elif [ -x /usr/bin/dnf5 ] || [ -x /usr/bin/dnf ]; then',
    '    helper=' + DNF_HELPER,
    '  else',
    '    echo ' + UNSUPPORTED,
    '    exit 1',
    '  fi',
    '  [ -x /usr/bin/sudo ] || { echo ' + SUDO_MISSING + '; exit 1; }',
    '  [ -x "$helper" ] || { echo ' + PERMISSION_REQUIRED + '; exit 1; }',
    ...rules.map((rule) => '  [ "$(timeout -k 1 2 /usr/bin/sudo -n -k -l -u root -- "$helper" ' + rule +
      ' </dev/null 2>/dev/null)" = "$helper ' + rule + '" ] || { echo ' + PERMISSION_REQUIRED + '; exit 1; }'),
    'fi',
  ]
}

// Only validated, closed arguments can reach the shell. Suppress helper output:
// Komari persists the command result, and diagnostics may include repository
// URLs. A final snapshot covers operations shorter than the sampling interval.
function maintenanceCommand(run) {
  const request = run.maintenance
  if (!validRequest(request) || !runId(run.id)) throw new Error('Invalid maintenance command')
  if (request.operation === 'status') return STATUS
  const action = request.operation === 'upgrade-package' ? 'update ' + request.package : request.operation
  const expires = Math.floor(run.created / 1000) + 180
  if (!timestamp(expires)) throw new Error('Invalid maintenance deadline')
  return [
    'export PATH=/usr/sbin:/usr/bin:/sbin:/bin',
    'now=$(date +%s)',
    '[ "$now" -ge ' + (expires - 360) + ' ] && [ "$now" -le ' + expires + ' ] || { echo APT_REQUEST_EXPIRED; exit 1; }',
    resolveWorker,
    '[ "$("$worker" --version 2>/dev/null)" = "' + version + '" ] || { echo WORKER_MISMATCH; exit 1; }',
    ...permissionCheck(requiredRules(request.operation)),
    'PATCHKIT_TASK_ID=' + run.id + ' "$worker" ' + action + ' >/dev/null 2>&1',
    'rc=$?',
    '"$worker" status',
    'exit "$rc"',
  ].join('\n')
}

function validPhase(v) {
  return stages.includes(v.stage) &&
    (v.progress === null || (Number.isInteger(v.progress) && v.progress >= 0 && v.progress <= 100)) &&
    (v.current_package === null || name(v.current_package))
}
function validEvent(v) {
  return object(v) && Object.keys(v).length === 4 && timestamp(v.at) && validPhase(v)
}
function validStatus(v) {
  if (!object(v)) return false
  if (v.status === 'idle') return Object.keys(v).length === 1
  if (Object.keys(v).length !== 10 || !validPhase(v) || !(runId(v.task_id) || uuid(v.task_id)) ||
      !operations.includes(v.action) || !timestamp(v.started_at) || !timestamp(v.updated_at) ||
      v.updated_at < v.started_at || !(v.action === 'upgrade-package' ? name(v.package) : v.package === null))
    return false
  if (v.status === 'running') return v.exit_code === null && v.stage !== 'finished'
  return v.stage === 'finished' && (v.status === 'success' ? v.exit_code === 0 :
    v.status === 'failed' && Number.isInteger(v.exit_code) && v.exit_code > 0 && v.exit_code <= 255)
}
function matches(run, e, data) {
  const m = run.maintenance
  if (e.maintenance && e.maintenance.started_at !== data.started_at) return false
  if (m.operation === 'status') {
    const previous = e.maintenance
    return !previous || (data.task_id === previous.task_id && data.action === previous.action &&
      data.package === previous.package)
  }
  return data.task_id === run.id && data.action === m.operation && data.package === (m.package || null)
}

function validStoredMaintenance(run) {
  if (run.source !== 'manual' || !validRequest(run.maintenance) ||
      !Array.isArray(run.entries) || run.entries.length !== 1) return false
  const e = run.entries[0]
  return object(e) && (e.status === 'skipped' || !!e.command_hash) &&
    (e.maintenance === undefined || (validStatus(e.maintenance) && matches(run, e, e.maintenance))) &&
    (e.events === undefined || (Array.isArray(e.events) && e.events.length <= MAINTENANCE_MAX_EVENTS && e.events.every(validEvent))) &&
    (e.truncated === undefined || e.truncated === true)
}

function parseStatus(row) {
  if (typeof row.result !== 'string' || row.result.length > MAINTENANCE_MAX_RESULT) return null
  let data
  try { data = decode(row.result) } catch (_) { return null }
  if (data.status === 'idle') return validStatus(data) ? { data, events: [] } : null
  const events = data.events
  delete data.events
  if (!validStatus(data) || !Array.isArray(events) || !events.length || events.length > MAINTENANCE_MAX_SAMPLE_EVENTS ||
      !events.every((v, i) => validEvent(v) && v.at >= (i ? events[i - 1].at : data.started_at) &&
        v.at <= data.updated_at)) return null
  const last = events[events.length - 1]
  if (last.at !== data.updated_at || last.progress !== data.progress ||
      last.stage !== data.stage || last.current_package !== data.current_package) return null
  return { data, events }
}

// Each response carries a rolling window. Append only the non-overlapping
// suffix so repeated status queries and plugin restarts cannot duplicate logs.
function record(e, snapshot) {
  const { data, events } = snapshot
  const log = e.events || []
  let overlap = Math.min(events.length, log.length)
  while (overlap && !events.slice(0, overlap).every((v, i) => {
    const old = log[log.length - overlap + i]
    return old.at === v.at && old.stage === v.stage && old.progress === v.progress &&
      old.current_package === v.current_package
  })) overlap--
  if (events.length && !overlap && (log.length || events[0].stage !== 'starting')) e.truncated = true
  if (overlap === events.length && JSON.stringify(e.maintenance) === JSON.stringify(data)) return false
  e.events = log.concat(events.slice(overlap))
  if (e.events.length > MAINTENANCE_MAX_EVENTS) {
    e.events = e.events.slice(-MAINTENANCE_MAX_EVENTS)
    e.truncated = true
  }
  e.maintenance = data
  return true
}

function maintenanceResult(run, e, row) {
  const output = typeof row.result === 'string' ? row.result.trim() : ''
  if (row.exit_code === -1 && output === REMOTE_DISABLED_TEXT) return 'REMOTE_DISABLED'
  if (row.exit_code === 1) {
    if (output === PERMISSION_REQUIRED) return 'PERMISSION_REQUIRED'
    if (output === SUDO_MISSING) return 'SUDO_MISSING'
    if (output === UNSUPPORTED) return 'APT_UNSUPPORTED'
    if (['APT_HELPER_UNAVAILABLE', 'WORKER_MISMATCH', 'APT_REQUEST_EXPIRED'].includes(output)) return output
  }
  const reading = run.maintenance.operation === 'status'
  const snapshot = parseStatus(row)
  if (!snapshot || (reading && row.exit_code !== 0)) return 'INVALID_RESULT'
  const data = snapshot.data
  if (!matches(run, e, data)) return row.exit_code ? 'APT_HELPER_UNAVAILABLE' : 'APT_STATUS_CHANGED'
  if (!reading && (data.status === 'running' || data.exit_code !== row.exit_code)) return 'INVALID_RESULT'
  record(e, snapshot)
  return data.status === 'failed' ? 'APT_FAILED' : null
}

// One short, read-only task per active node at a time. The main command
// remains the authority for a remotely initiated transaction and is never retried.
function progressMonitor(server, now) {
  const requests = new WeakMap()
  return async function sample(run, e, online) {
    let probe = requests.get(e)
    if (!probe) {
      probe = { next: e.started + 3000 }
      requests.set(e, probe)
    }
    if (probe.next > now()) return null
    if (!probe.id || probe.expires <= now()) {
      probe.next = now() + 3000
      if (!await online(e.uuid)) return null
      const response = await server.call('admin:exec', { clients: [e.uuid], command: STATUS, wait_seconds: 0 })
      if (!submittedTask(response, e.uuid)) return null
      probe.id = response.task_id
      probe.expires = now() + 20000
      probe.next = now() + 1000
      return null
    }
    const task = await server.call('admin:getTaskById', { task_id: probe.id })
    if (!fetchedTask(task, e.uuid, probe.id) || task.command !== STATUS) return null
    const rows = task.results
    if (rows.length !== 1 || rows[0]?.client !== e.uuid || rows[0].exit_code == null ||
        typeof rows[0].finished_at !== 'string' || !Number.isFinite(Date.parse(rows[0].finished_at))) return null
    probe.id = null
    probe.next = now() + 2000
    return rows[0]
  }
}

module.exports = {
  validRequest, validStoredMaintenance, maintenanceCommand, parseStatus, matches, record,
  maintenanceResult, progressMonitor,
}
