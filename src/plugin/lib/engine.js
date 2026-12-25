'use strict'

const crypto = require('crypto')
const { inventory, taskId, submittedTask, fetchedTask, fail } = require('./identity')
const { store } = require('./store')
const { parse } = require('./protocol')
const { MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, DEFAULT_OUTPUT_KIB } = require('./catalog')
const deployment = require('./deployment')
const { workerPrefix, workerCommand } = require('./download')
const { workerStatus, workerResult } = require('./worker')
const { permissionCommand, permissionResult, permissionReport, disabledPermissions, resolveWorker } = require('./permissions')
const { serviceCommand, splitServices } = require('./services')
const apt = require('./maintenance')

const LEGACY_COMMANDS = {
  scan: '/opt/komari/patchkit/patchkit scan',
  doctor: '/opt/komari/patchkit/patchkit doctor',
  version: '/opt/komari/patchkit/patchkit --version',
}

// Group nodes by the administrator who owns their schedule so each actor gets
// one batch per tick, in the order the scheduler collected them.
function groupByActor(items) {
  const grouped = new Map()
  for (const { actor, id } of items) {
    if (!grouped.has(actor)) grouped.set(actor, [])
    grouped.get(actor).push(id)
  }
  return grouped
}

function commandFor(run, e) {
  if (run.action === 'maintenance') return apt.maintenanceCommand(run)
  if (run.action === 'deploy') return workerCommand(run.workerDownloadPrefix)
  if (run.action === 'upgrade') return workerCommand(run.workerDownloadPrefix, e.worker_from)
  if (run.action === 'version') return resolveWorker + '\n"$worker" --version'
  if (run.action === 'permissions') return permissionCommand
  // Jobs predating the probes used a fixed path and no saved command hash.
  if (run.maxOutputKiB === undefined) return LEGACY_COMMANDS[run.action]
  const size = run.maxOutputKiB
  if (!Number.isInteger(size) || size < MIN_OUTPUT_KIB || size > MAX_OUTPUT_KIB) fail(400, 'INVALID_REQUEST')
  const limit = 'PATCHKIT_MAX_OUTPUT_KIB=' + size + ' '
  if (!run.checkPermissions && !run.checkServices) return limit + LEGACY_COMMANDS[run.action]
  const probe = run.checkPermissions ? permissionCommand : serviceCommand
  return probe + '\n' + resolveWorker + '\n' + limit + (run.action === 'scan' ? '"$worker" scan' : '"$worker" doctor')
}

const HOUR = 3600000
// Fixed valid UUID used as the actor for automatically enrolled schedules.
// Explicit schedule enable/disable calls reassign ownership to the admin.
const AUTO_ACTOR = '00000000-0000-4000-8000-000000000000'
const AUTO_RECONCILE_MS = 30000
const POLL = [2000, 5000, 10000, 15000]
const iso = (t) => (t == null ? null : new Date(t).toISOString())
const active = (e) => ['pending', 'sending', 'waiting'].includes(e.status)
const writesWorker = (action) => action === 'deploy' || action === 'upgrade'
const commandHash = command => crypto.createHash('sha256').update(command).digest('hex')
function matchesCommand(run, e, command) {
  // A plugin upgrade can change the template while a task is already on the Agent.
  // Only use stored hashes for comparison, never execute text read from storage.
  if (typeof command !== 'string') return false
  if (e.command_hash) return commandHash(command) === e.command_hash
  if (run.action === 'version') return command === LEGACY_COMMANDS.version
  if (run.action === 'upgrade' && run.worker_target !== deployment.version) return false
  return command === commandFor(run, e)
}
function policy(config) {
  const bounded = (key, fallback, min, max) => {
    const value = config[key]
    if (value === undefined) return fallback
    if (Number.isInteger(value) && value >= min && value <= max) return value
    console.warn('PatchKit: 配置项 ' + key + ' 超出范围，使用默认值 ' + fallback)
    return fallback
  }
  return {
    intervalHours: bounded('intervalHours', 6, 1, 168),
    jitterMinutes: bounded('jitterMinutes', 15, 0, 60),
    concurrency: bounded('concurrency', 5, 1, 5),
    maxOutputKiB: bounded('maxOutputKiB', DEFAULT_OUTPUT_KIB, MIN_OUTPUT_KIB, MAX_OUTPUT_KIB),
    staleHours: bounded('staleHours', 12, 1, 720),
    historyDays: bounded('historyDays', 30, 1, 365),
    auditDays: bounded('auditDays', 90, 1, 365),
  }
}

