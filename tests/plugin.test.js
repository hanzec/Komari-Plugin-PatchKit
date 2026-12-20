'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const { engine } = require(path.join(plugin, 'lib/engine'))
const { routes } = require(path.join(plugin, 'lib/api'))
const deployment = require(path.join(plugin, 'lib/deployment'))
const apt = require('./fixtures/apt.json')
const doctor = require('./fixtures/doctor.json')
const error = require('./fixtures/error.json')
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const principal = { type: 'user', user_uuid: USER, roles: ['admin'], is_api_key: false }
const origin = 'https://monitor.example.org'
const prefix = '/api/patchkit/v1'
const body = { nodes: [A], action: 'scan' }
const expectedCommand = (action) => `/opt/komari/patchkit/patchkit ${action}`

function harness(t) {
  let ms = Date.parse('2026-01-01T00:00:00Z')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'patchkit-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const handlers = {}
  const tasks = []
  const nodes = {
    [A]: { uuid: A, name: 'alpha', token: 'private-token', remark: 'private-note', group: 'a' },
    [B]: { uuid: B, name: 'beta', group: 'b' },
  }
  const status = { [A]: { online: true }, [B]: { online: true } }
  const config = {}
  const server = {
    route(method, url, fn) {
      handlers[method + ' ' + url] = fn
    },
    async getConfig() {
      return config
    },
    async call(method, params) {
      if (method === 'common:getNodes') return nodes
      if (method === 'common:getNodesLatestStatus') return status
      if (method === 'admin:exec') {
        const client = params.clients[0]
        assert.equal(params.wait_seconds, 0)
        assert.equal(params.clients.length, 1)
        assert.ok(params.command && [expectedCommand('scan'), expectedCommand('doctor'), deployment.command].includes(params.command))
        const task_id = String(tasks.length + 1).padStart(16, '0')
        tasks.push({
          command: params.command,
          task_id,
          clients: [client],
          results: [{ client, exit_code: null, finished_at: null, result: '' }],
        })
        return { task_id, clients: null, queued_clients: [client] }
      }
      assert.equal(method, 'admin:getTaskById')
      return tasks.find((task) => task.task_id === params.task_id)
    },
  }
  let service, token
  function reload() {
    if (service) service.stop()
    service = engine(server, root, () => ms)
    routes(server, service)
  }
  reload()
  async function request(url, payload, user = principal, overrides = {}, query = {}) {
    const method = payload === undefined ? 'GET' : 'POST'
    const pattern = url.replace(/^\/runs\/[^/]+/, '/runs/:id').replace(/^\/nodes\/[^/]+/, '/nodes/:uuid')
    const handler = handlers[method + ' ' + prefix + pattern]
    const req = {
      url: prefix + url,
      context: { principal: user },
      query,
      method,
      body: JSON.stringify(payload),
      headers: {
        origin,
        referer: origin + '/admin',
        'sec-fetch-site': 'same-origin',
        'content-type': 'application/json',
        'x-patchkit-csrf': token,
        ...overrides,
      },
    }
    const res = {
      setHeader() {},
      end(json) {
        this.value = JSON.parse(json)
      },
    }
    await handler(req, res)
    if (res.value.csrf) token = res.value.csrf
    return { status: res.statusCode, ...res.value }
  }
  function complete(task, payload = apt, exit = 0) {
    Object.assign(task.results[0], {
      exit_code: exit,
      finished_at: new Date(ms).toISOString(),
      result: typeof payload === 'string' ? payload : 'PATCHKIT/1 ' + JSON.stringify(payload) + '\n',
    })
  }
  return {
    request,
    reload,
    server,
    root,
    tasks,
    complete,
    nodes,
    status,
    config,
    get svc() {
      return service
    },
    async tick(delta = 0) {
      ms += delta
      await service.tick()
    },
    async start(data = body) {
      await request('/nodes')
      const result = await request('/scans', data)
      assert.equal(result.status, 202)
      await service.tick()
      return result.run_id
    },
  }
}

