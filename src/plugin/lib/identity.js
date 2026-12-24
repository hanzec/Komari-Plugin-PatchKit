'use strict'

const crypto = require('crypto')
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
function uuid(value) {
  return typeof value === 'string' && UUID.test(value)
}
function runId(value) {
  return typeof value === 'string' && /^\d{16}$/.test(value)
}
function taskId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9]{16}$/.test(value)
}

// Normalize a fresh admin:exec response for a task that must target exactly
// the submitting node. Missing queue lists are empty; malformed lists and
// foreign targets are rejected.
function submittedTask(task, id) {
  if (!task || typeof task !== 'object' || Array.isArray(task) || !taskId(task.task_id)) return null
  const clients = task.clients == null ? [] : task.clients
  const queued = task.queued_clients == null ? [] : task.queued_clients
  if (!Array.isArray(clients) || !Array.isArray(queued)) return null
  const targets = clients.concat(queued)
  return targets.length === 1 && targets[0] === id ? { clients, queued } : null
}

// A task read back by ID must still carry the same task ID, target only this
// node and expose a result list before any row is interpreted.
function fetchedTask(task, id, expected) {
  return !!task && typeof task === 'object' && !Array.isArray(task) &&
    task.task_id === expected && Array.isArray(task.clients) &&
    task.clients.length === 1 && task.clients[0] === id && Array.isArray(task.results)
}

function fail(status, error) {
  const err = new Error(error)
  err.httpStatus = status
  throw err
}

function session(req) {
  const p = req.context && req.context.principal
  if (!p || !p.type || p.type === 'anonymous') fail(401, 'UNAUTHORIZED')
  if (
    p.type !== 'user' ||
    p.is_api_key !== false ||
    !uuid(p.user_uuid) ||
    !Array.isArray(p.roles) ||
    p.roles.indexOf('admin') === -1
  )
    fail(403, 'FORBIDDEN')
  return p.user_uuid
}

function protection() {
  const tokens = new Map()
  function issue(user) {
    const old = tokens.get(user)
    if (!old || old.expires <= Date.now()) {
      tokens.set(user, { value: crypto.randomUUID(), expires: Date.now() + 3600000 })
    }
    return tokens.get(user).value
  }
  function check(req, user, origin) {
    const h = req.headers
    // Komari exposes HTTP headers, but Go keeps Request.Host separately.
    // Never use a caller-supplied X-Forwarded-Host as an origin allowlist.
    // With no configured admin origin, the browser's Origin is the site URL;
    // a present Fetch Metadata value must still be same-origin and a Referer,
    // when sent, must belong to the same origin.
    const site = h['sec-fetch-site']
    const siteOrigin = origin || h.origin
    if (
      typeof h.origin !== 'string' ||
      !/^https?:\/\/[a-z0-9.\[\]:-]+$/i.test(h.origin) ||
      (site && site !== 'same-origin') ||
      h.origin !== siteOrigin ||
      (h.referer && (typeof h.referer !== 'string' || !h.referer.startsWith(h.origin + '/')))
    ) {
      fail(403, 'CSRF')
    }
    const token = tokens.get(user)
    if (!token || token.expires <= Date.now() || h['x-patchkit-csrf'] !== token.value) fail(403, 'CSRF')
    if (typeof req.body !== 'string' || req.body.length > 8192) fail(413, 'INVALID_REQUEST')
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(h['content-type'])) fail(415, 'INVALID_REQUEST')
    let body
    try {
      body = JSON.parse(req.body)
    } catch (_) {
      fail(400, 'INVALID_REQUEST')
    }
    if (
      !body ||
      Object.keys(body).length !== 2 ||
      !Array.isArray(body.nodes) ||
      !body.nodes.length ||
      body.nodes.length > 100 ||
      !body.nodes.every(uuid) ||
      new Set(body.nodes).size !== body.nodes.length
    )
      fail(400, 'INVALID_REQUEST')
    return body
  }
  return { issue, check }
}

// 1.7.0 user admins have global scope. Only expose live inventory keys, never
// persist or serialize raw RPC objects (they include client credentials).
async function inventory(server, withStatus) {
  let raw
  let status = {}
  try {
    raw = await server.call('common:getNodes', {})
    if (!raw || Array.isArray(raw) || typeof raw !== 'object') throw new Error()
    if (withStatus) status = (await server.call('common:getNodesLatestStatus', {})) || {}
  } catch (_) {
    fail(503, 'RPC_UNAVAILABLE')
  }
  const nodes = new Map()
  for (const id of Object.keys(raw)) {
    const n = raw[id]
    if (!uuid(id) || !n || n.uuid !== id) continue
    const s = status[id]
    nodes.set(id, {
      uuid: id,
      name: n.name || id,
      group: n.group || '',
      online: s && typeof s.online === 'boolean' ? s.online : null,
    })
  }
  return nodes
}
module.exports = {
  uuid, runId, taskId, submittedTask, fetchedTask, fail, session, protection, inventory,
}
