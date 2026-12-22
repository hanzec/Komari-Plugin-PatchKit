import { fail, uuid, runId, session, protection, inventory } from './identity'
import { summary } from './engine'
import { validRequest } from './maintenance'
import type { ApiError, Endpoints, MaintenanceRequest, NodeSummary, Policy, ScanSummary } from './contracts'
import type { HostRequest, Inventory, KomariServer, Service } from './host'

const PREFIX = '/api/patchkit/v1'

// identity.check validates the node list, CSRF token and JSON shape. Each POST
// endpoint still has to narrow the remaining field before dispatch.
interface RawRequest {
  id: string
  query: NonNullable<HostRequest['query']>
  body?: { nodes: string[]; action?: unknown; enabled?: unknown; confirmed?: unknown; maintenance?: unknown }
}

interface Context {
  nodes: Inventory
  user: string
  policy: Policy
  workerDownloadUrl: string | null
  workerTargetVersion: string
  workerUpgradeAvailable: boolean
}

function valid(condition: boolean): asserts condition {
  if (!condition) fail(400, 'INVALID_REQUEST')
}

function pageNumber(value: string | undefined, fallback: number, max: number): number {
  if (value === undefined) return fallback
  valid(/^[1-9]\d{0,5}$/.test(value) && Number(value) <= max)
  return Number(value)
}

function rank(node: NodeSummary): number {
  if (node.permissions?.remote === 'disabled') return 4
  if (node.permissions?.error) return 0
  if (node.last && ['failed', 'unknown', 'timeout'].includes(node.last.status)) return 0
  if (node.stale) return 1
  if (node.latest && node.latest.counts.security_marked) return 2
  return 3
}