test('deploy requires explicit confirmation and accepts no command, URL or path', async (t) => {
  const h = harness(t)
  const input = { nodes: [A], confirmed: true }
  const request = (data, ...args) => h.request('/deployments', data, ...args)
  assert.equal((await request(input)).status, 403)
  await h.request('/nodes')
  assert.equal((await request(input, { ...principal, roles: [] })).status, 403)
  assert.equal((await request(input, principal, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await request({ ...input, nodes: [USER] })).status, 403)
  for (const data of [
    { nodes: [A] }, { ...input, confirmed: 1 }, { ...input, confirmed: false },
    { ...input, url: 'other' }, { ...input, path: 'other' }, { ...input, command: 'anything' },
    { ...input, nodes: [A, A] },
  ]) assert.equal((await request(data)).status, 400)
  assert.equal((await h.request('/scans', { nodes: [A], action: 'deploy' })).status, 400)
  assert.equal((await request(input, principal, {}, { url: 'other' })).status, 400)
  assert.throws(() => h.svc.enqueue([A], 'deploy', USER, 'schedule', new Map()), /INVALID_REQUEST/)
  await h.tick()
  assert.equal(h.tasks.length, 0)
  if (!deployment.digest) assert.equal((await request(input)).error, 'DEPLOY_UNAVAILABLE')
})

test('deploy shares the node lock, survives reload and never creates a scan snapshot',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.request('/nodes')
    const result = await h.request('/deployments', { nodes: [A], confirmed: true })
    assert.equal(result.status, 202)
    await h.tick()
    const task = h.tasks[0]
    assert.match(deployment.digest, /^[0-9a-f]{64}$/)
    assert.ok(task.command.includes(deployment.digest))
    assert.ok(task.command.includes('/opt/komari/patchkit'))
    const busy = await h.request('/scans', body)
    assert.equal(h.svc.run(busy.run_id)[0].error, 'BUSY')
    h.reload()
    h.complete(task, 'PATCHKIT-DEPLOY/1 OK ' + deployment.digest + '\n')
    await h.tick(2500)
    assert.equal(h.svc.run(result.run_id)[0].status, 'success')
    const node = h.svc.describe(h.nodes[A])
    assert.equal(node.doctor, null)
    assert.equal(node.latest, null)
    assert.equal(h.tasks.length, 1)
    await h.request('/nodes')
    const second = await h.request('/deployments', { nodes: [A], confirmed: true })
    await h.tick()
    h.complete(h.tasks[1], 'PATCHKIT-DEPLOY/1 OK ' + '0'.repeat(64))
    await h.tick(2500)
    assert.equal(h.svc.run(second.run_id)[0].error, 'DEPLOY_FAILED')
  })

test('admin session, CSRF, origin, node scope, body allowlist and field redaction', async (t) => {
  const h = harness(t)
  const api = h.request
  for (const [identity, code] of [
    [{}, 401],
    [{ type: 'anonymous' }, 401],
    [{ type: 'agent' }, 403],
    [{ ...principal, is_api_key: true }, 403],
    [{ ...principal, type: 'api_key' }, 403],
    [{ ...principal, roles: ['guest'] }, 403],
    [{ ...principal, user_uuid: '' }, 403],
  ]) {
    assert.equal((await api('/nodes', undefined, identity)).status, code)
    assert.equal((await api('/scans', body, identity)).status, code)
  }
  assert.equal((await api('/scans', body)).status, 403)
  const data = await api('/nodes')
  assert.equal(data.nodes.length, 2)
  assert.doesNotMatch(JSON.stringify(data), /private-/)
  for (const headers of [
    { 'sec-fetch-site': 'same-site' },
    { origin: 'https://attack.invalid' },
    { 'x-patchkit-csrf': 'invalid' },
    { origin: 'null' },
    { 'sec-fetch-site': undefined },
  ]) {
    assert.equal((await api('/scans', body, principal, headers)).status, 403)
  }
  assert.equal((await api('/scans', body, { ...principal, user_uuid: B })).status, 403)
  assert.equal((await api('/scans', { ...body, nodes: [A, USER] })).status, 403)
  for (const obj of [
    { ...body, action: 'apply' },
    { ...body, command: 'anything' },
    { ...body, nodes: [A, A] },
    { ...body, nodes: ['../'] },
    { ...body, nodes: [] },
    { ...body, action: 'constructor' },
  ]) {
    assert.equal((await api('/scans', obj)).status, 400)
  }
  assert.equal((await api('/scans', { ...body, action: 'x'.repeat(9000) })).status, 413)
  assert.equal((await api('/nodes/' + USER + '/history')).status, 403)
  await h.tick()
  assert.equal(h.tasks.length, 0)
  h.config.origin = origin
  h.reload()
  await api('/nodes')
  assert.equal((await api('/scans', body, principal, { 'sec-fetch-site': undefined })).status, 202)
})

