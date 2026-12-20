'use strict'

const { inventory, taskId, fail } = require('./identity')
const { store } = require('./store')
const { parse, MIN_OUTPUT_KIB, MAX_OUTPUT_KIB, DEFAULT_OUTPUT_KIB } = require('./protocol')
const deployment = require('./deployment')
const { workerPrefix, workerCommand } = require('./download')

const COMMANDS = {
  scan: '/opt/komari/patchkit/patchkit scan',
  doctor: '/opt/komari/patchkit/patchkit doctor',
}

function commandFor(run) {
  if (run.action === 'deploy') return workerCommand(run.workerDownloadPrefix)
  const command = COMMANDS[run.action]
  // Runs saved by the previous plugin used the unprefixed command. Preserve
  // their exact identity when polling. Older collectors ignore this variable.
  if (run.maxOutputKiB === undefined) return command
  const size = run.maxOutputKiB
  if (!Number.isInteger(size) || size < MIN_OUTPUT_KIB || size > MAX_OUTPUT_KIB) fail(400, 'INVALID_REQUEST')
  return 'PATCHKIT_MAX_OUTPUT_KIB=' + size + ' ' + command
}

const HOUR = 3600000
const POLL = [2000, 5000, 10000, 15000]
const iso = (t) => (t == null ? null : new Date(t).toISOString())
const active = (e) => ['pending', 'sending', 'waiting'].includes(e.status)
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
  }
}