export function routes(server: KomariServer, service: Service): void {
  const csrf = protection()
  function route<Path extends keyof Endpoints>(
    path: Path,
    method: Endpoints[Path]['method'],
    parse: (raw: RawRequest) => Endpoints[Path]['request'],
    handle: (ctx: Context, input: Endpoints[Path]['request']) => Endpoints[Path]['response']
  ): void {
    const queued = path === '/scans' || path === '/deployments' || path === '/upgrades' || path === '/maintenance'
    server.route(method, PREFIX + path, async (req, res) => {
      res.setHeader('Content-Type', 'application/json; charset=utf-8')
      res.setHeader('Cache-Control', 'no-store')
      res.setHeader('X-Content-Type-Options', 'nosniff')
      try {
        const user: string = session(req)
        const config = await service.ready()
        const body: RawRequest['body'] = method === 'POST' ? csrf.check(req, user, config.origin) : undefined
        // The 1.7 route bridge supplies the URL but not Gin's path parameters.
        const id = req.url.split('?')[0].split('/')[5] || ''
        const input = parse({ id, query: req.query || {}, body })
        const nodes: Inventory = await inventory(server, path === '/nodes' || queued)
        if (body && !body.nodes.every((node) => nodes.has(node))) fail(403, 'FORBIDDEN')
        if (path.includes(':uuid') && (!uuid(id) || !nodes.has(id))) fail(403, 'FORBIDDEN')
        const { policy, workerDownloadUrl, workerTargetVersion, workerUpgradeAvailable } = config
        const data = handle({ nodes, user, policy, workerDownloadUrl, workerTargetVersion, workerUpgradeAvailable }, input)
        res.statusCode = queued ? 202 : 200
        res.end(JSON.stringify(data))
      } catch (err) {
        let data: ApiError
        if (err instanceof Error && 'httpStatus' in err && typeof err.httpStatus === 'number') {
          res.statusCode = err.httpStatus
          data = { error: err.message }
        } else {
          console.error('PatchKit: 请求处理异常 ' + path)
          res.statusCode = 500
          data = { error: 'STORAGE_ERROR' }
        }
        res.end(JSON.stringify(data))
      }
    })
  }

  route('/nodes', 'GET',
    ({ query }) => ({ group: query.group, status: query.status }),
    ({ nodes, user, policy, workerDownloadUrl, workerTargetVersion, workerUpgradeAvailable }, { group, status }) => {
      const list = Array.from(nodes.values())
        .map(service.describe)
        .filter((n) => (group == null || n.group === group) &&
          (!status || (n.last ? n.last.status : 'unchecked') === status))
      list.sort((a, b) => rank(a) - rank(b))
      return { nodes: list, csrf: csrf.issue(user), policy, workerDownloadUrl, workerTargetVersion, workerUpgradeAvailable }
    }
  )

  route('/scans', 'POST',
    ({ body, query }) => {
      valid(body !== undefined && (body.action === 'scan' || body.action === 'doctor' || body.action === 'version' ||
        (body.action === 'permissions' && Object.keys(query).length === 0)))
      return { nodes: body.nodes, action: body.action }
    },
    ({ nodes, user }, input) => ({
      run_id: service.enqueue(input.nodes, input.action, user, 'manual', nodes),
    })
  )

  for (const action of ['deploy', 'upgrade'] as const) {
    route(action === 'deploy' ? '/deployments' : '/upgrades', 'POST',
      ({ body, query }) => {
        valid(body !== undefined && body.confirmed === true && Object.keys(query).length === 0)
        return { nodes: body.nodes, confirmed: true }
      },
      ({ nodes, user }, input) => ({
        run_id: service.enqueue(input.nodes, action, user, 'manual', nodes),
      })
    )
  }

  route('/maintenance', 'POST',
    ({ body, query }) => {
      valid(body !== undefined && body.nodes.length === 1 && Object.keys(query).length === 0 &&
        validRequest(body.maintenance))
      return { nodes: body.nodes, maintenance: body.maintenance as MaintenanceRequest }
    },
    ({ nodes, user }, input) => ({
      run_id: service.enqueue(input.nodes, 'maintenance', user, 'manual', nodes, input.maintenance),
    })
  )

  function nodeRun({ id, query }: RawRequest) {
    valid(typeof query.run_id === 'string' && runId(query.run_id) && Object.keys(query).length === 1)
    return { uuid: id, run_id: query.run_id }
  }

  route('/nodes/:uuid/worker-setup', 'GET', nodeRun,
    (_, input) => service.workerSetup(input.uuid, input.run_id)
  )

  route('/nodes/:uuid/logs', 'GET', nodeRun,
    (_, input) => service.logs(input.uuid, input.run_id)
  )

  route('/schedule', 'POST',
    ({ body }) => {
      valid(body !== undefined && typeof body.enabled === 'boolean')
      return { nodes: body.nodes, enabled: body.enabled }
    },
    ({ user }, input) => {
      service.setSchedule(input.nodes, input.enabled, user)
      return { ok: true }
    }
  )

  route('/runs/:id', 'GET',
    ({ id }) => {
      valid(runId(id))
      return { id }
    },
    ({ nodes }, { id }) => {
      const entries = service.run(id).filter((e) => nodes.has(e.uuid))
      if (!entries.length) fail(403, 'FORBIDDEN')
      return { run_id: id, entries }
    }
  )

  route('/nodes/:uuid/history', 'GET',
    ({ id }) => ({ uuid: id }),
    (_, { uuid }) => ({ entries: service.history(uuid) })
  )

  route('/nodes/:uuid/packages', 'GET',
    ({ id, query }) => {
      const { snapshot_id, page, limit } = query
      valid(snapshot_id === undefined || runId(snapshot_id))
      const classification = query.classification || undefined
      valid(classification === undefined || classification === 'security' || classification === 'unknown')
      return { uuid: id, snapshot_id, page, limit, classification }
    },
    (_, input) => {
      const page = pageNumber(input.page, 1, 10000)
      const limit = pageNumber(input.limit, 25, 100)
      const snap = service.packages(input.uuid, input.snapshot_id)
      const snapshot: ScanSummary = summary(snap)
      const rows = snap.payload.packages.filter((p) => !input.classification || p.classification === input.classification)
      return {
        snapshot,
        total: rows.length,
        packages: rows.slice((page - 1) * limit, page * limit),
      }
    }
  )
}