test('offline skips, queued placeholders, task ownership, read after restart and pagination', async (t) => {
  const h = harness(t)
  h.status[B].online = false
  const run = await h.start({ nodes: [A, B], action: 'scan' })
  const task = h.tasks[0]
  assert.equal(task.command, expectedCommand('scan'))
  assert.equal(h.svc.run(run)[1].error, 'OFFLINE')
  assert.equal(h.tasks.length, 1)
  task.results.push({ client: B, result: 'bogus', exit_code: 0, finished_at: '2026-01-01T00:00:00Z' })
  task.results[0].exit_code = 0
  await h.tick(2000)
  assert.equal(h.svc.run(run)[0].status, 'waiting')
  const busy = await h.start()
  assert.equal(h.svc.run(busy)[0].error, 'BUSY')
  h.reload()
  h.complete(task)
  await h.tick(5000)
  assert.equal(h.tasks.length, 1)
  assert.equal((await h.request('/runs/' + run)).entries[0].status, 'success')
  const url = '/nodes/' + A + '/packages'
  const page = await h.request(url, undefined, principal, {}, { page: '2', limit: '1', snapshot_id: run })
  assert.equal(page.total, 2)
  assert.deepEqual(page.packages, [apt.packages[1]])
  assert.equal((await h.request(url, undefined, principal, {}, { classification: 'security' })).total, 1)
  assert.equal((await h.request(url, undefined, principal, {}, { snapshot_id: '../' })).status, 400)
  const self = await h.start({ nodes: [A], action: 'doctor' })
  assert.equal(h.tasks[1].command, expectedCommand('doctor'))
  h.complete(h.tasks[1], doctor)
  await h.tick(2000)
  assert.equal(h.svc.run(self)[0].status, 'success')
  h.reload()
  const [node] = (await h.request('/nodes', undefined, principal, {}, { group: 'a' })).nodes
  assert.equal(node.latest.snapshot_id, run)
  assert.deepEqual(node.doctor.capabilities, doctor.capabilities)
  assert.equal((await h.request('/nodes/' + A + '/history')).entries.length, 3)
  delete h.nodes[A]
  assert.equal((await h.request('/runs/' + run)).entries.length, 1)
  assert.equal((await h.request(url)).status, 403)
})

test('last good snapshot survives errors, duplicate results, disabled agent and mismatched tasks', async (t) => {
  const h = harness(t)
  const run = await h.start()
  h.complete(h.tasks[0])
  await h.tick(2000)
  for (const [code, corrupt] of [
    ['INVALID_RESULT', (task) => h.complete(task, 'PATCHKIT/1 {"private-token"}')],
    ['START_FAILED', (task) => h.complete(task, '/opt/komari/patchkit/patchkit: not found', 127)],
    ...['TIMEOUT', 'BUS_UNAVAILABLE', 'SERVICE_UNAVAILABLE', 'TRANSACTION_FAILED'].map((code) => [
      code,
      (task) => h.complete(task, { ...error, error: { code, message: 'private-text' } }, 1),
    ]),
    ['REMOTE_DISABLED', (task) => h.complete(task, 'Remote control is disabled.', -1)],
    ['DUPLICATE_RESULT', (task) => task.results.push(task.results[0])],
    ['TASK_MISMATCH', (task) => task.clients.push(B)],
    [
      'TASK_MISMATCH',
      (task) => {
        task.command = 'other'
      },
    ],
    [
      'INVALID_RESULT',
      (task) => {
        task.results[0].finished_at = 'no-date'
      },
    ],
  ]) {
    const id = await h.start()
    const task = h.tasks.at(-1)
    h.complete(task)
    corrupt(task)
    await h.tick(2000)
    assert.equal(h.svc.run(id)[0].error, code)
    assert.equal(h.svc.packages(A).id, run)
  }
  for (const name of fs.readdirSync(h.root, { recursive: true })) {
    const file = path.join(h.root, name)
    if (fs.statSync(file).isFile())
      assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private-|\/usr\/bin|Remote control/)
  }
})