function engine(server, root, clock) {
  const now = clock || Date.now
  const db = store(root, now)
  const runs = new Map()
  const history = new Map()
  const locks = new Map()
  const cache = new Map()
  const late = new Set()
  let sequence = 0
  let schedule = db.schedules()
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
      }
    }
    return settings
  }

  function nextScan(actor, options) {
    const { intervalHours, jitterMinutes } = options
    const delay = Math.floor(Math.random() * (jitterMinutes * 60000 + 1))
    return { actor, intervalHours, jitterMinutes, next: now() + intervalHours * HOUR + delay }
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
    })
  }
  function finish(run, e, status, error) {
    // Keep a failed commit retryable. A "sending" record must never
    // become pending again if the dispatch may have reached the host.
    const previous = { status: e.status, error: e.error, finished: e.finished }
    Object.assign(e, { status, error: error || null, finished: now() })
    try {
      db.save(run)
    } catch (err) {
      Object.assign(e, previous)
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

  function enqueue(ids, action, actor, source, nodes) {
    if (stopped) fail(503, 'RPC_UNAVAILABLE')
    if (action === 'deploy') {
      if (source !== 'manual') fail(400, 'INVALID_REQUEST')
      if (!settings.workerDownloadPrefix) fail(503, 'DEPLOY_INVALID_PREFIX')
      if (!deployment.digest) fail(503, 'DEPLOY_UNAVAILABLE')
    } else if (action !== 'scan' && action !== 'doctor') fail(400, 'INVALID_REQUEST')
    const created = now()
    // IDs sort by server submission, even when several requests share a millisecond.
    const id = String(Math.max(created * 1000, sequence + 1)).padStart(16, '0')
    const entries = ids.map((uuid) => {
      const node = nodes.get(uuid)
      if (!node) fail(403, 'FORBIDDEN')
      const last = (history.get(uuid) || []).find((x) => x.e.status !== 'skipped')
      const uncertain = last && last.e.status === 'unknown' && last.e.deadline > created
      const error = locks.has(uuid) || uncertain ? 'BUSY' : node.online === false ? 'OFFLINE' : null
      return {
        uuid,
        status: error ? 'skipped' : 'pending',
        error,
        task_id: null,
        finished: error ? created : null,
      }
    })
    const run = { id, action, actor, source, created, entries }
    if (action === 'deploy') {
      run.digest = deployment.digest
      run.workerDownloadPrefix = settings.workerDownloadPrefix
    } else run.maxOutputKiB = settings.policy.maxOutputKiB
    db.save(run)
    index(run)
    db.audit('submitted', { actor, source, action, run_id: id, nodes: ids })
    for (const e of entries) if (e.error) event(run, e, 'skipped')
    return id
  }

  function setSchedule(ids, enabled, actor) {
    if (stopped) fail(503, 'RPC_UNAVAILABLE')
    const updated = Object.assign({}, schedule)
    for (const id of ids) {
      if (!enabled) delete updated[id]
      else if (!updated[id]) updated[id] = nextScan(actor, settings.policy)
    }
    db.saveSchedules(updated)
    schedule = updated
    db.audit(enabled ? 'schedule_enabled' : 'schedule_disabled', { actor, nodes: ids })
  }

  async function scheduleDue() {
    if (!Object.keys(schedule).some((id) => schedule[id].next <= now())) return
    const nodes = await inventory(server, true)
    if (stopped) return
    const due = Object.keys(schedule)
      .filter((id) => schedule[id].next <= now())
      .slice(0, 100)
    if (!due.length) return
    const grouped = new Map()
    for (const id of due) {
      const item = schedule[id]
      if (!nodes.has(id)) {
        db.audit('node_removed', { uuid: id, actor: item.actor })
        delete schedule[id]
        continue
      }
      if (!grouped.has(item.actor)) grouped.set(item.actor, [])
      grouped.get(item.actor).push(id)
      schedule[id] = nextScan(item.actor, settings.policy)
    }
    db.saveSchedules(schedule)
    for (const [actor, ids] of grouped) enqueue(ids, 'scan', actor, 'schedule', nodes)
  }

  async function dispatch(run, e, nodes) {
    if (stopped) return
    if (run.action === 'deploy' && (!deployment.digest || run.digest !== deployment.digest))
      return finish(run, e, 'failed', 'DEPLOY_UNAVAILABLE')
    const node = nodes.get(e.uuid)
    if (!node || node.online === false) return finish(run, e, 'skipped', node ? 'OFFLINE' : 'NODE_REMOVED')
    if (run.source === 'schedule' && !schedule[e.uuid]) return finish(run, e, 'skipped', 'SCHEDULE_DISABLED')
    e.status = 'sending'
    e.started = now()
    e.deadline = e.started + 120000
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
        command: commandFor(run),
        wait_seconds: 0,
      })
    } catch (err) {
      if (err.message === 'No clients connected') return finish(run, e, 'skipped', 'OFFLINE')
      return finish(run, e, 'unknown', 'DISPATCH_FAILED')
    }
    if (!task || !taskId(task.task_id)) return finish(run, e, 'unknown', 'MISSING_TASK_ID')
    e.task_id = task.task_id
    const clients = task.clients == null ? [] : task.clients
    const queued = task.queued_clients == null ? [] : task.queued_clients
    if (
      !Array.isArray(clients) ||
      !Array.isArray(queued) ||
      clients.length + queued.length !== 1 ||
      clients.concat(queued)[0] !== e.uuid
    ) {
      return finish(run, e, 'unknown', 'TASK_MISMATCH')
    }
    e.clients = clients
    e.queued_clients = queued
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
    if (e.pollAt > now()) return
    e.pollAt = now() + POLL[Math.min(++e.attempt, POLL.length - 1)]
    let task
    try {
      task = await server.call('admin:getTaskById', { task_id: e.task_id })
    } catch (_) {
      return
    } // Temporary read failure, never resend.
    if (
      !task ||
      task.task_id !== e.task_id ||
      task.command !== commandFor(run) ||
      !Array.isArray(task.clients) ||
      task.clients.length !== 1 ||
      task.clients[0] !== e.uuid ||
      !Array.isArray(task.results)
    ) {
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
    if (run.action === 'deploy') {
      const result = typeof row.result === 'string' ? row.result.trim() : ''
      if (row.exit_code === 0 && result === 'PATCHKIT-DEPLOY/1 OK ' + run.digest)
        return finish(run, e, 'success')
      if (row.exit_code === -1 && result === 'Remote control is disabled.')
        return finish(run, e, 'failed', 'REMOTE_DISABLED')
      const code = /^PATCHKIT-DEPLOY\/1 (DEPLOY_(UNSUPPORTED|PERMISSION|DOWNLOAD|CHECKSUM|FAILED))$/.exec(result)
      return finish(run, e, 'failed', code && row.exit_code === 1 ? code[1] : 'DEPLOY_FAILED')
    }
    let payload
    try {
      payload = parse(row.result, row.exit_code, run.action, run.maxOutputKiB ?? MIN_OUTPUT_KIB)
    } catch (err) {
      return finish(run, e, 'failed', /^[A-Z_]+$/.test(err.message) ? err.message : 'INVALID_RESULT')
    }
    db.saveSnapshot(e.uuid, run, payload, now())
    cache.delete(e.uuid)
    if (run.action === 'scan') e.counts = payload.counts
    finish(run, e, 'success')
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
      for (const pair of Array.from(locks.values())) {
        if (stopped) return
        if (pair.e.status === 'sending') finish(pair.run, pair.e, 'unknown', 'DISPATCH_UNKNOWN')
        if (pair.e.status === 'waiting') await poll(pair, false)
      }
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
    if (!cache.has(id))
      cache.set(id, {
        latest: summary(db.snapshot(id, 'latest')),
        doctor: summary(db.snapshot(id, 'doctor')),
      })
    const data = cache.get(id)
    const list = history.get(id) || []
    const last = locks.get(id) || list.find((p) => p.e.error !== 'BUSY') || list[0]
    return Object.assign({}, node, data, {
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
    run(id) {
      const run = runs.get(id)
      if (!run) fail(404, 'NOT_FOUND')
      return run.entries.map((e) => entry(run, e))
    },
  }
}
module.exports = { engine, summary }