function summary(snap) {
  if (!snap) return null
  const data = Object.assign({}, snap.payload, { received_at: iso(snap.received), snapshot_id: snap.id })
  delete data.packages
  return data
}

function servicesFor(e) {
  return e?.restart_services && e.finished != null ? { ...e.restart_services, checked_at: iso(e.finished) } : null
}

function permissionsFor(e) {
  // Older runs and actions without a probe can still carry an explicit Agent refusal.
  const data = e.error === 'REMOTE_DISABLED' ? disabledPermissions : e.permissions
  return data && e.finished != null ? permissionReport(data, iso(e.finished)) : null
}

function latestPermissions(list) {
  let executed = false
  for (const { e } of list) {
    const report = permissionsFor(e)
    if (report) return executed && report.remote === 'disabled' ? null : report
    // A later command that actually ran supersedes a refusal. Neither an
    // offline node nor a timeout tells us whether remote execution is enabled.
    if (e.remoteExecuted || e.status === 'success' || e.worker_version) executed = true
  }
  return null
}

function entry(run, e) {
  return {
    uuid: e.uuid,
    run_id: run.id,
    source: run.source,
    action: run.action,
    status: e.status,
    error: e.error,
    task_id: e.task_id,
    created_at: iso(run.created),
    started_at: iso(e.started),
    finished_at: iso(e.finished),
    counts: e.counts || null,
    snapshot_id: e.status === 'success' && run.action === 'scan' ? run.id : null,
    worker_from: e.worker_from || null,
    worker_target: run.worker_target || null,
    worker_version: e.worker_version || null,
    ...(e.agent_uid !== undefined ? { agent_uid: e.agent_uid } : {}),
    ...(e.deployment_step ? { deployment_step: e.deployment_step } : {}),
    ...(e.deployment_log ? { deployment_log: e.deployment_log } : {}),
    ...(e.setup_required ? { setup_required: true } : {}),
    permissions: permissionsFor(e),
    restart_services: servicesFor(e),
    ...(run.action === 'maintenance' ? {
      operation: run.maintenance.operation, package: run.maintenance.package || null, maintenance: e.maintenance || null,
    } : {}),
  }
}

