'use strict'

const { fail, uuid, runId, session, protection, inventory } = require('./identity')
const { summary } = require('./engine')
const PREFIX = '/api/patchkit/v1'

function pageNumber(value, fallback, max) {
  if (value === undefined) return fallback
  if (!/^[1-9]\d{0,5}$/.test(value) || Number(value) > max) fail(400, 'INVALID_REQUEST')
  return Number(value)
}

function rank(node) {
  if (node.last && ['failed', 'unknown', 'timeout'].includes(node.last.status)) return 0
  if (node.stale) return 1
  if (node.latest && node.latest.counts.security_marked) return 2
  return 3
}

function routes(server, service) {
  const csrf = protection()
  function route(method, path, handler) {
    server.route(method, PREFIX + path, async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      try {
        const user = session(req)
        const config = await service.ready()
        const query = req.query || {}
        let body
        if (method === 'POST') {
          body = csrf.check(req, user, config.origin)
          if (
            path === '/scans' ? !['scan', 'doctor'].includes(body.action) : typeof body.enabled !== 'boolean'
          ) {
            fail(400, 'INVALID_REQUEST')
          }
        }
        const nodes = await inventory(server, path === '/nodes' || path === '/scans')
        if (body && !body.nodes.every((id) => nodes.has(id))) fail(403, 'FORBIDDEN')
        // The 1.7 route bridge supplies the URL but not Gin's path parameters.
        const id = req.url.split('?')[0].split('/')[5]
        if (path.includes(':uuid') && (!uuid(id) || !nodes.has(id))) fail(403, 'FORBIDDEN')
        const data = handler({ nodes, user, body, id, query, policy: config.policy })
        res.statusCode = path === '/scans' ? 202 : 200
        res.end(JSON.stringify(data))
      } catch (err) {
        if (!err.httpStatus) console.error('PatchKit: 请求处理异常 ' + path)
        res.statusCode = err.httpStatus || 500
        res.end(JSON.stringify({ error: err.httpStatus ? err.message : 'STORAGE_ERROR' }))
      }
    })
  }

  route('GET', '/nodes', ({ nodes, user, query, policy }) => {
    const list = Array.from(nodes.values())
      .map(service.describe)
      .filter(
        (n) =>
          (query.group == null || n.group === query.group) &&
          (!query.status || (n.last ? n.last.status : 'unchecked') === query.status)
      )
    list.sort((a, b) => rank(a) - rank(b))
    return { nodes: list, csrf: csrf.issue(user), policy }
  })
  route('POST', '/scans', ({ nodes, user, body }) => ({
    run_id: service.enqueue(body.nodes, body.action, user, 'manual', nodes),
  }))
  route('POST', '/schedule', ({ user, body }) => {
    service.setSchedule(body.nodes, body.enabled, user)
    return { ok: true }
  })
  route('GET', '/runs/:id', ({ id, nodes }) => {
    if (!runId(id)) fail(400, 'INVALID_REQUEST')
    const entries = service.run(id).filter((e) => nodes.has(e.uuid))
    if (!entries.length) fail(403, 'FORBIDDEN')
    return { run_id: id, entries }
  })
  route('GET', '/nodes/:uuid/history', ({ id }) => ({ entries: service.history(id) }))
  route('GET', '/nodes/:uuid/packages', ({ id, query }) => {
    if (query.snapshot_id !== undefined && !runId(query.snapshot_id)) fail(400, 'INVALID_REQUEST')
    const filter = query.classification
    if (filter && !['security', 'unknown'].includes(filter)) fail(400, 'INVALID_REQUEST')
    const page = pageNumber(query.page, 1, 10000)
    const limit = pageNumber(query.limit, 25, 100)
    const snap = service.packages(id, query.snapshot_id)
    const rows = snap.payload.packages.filter((p) => !filter || p.classification === filter)
    return {
      snapshot: summary(snap),
      total: rows.length,
      packages: rows.slice((page - 1) * limit, page * limit),
    }
  })
}
module.exports = { routes }