test('server timeout, late reply, recovery without task ID and stop do not cause replay', async (t) => {
  const h = harness(t)
  const id = await h.start()
  await h.tick(120000)
  assert.equal(h.svc.run(id)[0].status, 'timeout')
  const newer = await h.start()
  h.complete(h.tasks[1])
  await h.tick(2000)
  h.complete(h.tasks[0])
  await h.tick(15000)
  assert.equal(h.svc.packages(A).id, newer)
  assert.match(fs.readFileSync(path.join(h.root, 'audit', '2026-01-01.jsonl'), 'utf8'), /late_result/)
  const next = await h.start()
  const file = path.join(h.root, 'runs', next + '.json')
  const stored = JSON.parse(fs.readFileSync(file))
  Object.assign(stored.data.entries[0], { task_id: null, status: 'sending' })
  fs.writeFileSync(file, JSON.stringify(stored))
  h.reload()
  assert.equal(h.svc.run(next)[0].error, 'DISPATCH_UNKNOWN')
  assert.equal(h.svc.run(await h.start())[0].error, 'BUSY')
  await h.tick(120001)
  await h.request('/scans', body)
  h.svc.stop()
  await h.tick()
  assert.equal(h.tasks.length, 3)
})

test('explicit opt-in, jitter, locks, expiry and retention preserve last success', async (t) => {
  const h = harness(t)
  await h.tick(7 * 3600000)
  assert.equal(h.tasks.length, 0)
  await h.request('/nodes')
  await h.request('/schedule', { nodes: [B], enabled: true })
  h.reload()
  await h.tick(6 * 3600000 - 1)
  assert.equal(h.tasks.length, 0)
  await h.tick(900002)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].clients[0], B)
  assert.equal(h.svc.history(B)[0].source, 'schedule')
  h.complete(h.tasks[0])
  await h.tick(2000)
  await h.request('/nodes')
  await h.request('/schedule', { nodes: [B], enabled: false })
  await h.tick(13 * 3600000)
  assert.equal(h.svc.describe(h.nodes[B]).stale, true)
  assert.equal(h.tasks.length, 1)
  const id = h.svc.history(B)[0].run_id
  await h.tick(91 * 86400000)
  assert.deepEqual(h.svc.history(B), [])
  assert.equal(h.svc.packages(B, id).id, id)
  assert.deepEqual(fs.readdirSync(path.join(h.root, 'audit')), [])
})

test('bad storage is quarantined and an empty exec response cannot succeed', async (t) => {
  const h = harness(t)
  const call = h.server.call
  h.server.call = (method, params) => (method === 'admin:exec' ? {} : call(method, params))
  const run = await h.start()
  assert.equal(h.svc.run(run)[0].error, 'MISSING_TASK_ID')
  const file = path.join(h.root, 'runs', run + '.json')
  fs.writeFileSync(file, '{broken')
  h.reload()
  const files = fs.readdirSync(path.join(h.root, 'runs'))
  assert.match(files[0], /\.corrupt-/)
  assert.equal(fs.readFileSync(path.join(h.root, 'runs', files[0]), 'utf8'), '{broken')
})

test('managed configuration drives timing, concurrency and opt-out after reload', async (t) => {
  const h = harness(t)
  const manifest = require(path.join(plugin, 'komari-plugin.json'))
  assert.equal(manifest.configuration.type, 'managed')
  const { policy } = await h.request('/nodes')
  for (const [key, value] of Object.entries(policy)) {
    assert.equal(manifest.configuration.data.find((item) => item.key === key).default, value)
  }
  await h.request('/schedule', { nodes: [A, B], enabled: true })
  Object.assign(h.config, { intervalHours: 2, jitterMinutes: 0, concurrency: 1, staleHours: 1 })
  h.reload()
  const data = await h.request('/nodes')
  assert.equal(data.nodes[0].next_at, '2026-01-01T02:00:00.000Z')
  await h.tick(7200000)
  await h.tick(1000)
  assert.equal(h.tasks.length, 1)
  const waiting = h.tasks[0].clients[0]
  const pending = waiting === A ? B : A
  await h.request('/schedule', { nodes: [pending], enabled: false })
  h.complete(h.tasks[0])
  await h.tick(1000)
  assert.equal(h.svc.history(pending)[0].error, 'SCHEDULE_DISABLED')
  await h.tick(3600001)
  assert.equal(h.svc.describe(h.nodes[waiting]).stale, true)
  assert.equal(h.tasks.length, 1)
})