function engine(server, root, clock) {
  const now = clock || Date.now
  const db = store(root, now)
  const sample = apt.progressMonitor(server, now)
  const runs = new Map()
  const history = new Map()
  const locks = new Map()
  const cache = new Map()
  const workers = new Map()
  const late = new Set()
  let sequence = 0
  let schedule = db.schedules()
  let autoDisabled = new Set(db.scheduleDisabled())
  let lastAutoCheck = 0
  let stopped = false
  let ticking = false
  let cleanupAt = 0
  let settings

  // Komari reloads this instance after saving its managed configuration.
  // Never schedule using defaults while that configuration is still loading.
  async function ready() {
    if (settings) return settings
    const config = await server.getConfig()
    if (stopped) fail(503, 'RPC_UNAVAILABLE')
    if (!settings) {
      const next = policy(config)
      const updated = {}
      let changed = false
      for (const id of Object.keys(schedule)) {
        const item = schedule[id]
        if (item.intervalHours !== next.intervalHours || item.jitterMinutes !== next.jitterMinutes) {
          updated[id] = nextScan(item.actor, next)
          changed = true
        } else updated[id] = item
      }
      if (changed) db.saveSchedules(updated)
      schedule = updated
      const prefix = workerPrefix(config.workerDownloadPrefix)
      settings = {
        policy: next,
        origin: config.origin,
        workerDownloadPrefix: prefix,
        workerDownloadUrl: prefix === null ? null : prefix + deployment.assetPath,
        workerTargetVersion: deployment.version,
        workerUpgradeAvailable: !!(prefix && deployment.digest && deployment.upgradeCommand),
      }
    }
    return settings
  }

  function nextScan(actor, options) {
    const { intervalHours, jitterMinutes } = options
    const delay = Math.floor(Math.random() * (jitterMinutes * 60000 + 1))
    return { actor, intervalHours, jitterMinutes, next: now() + intervalHours * HOUR + delay }
  }

  function snapshots(id) {
    if (!cache.has(id)) cache.set(id, {
      latest: summary(db.snapshot(id, 'latest')),
      doctor: summary(db.snapshot(id, 'doctor')),
    })
    return cache.get(id)
  }
  function worker(id) {
    if (!workers.has(id)) {
      let data = db.worker(id)
      if (!data) {
        // Before version management the most recent query was the only evidence.
        const { latest, doctor } = snapshots(id)
        const snap = !doctor || (latest && latest.snapshot_id > doctor.snapshot_id) ? latest : doctor
        data = { version: snap ? snap.collector_version : null,
          checked: snap ? Date.parse(snap.received_at) : null, blocked: null }
      }
      workers.set(id, data)
    }
    return workers.get(id)
  }
  function recordWorker(run, e) {
    if (e.status === 'skipped' && !e.setup_required) return
    const uncertain = e.status === 'timeout' || e.status === 'unknown'
    // A script failure with bounded diagnostics did not necessarily replace or
    // remove the existing binary; keep its last confirmed version instead of
    // resetting the node to "unknown" and asking for a reinstall.
    const diagnosed = Array.isArray(e.deployment_log) && e.deployment_log.length > 0
    const versionFailed = run.action === 'version' && e.status === 'failed' && e.error !== 'REMOTE_DISABLED'
    const lost = e.error === 'WORKER_CHANGED' || e.error === 'UPGRADE_ROLLBACK_FAILED' ||
      (!diagnosed && (e.error === 'START_FAILED' || versionFailed)) ||
      (writesWorker(run.action) && (uncertain ||
        (!diagnosed && ['DEPLOY_FAILED', 'TASK_MISMATCH', 'DUPLICATE_RESULT', 'INVALID_RESULT'].includes(e.error))))
    if (!e.worker_version && !lost && run.action !== 'upgrade') return
    const data = { ...worker(e.uuid) }
    if (e.worker_version || lost) {
      data.version = e.worker_version || null
      data.checked = e.finished
    }
    // An ambiguous dispatch or a rollback must never start an unattended retry loop.
    if (run.action === 'upgrade' && e.status !== 'success') data.blocked = run.worker_target
    if (e.status === 'success' && data.blocked &&
      ['current', 'newer'].includes(workerStatus(e.worker_version, data.blocked))) data.blocked = null
    db.saveWorker(e.uuid, data)
    workers.set(e.uuid, data)
  }

  function index(run) {
    runs.set(run.id, run)
    sequence = Math.max(sequence, Number(run.id))
    for (const e of run.entries) {
      const pair = { run, e }
      if (!history.has(e.uuid)) history.set(e.uuid, [])
      history.get(e.uuid).unshift(pair)
      if (active(e)) locks.set(e.uuid, pair)
      if (e.status === 'timeout' && e.task_id && !e.late && e.deadline + 300000 > now()) late.add(pair)
    }
  }
  function event(run, e, type) {
    db.audit(type, {
      run_id: run.id,
      actor: run.actor,
      source: run.source,
      action: run.action,
      uuid: e.uuid,
      task_id: e.task_id,
      error: e.error,
      worker_from: e.worker_from,
      worker_target: run.worker_target,
      worker_version: e.worker_version,
      setup_required: e.setup_required,
      agent_uid: e.agent_uid,
      deployment_step: e.deployment_step,
      operation: run.maintenance?.operation,
      package: run.maintenance?.package,
    })
  }
  function finish(run, e, status, error, setupRequired = false) {
    // Keep a failed commit retryable. A "sending" record must never
    // become pending again if the dispatch may have reached the host.
    const previous = { status: e.status, error: e.error, finished: e.finished }
    Object.assign(e, { status, error: error || null, finished: now() })
    if (setupRequired) e.setup_required = true
    try {
      recordWorker(run, e)
      db.save(run)
    } catch (err) {
      Object.assign(e, previous)
      if (setupRequired) delete e.setup_required
      delete e.agent_uid
      delete e.deployment_step
      delete e.deployment_log
      throw err
    }
    const lock = locks.get(e.uuid)
    if (lock && lock.run === run) {
      if (status === 'timeout' && e.task_id) {
        e.pollAt = now() + 15000
        late.add(lock)
      }
      locks.delete(e.uuid)
    }
    event(run, e, status)
  }
  for (const run of db.runs()) {
    index(run)
    for (const e of run.entries) {
      if (e.status === 'sending') finish(run, e, 'unknown', 'DISPATCH_UNKNOWN')
    }
  }

  function maintenanceError(node, request) {
    if (!node || node.online !== true) return 'OFFLINE'
    if (workerStatus(worker(node.uuid).version) !== 'current') return 'WORKER_MISMATCH'
    const p = latestPermissions(history.get(node.uuid) || [])
    if (p?.remote === 'disabled') return 'REMOTE_DISABLED'
    // DNF/DNF5 nodes are supported. Only an explicit probe result saying no
    // supported package manager is present blocks maintenance up front; the
    // inline permission check in the task reports missing permissions later.
    if (request.operation !== 'status' && (p?.apt_update === 'no_apt' || p?.error === 'APT_MISSING'))
      return 'APT_UNSUPPORTED'
    return null
  }

  function enqueue(ids, action, actor, source, nodes, maintenance) {
    if (stopped) fail(503, 'RPC_UNAVAILABLE')
    if (action === 'maintenance') {
      if (source !== 'manual' || ids.length !== 1 || !apt.validRequest(maintenance)) fail(400, 'INVALID_REQUEST')
    } else if (writesWorker(action)) {
      if (source !== 'manual' && !(action === 'upgrade' && source === 'schedule'))
        fail(400, 'INVALID_REQUEST')
      if (!settings.workerDownloadPrefix) fail(503, 'DEPLOY_INVALID_PREFIX')
      if (!settings.workerUpgradeAvailable) fail(503, 'DEPLOY_UNAVAILABLE')
    } else if (action === 'doctor') {
      if (!['manual', 'auto'].includes(source)) fail(400, 'INVALID_REQUEST')
    } else if (action === 'version' || action === 'permissions') {
      if (source !== 'manual') fail(400, 'INVALID_REQUEST')
    } else if (action !== 'scan') fail(400, 'INVALID_REQUEST')
    const created = now()
    // IDs sort by server submission, even when several requests share a millisecond.
    const id = String(Math.max(created * 1000, sequence + 1)).padStart(16, '0')
    const entries = ids.map((uuid) => {
      const node = nodes.get(uuid)
      if (!node) fail(403, 'FORBIDDEN')
      const last = (history.get(uuid) || []).find((x) => x.e.status !== 'skipped')
      const uncertain = last && last.e.status === 'unknown' && last.e.deadline > created
      let error = locks.has(uuid) || uncertain ? 'BUSY' : node.online === false ? 'OFFLINE' : null
      if (!error && action === 'maintenance') error = maintenanceError(node, maintenance)
      const from = writesWorker(action) ? worker(uuid).version : undefined
      if (!error && action === 'upgrade') {
        const state = workerStatus(from)
        if (state !== 'outdated') error = 'WORKER_' + state.toUpperCase()
      }
      return {
        uuid,
        worker_from: from,
        status: error ? 'skipped' : 'pending',
        error,
        task_id: null,
        finished: error ? created : null,
      }
    })
    const run = { id, action, actor, source, created, entries }
    if (action === 'maintenance') {
      run.maintenance = { ...maintenance }
      if (!entries[0].error) entries[0].command_hash = commandHash(commandFor(run, entries[0]))
    } else if (writesWorker(action)) {
      run.digest = deployment.digest
      run.worker_target = deployment.version
      run.workerDownloadPrefix = settings.workerDownloadPrefix
      for (const e of entries) {
        if (e.status === 'pending') e.command_hash = commandHash(commandFor(run, e))
      }
    } else if (action === 'scan' || action === 'doctor') {
      run.maxOutputKiB = settings.policy.maxOutputKiB
      // Older pending or in-flight tasks keep their original command shape.
      if (action === 'doctor') run.checkPermissions = true
      if (action === 'scan') run.checkServices = true
    }
    db.save(run)
    index(run)
    db.audit('submitted', { actor, source, action, run_id: id, nodes: ids,
      operation: maintenance?.operation, package: maintenance?.package })
    for (const e of entries) if (e.error) event(run, e, 'skipped')
    return id
  }

  function setSchedule(ids, enabled, actor) {
    if (stopped) fail(503, 'RPC_UNAVAILABLE')
    const updated = Object.assign({}, schedule)
    for (const id of ids) {
      if (!enabled) {
        delete updated[id]
        autoDisabled.add(id)
      } else {
        autoDisabled.delete(id)
        if (!updated[id]) updated[id] = nextScan(actor, settings.policy)
        else updated[id] = Object.assign({}, updated[id], { actor })
      }
    }
    db.saveSchedules(updated)
    db.saveScheduleDisabled([...autoDisabled])
    schedule = updated
    db.audit(enabled ? 'schedule_enabled' : 'schedule_disabled', { actor, nodes: ids })
  }

  // Scheduled scanning is on by default for every node, including existing
  // nodes without a confirmed Worker version, unless an administrator
  // explicitly disabled that node. Explicit opt-out survives reloads.
  function autoSchedule(id) {
    if (!settings || schedule[id] || autoDisabled.has(id)) return false
    schedule[id] = nextScan(AUTO_ACTOR, settings.policy)
    db.saveSchedules(schedule)
    return true
  }

  async function scheduleDue() {
    const dueNow = Object.keys(schedule).some((id) => schedule[id].next <= now())
    if (!dueNow && now() - lastAutoCheck < AUTO_RECONCILE_MS) return
    const nodes = await inventory(server, true)
    if (stopped) return
    lastAutoCheck = now()
    let autoChanged = false
    for (const id of nodes.keys()) {
      if (autoSchedule(id)) autoChanged = true
    }
    for (const id of [...autoDisabled]) {
      if (!nodes.has(id)) {
        autoDisabled.delete(id)
        autoChanged = true
      }
    }
    if (autoChanged) db.saveScheduleDisabled([...autoDisabled])
    const due = Object.keys(schedule)
      .filter((id) => schedule[id].next <= now())
      .slice(0, 100)
    if (!due.length) return
    const pending = []
    for (const id of due) {
      const item = schedule[id]
      if (!nodes.has(id)) {
        db.audit('node_removed', { uuid: id, actor: item.actor })
        delete schedule[id]
        continue
      }
      pending.push({ id, actor: item.actor })
      schedule[id] = nextScan(item.actor, settings.policy)
    }
    db.saveSchedules(schedule)
    for (const [actor, ids] of groupByActor(pending)) enqueue(ids, 'scan', actor, 'schedule', nodes)
  }

  // When the latest scan for a node failed, run one doctor to collect the
  // cause. A doctor newer than that scan (manual or automatic) suppresses the
  // retry, so one failed scan produces at most one diagnostic run.
  const scanDiagnosisSkipped = new Set([
    'REMOTE_DISABLED', 'START_FAILED', 'WORKER_MISMATCH', 'WORKER_UNKNOWN', 'WORKER_CHANGED',
    'TASK_MISMATCH', 'DUPLICATE_RESULT', 'DISPATCH_UNKNOWN', 'OUTPUT_TOO_LARGE',
    'SCHEDULE_DISABLED', 'TIMEOUT', 'SERVER_TIMEOUT', 'UNKNOWN', 'OFFLINE', 'BUSY',
  ])
  function pendingDiagnoses() {
    const result = []
    for (const [id, list] of history) {
      const scan = list.find((p) => p.run.action === 'scan')
      if (!scan || scan.e.status !== 'failed' || !scan.e.error || scanDiagnosisSkipped.has(scan.e.error)) continue
      const doctor = list.find((p) => p.run.action === 'doctor')
      if (doctor && doctor.run.id > scan.run.id) continue
      result.push({ id, actor: scan.run.actor })
    }
    return result
  }

  async function autoDiagnose() {
    const candidates = pendingDiagnoses()
    if (!candidates.length) return
    let nodes
    try {
      nodes = await inventory(server, true)
    } catch (_) {
      return
    }
    if (stopped) return
    const eligible = candidates.filter(({ id }) => nodes.get(id)?.online === true && !locks.has(id))
    if (!eligible.length) return
    for (const [actor, ids] of groupByActor(eligible)) enqueue(ids, 'doctor', actor, 'auto', nodes)
  }

  function autoEligible(id, actor, reported) {
    if (!settings.workerUpgradeAvailable) return false
    const scheduled = schedule[id]
    if (!scheduled || scheduled.actor !== actor) return false
    const state = worker(id)
    const version = reported === undefined ? state.version : reported
    return state.blocked !== deployment.version && workerStatus(version) === 'outdated'
  }

  async function scheduleUpgrades(completed) {
    if (!completed.length) return
    const nodes = await inventory(server, true)
    if (stopped) return
    const eligible = []
    for (const { run, e } of completed) {
      const node = nodes.get(e.uuid)
      if (!node || node.online !== true || !autoEligible(e.uuid, run.actor)) continue
      eligible.push({ id: e.uuid, actor: run.actor })
    }
    for (const [actor, ids] of groupByActor(eligible)) enqueue(ids, 'upgrade', actor, 'schedule', nodes)
  }

  // A successful unattended upgrade changed the Worker binary. Run one
  // read-only scan so the node summary, package evidence and snapshot come
  // from the new binary instead of waiting for the next scheduled interval.
  async function autoRefreshWorkers(refreshes) {
    if (!refreshes.length) return
    let nodes
    try {
      nodes = await inventory(server, true)
    } catch (_) {
      return
    }
    if (stopped) return
    const eligible = refreshes.filter(({ id }) => nodes.get(id)?.online === true && !locks.has(id))
    if (!eligible.length) return
    for (const [actor, ids] of groupByActor(eligible)) enqueue(ids, 'scan', actor, 'auto', nodes)
  }

  async function dispatch(run, e, nodes) {
    if (stopped) return
    if (writesWorker(run.action) && (!deployment.digest || run.digest !== deployment.digest ||
      (run.worker_target && run.worker_target !== deployment.version)))
      return finish(run, e, 'failed', 'DEPLOY_UNAVAILABLE')
    const node = nodes.get(e.uuid)
    if (!node || node.online === false) return finish(run, e, 'skipped', node ? 'OFFLINE' : 'NODE_REMOVED')
    if (run.source === 'schedule' && !schedule[e.uuid]) return finish(run, e, 'skipped', 'SCHEDULE_DISABLED')
    if (run.action === 'maintenance') {
      const error = maintenanceError(node, run.maintenance)
      if (error) return finish(run, e, 'skipped', error)
      if (run.maintenance.operation !== 'status' && now() - run.created > 180000)
        return finish(run, e, 'skipped', 'APT_REQUEST_EXPIRED')
    }
    if (run.action === 'upgrade') {
      if (e.worker_from !== worker(e.uuid).version) return finish(run, e, 'skipped', 'WORKER_CHANGED')
      if (run.source === 'schedule' && (node.online !== true || !autoEligible(e.uuid, run.actor)))
        return finish(run, e, 'skipped', 'AUTO_UPGRADE_DISABLED')
    }
    const command = commandFor(run, e)
    if (e.command_hash && !matchesCommand(run, e, command))
      return finish(run, e, 'failed', run.action === 'maintenance' ? 'TASK_MISMATCH' : 'DEPLOY_UNAVAILABLE')
    if (run.checkPermissions || run.checkServices || run.action === 'permissions' || run.action === 'version')
      e.command_hash = commandHash(command)
    e.status = 'sending'
    e.started = now()
    // Upgrade includes both downloads (15 + 75 s), bounded version probes and a 90 s doctor.
    e.deadline = e.started + (run.action === 'maintenance' ? HOUR : run.action === 'upgrade' ? 230000 : 120000)
    try {
      db.save(run)
    } catch (err) {
      e.status = 'pending'
      throw err
    }
    let task
    try {
      task = await server.call('admin:exec', {
        clients: [e.uuid],
        command,
        wait_seconds: 0,
      })
    } catch (err) {
      if (err.message === 'No clients connected') return finish(run, e, 'skipped', 'OFFLINE')
      return finish(run, e, 'unknown', 'DISPATCH_FAILED')
    }
    if (!task || !taskId(task.task_id)) return finish(run, e, 'unknown', 'MISSING_TASK_ID')
    e.task_id = task.task_id
    const targets = submittedTask(task, e.uuid)
    if (!targets) return finish(run, e, 'unknown', 'TASK_MISMATCH')
    e.clients = targets.clients
    e.queued_clients = targets.queued
    e.status = 'waiting'
    e.attempt = 0
    e.pollAt = now() + POLL[0]
    db.save(run)
    event(run, e, 'waiting')
  }

  async function poll(pair, expired) {
    const { run, e } = pair
    if (expired && e.deadline + 300000 < now()) {
      late.delete(pair)
      return
    }
    if (!expired && now() >= e.deadline) return finish(run, e, 'timeout', 'SERVER_TIMEOUT')
    // A read-only status request can attach to a locally initiated operation.
    // Its first native task is already complete once we have a snapshot.
    if (!expired && run.action === 'maintenance' && run.maintenance.operation === 'status' && e.maintenance)
      return
    if (e.pollAt > now()) return
    e.pollAt = now() + (run.action === 'maintenance' && !expired
      ? 3000 : POLL[Math.min(++e.attempt, POLL.length - 1)])
    let task
    try {
      task = await server.call('admin:getTaskById', { task_id: e.task_id })
    } catch (_) {
      return
    } // Temporary read failure, never resend.
    if (!fetchedTask(task, e.uuid, e.task_id) || !matchesCommand(run, e, task.command)) {
      if (!expired) finish(run, e, 'failed', 'TASK_MISMATCH')
      return
    }
    if (!expired && now() >= e.deadline) {
      finish(run, e, 'timeout', 'SERVER_TIMEOUT')
      expired = true
    }
    const rows = task.results.filter((r) => r && r.client === e.uuid)
    if (rows.length > 1 && !expired) return finish(run, e, 'failed', 'DUPLICATE_RESULT')
    if (!rows.length || rows.some((r) => r.exit_code == null || r.finished_at == null)) return
    if (expired) {
      e.late = true
      late.delete(pair)
      event(run, e, 'late_result')
      db.save(run)
      return
    }
    const row = rows[0]
    if (typeof row.finished_at !== 'string' || !Number.isFinite(Date.parse(row.finished_at))) {
      return finish(run, e, 'failed', 'INVALID_RESULT')
    }
    // Even a failed scan or installation can prove that the Agent ran the command.
    // The Agent uses -1 when it refuses the task or cannot start the shell.
    if (Number.isInteger(row.exit_code) && row.exit_code >= 0 && row.exit_code <= 255 && typeof row.result === 'string')
      e.remoteExecuted = true
    if (run.action === 'maintenance') {
      const error = apt.maintenanceResult(run, e, row)
      if (!error && run.maintenance.operation === 'status' && e.maintenance.status === 'running')
        return db.save(run)
      return finish(run, e, error ? 'failed' : 'success', error)
    }
    if (run.action === 'permissions') {
      e.permissions = permissionResult(row).permissions
      const { error } = permissionReport(e.permissions, iso(now()))
      return finish(run, e, error ? 'failed' : 'success', error)
    }
    if (writesWorker(run.action) || run.action === 'version') {
      const result = workerResult(run, e, row)
      if (result.agent_uid !== undefined) e.agent_uid = result.agent_uid
      if (result.deployment_step) e.deployment_step = result.deployment_step
      if (result.deployment_log) e.deployment_log = result.deployment_log
      // Legacy in-flight tasks only; new deployments no longer request setup.
      if (result.setup_required) return finish(run, e, 'skipped', null, true)
      if (result.version) e.worker_version = result.version
      return finish(run, e, result.error ? 'failed' : 'success', result.error)
    }
    let output = row.result
    if (run.checkServices && e.remoteExecuted) {
      const result = splitServices(output)
      output = result.output
      e.restart_services = result.report
    }
    if (run.checkPermissions) {
      // The first line belongs to the shell probe. The exit code belongs to
      // the Worker. Keep the two results independent, including on failure.
      const end = typeof output === 'string' ? output.slice(0, 128).indexOf('\n') : -1
      const probe = permissionResult({ result: end < 0 ? '' : output.slice(0, end + 1), exit_code: 0 })
      e.permissions = probe.permissions
      if (!probe.error) output = output.slice(end + 1)
    }
    let payload
    try {
      payload = parse(output, row.exit_code, run.action, run.maxOutputKiB ?? MIN_OUTPUT_KIB)
    } catch (err) {
      return finish(run, e, 'failed', /^[A-Z_]+$/.test(err.message) ? err.message : 'INVALID_RESULT')
    }
    db.saveSnapshot(e.uuid, run, payload, now())
    cache.delete(e.uuid)
    e.worker_version = payload.collector_version
    if (run.action === 'scan') e.counts = payload.counts
    finish(run, e, 'success')
  }

  async function sampleMaintenance(run, e, online) {
    const reading = run.maintenance.operation === 'status'
    if (reading && !e.maintenance) return
    let row
    try {
      row = await sample(run, e, online)
    } catch (_) {
      // A progress RPC failure must not retry or abort the parent command.
      return
    }
    if (!row || stopped) return
    if (reading) {
      const error = apt.maintenanceResult(run, e, row)
      if (error || e.maintenance.status !== 'running') return finish(run, e, error ? 'failed' : 'success', error)
      return db.save(run)
    }
    if (row.exit_code !== 0) return
    const snapshot = apt.parseStatus(row)
    if (!snapshot || !apt.matches(run, e, snapshot.data) ||
        (e.maintenance && snapshot.data.updated_at < e.maintenance.updated_at)) return
    if (apt.record(e, snapshot)) db.save(run)
  }

  async function prune() {
    const config = settings.policy
    const cutoff = now() - config.historyDays * 24 * HOUR
    for (const [id, run] of runs) {
      if (run.created >= cutoff || run.entries.some(active)) continue
      db.remove(run)
      runs.delete(id)
      for (const e of run.entries) {
        history.set(
          e.uuid,
          history.get(e.uuid).filter((x) => x.run !== run)
        )
      }
    }
    db.pruneAudit(iso(now() - config.auditDays * 24 * HOUR).slice(0, 10))
    cleanupAt = now() + HOUR
  }
  async function tick() {
    if (stopped || ticking) return
    ticking = true
    try {
      await ready()
      for (const pair of Array.from(late)
        .filter((p) => p.e.pollAt <= now())
        .slice(0, 5))
        await poll(pair, true)
      const completed = []
      const refreshed = []
      let live
      const online = async (id) => {
        if (!live) live = await inventory(server, true)
        return !stopped && live.get(id)?.online === true
      }
      for (const pair of Array.from(locks.values())) {
        if (stopped) return
        try {
          if (pair.e.status === 'sending') finish(pair.run, pair.e, 'unknown', 'DISPATCH_UNKNOWN')
          if (pair.e.status === 'waiting') await poll(pair, false)
          const { run, e } = pair
          if (run.action === 'maintenance' && e.status === 'waiting' && !stopped)
            await sampleMaintenance(run, e, online)
          // Only unattended upgrades need an immediate refresh; manual deploys
          // and upgrades keep their existing flow so the operator can inspect
          // the result without an extra task racing the next action.
          if (run.action === 'upgrade' && run.source === 'schedule' && e.status === 'success')
            refreshed.push({ id: e.uuid, actor: run.actor })
          if (run.action === 'scan' && run.source === 'schedule' && e.status === 'success' &&
            e.worker_version && e.worker_version !== deployment.version &&
            autoEligible(e.uuid, run.actor, e.worker_version)) completed.push(pair)
        } catch (err) {
          // Keep polling other nodes when one record or RPC fails.
          console.error('PatchKit: 节点任务状态刷新失败')
        }
      }
      await scheduleUpgrades(completed)
      await autoRefreshWorkers(refreshed)
      await autoDiagnose()
      await scheduleDue()
      const all = Array.from(locks.values())
      const room = settings.policy.concurrency - all.filter((x) => x.e.status !== 'pending').length
      const pending = all.filter((x) => x.e.status === 'pending').slice(0, Math.max(room, 0))
      if (!stopped && pending.length) {
        let nodes
        try {
          nodes = await inventory(server, true)
        } catch (_) {
          for (const pair of pending) finish(pair.run, pair.e, 'failed', 'RPC_UNAVAILABLE')
          return
        }
        const first = new Set(
          pending.filter((p) => !p.run.entries.some((e) => e.started != null)).map((p) => p.run.id)
        )
        const dispatched = new Set()
        for (const pair of pending) {
          if (first.has(pair.run.id) && dispatched.has(pair.run.id)) continue
          await dispatch(pair.run, pair.e, nodes)
          dispatched.add(pair.run.id)
        }
      }
      if (!stopped && now() >= cleanupAt) await prune()
    } finally {
      ticking = false
    }
  }

  function describe(node) {
    const id = node.uuid
    autoSchedule(id)
    const data = snapshots(id)
    const current = worker(id)
    const list = history.get(id) || []
    const last = locks.get(id) || list.find((p) => p.e.error !== 'BUSY') || list[0]
    return Object.assign({}, node, data, {
      permissions: latestPermissions(list),
      restart_services: servicesFor(list.find(p => p.e.restart_services && p.e.finished != null)?.e),
      worker: {
        version: current.version,
        status: workerStatus(current.version),
        checked_at: iso(current.checked),
        auto_blocked: current.blocked === deployment.version,
      },
      scheduled: !!schedule[id],
      next_at: iso(schedule[id] && schedule[id].next),
      stale: !!data.latest && now() - Date.parse(data.latest.received_at) > settings.policy.staleHours * HOUR,
      last: last ? entry(last.run, last.e) : null,
    })
  }
  function packages(id, key) {
    const snap = db.snapshot(id, key || 'latest')
    if (!snap && key) {
      const latest = db.snapshot(id, 'latest')
      if (latest && latest.id === key) return latest
    }
    if (!snap) fail(404, 'NOT_FOUND')
    return snap
  }
  return {
    ready,
    enqueue,
    setSchedule,
    tick,
    describe,
    packages,
    stop() {
      stopped = true
    },
    history(id) {
      return (history.get(id) || []).map((p) => entry(p.run, p.e))
    },
    logs(uuid, id) {
      const run = runs.get(id)
      const e = run?.entries.find((item) => item.uuid === uuid)
      if (!e || run.action !== 'maintenance') fail(404, 'NOT_FOUND')
      return { run_id: id, events: e.events || [], truncated: e.truncated === true }
    },
    run(id) {
      const run = runs.get(id)
      if (!run) fail(404, 'NOT_FOUND')
      return run.entries.map((e) => entry(run, e))
    },
  }
}
module.exports = { engine, summary, groupByActor }
