'use strict'
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const { engine, groupByActor } = require(path.join(plugin, 'lib/engine'))
const { submittedTask, fetchedTask } = require(path.join(plugin, 'lib/identity'))
const {
  validRun, validEntry, validDeploymentLog, validSetupEntry, validEntryCommandHash,
} = require(path.join(plugin, 'lib/store'))
const catalog = require(path.join(plugin, 'lib/catalog'))
const { routes } = require(path.join(plugin, 'lib/api'))
const deployment = require(path.join(plugin, 'lib/deployment'))
const { workerPrefix, workerCommand } = require(path.join(plugin, 'lib/download'))
const { validVersion, workerStatus, workerResult } = require(path.join(plugin, 'lib/worker'))
const { permissionCommand, resolveWorker } = require(path.join(plugin, 'lib/permissions'))
const { serviceCommand, parseServices } = require(path.join(plugin, 'lib/services'))
const maintenance = require(path.join(plugin, 'lib/maintenance'))
const defaultPrefix = 'https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download'
const mirror = 'https://worker.example.org:8443/komari/patchkit'
const apt = require('../doc/examples/apt.json')
const doctor = require('../doc/examples/doctor.json')
const error = require('../doc/examples/error.json')
const A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
const B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const USER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc'
const principal = { type: 'user', user_uuid: USER, roles: ['admin'], is_api_key: false }
const origin = 'https://monitor.example.org'
const prefix = '/api/patchkit/v1'
const body = { nodes: [A], action: 'scan' }
const versionCommand = resolveWorker + '\n"$worker" --version'
const oldScan = { ...apt, collector_version: '0.1.1' }
const previousScan = require('../doc/examples/apt-v2.json')
const currentScan = { ...previousScan, collector_version: deployment.version }
const currentDoctor = { ...require('../doc/examples/doctor-v2.json'), collector_version: deployment.version }
const upgrade = { nodes: [A], confirmed: true }
const supportedCollectorVersions = [...new Set([
  ...catalog.COLLECTOR_VERSIONS[1], ...catalog.COLLECTOR_VERSIONS[2],
])]
const outdatedCollectorVersions = supportedCollectorVersions.filter((version) => workerStatus(version) === 'outdated')
const upgradeOK = 'PATCHKIT-UPGRADE/1 OK ' + deployment.digest
const expectedCommand = (action, kib = 4096) => (action === 'doctor' ? permissionCommand : serviceCommand) + '\n' +
  resolveWorker + `\nPATCHKIT_MAX_OUTPUT_KIB=${kib} "$worker" ${action}`
const checkPermissions = { nodes: [A], action: 'permissions' }
const rootHeader = 'PATCHKIT-PERMISSIONS/1 0 root root\n'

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
        if (params.command.includes('PATCHKIT-UPGRADE/1')) {
          assert.ok([defaultPrefix, mirror].some(prefix => outdatedCollectorVersions.some(from =>
            params.command === workerCommand(prefix, from))))
        } else if (params.command.startsWith('export PATH=') && params.command.includes('PATCHKIT_TASK_ID=')) {
          assert.ok(params.command.includes(resolveWorker))
          assert.match(params.command, /\nPATCHKIT_TASK_ID=\d{16} "\$worker" (upgrade|update( [a-z0-9.+-]+)?) >\/dev\/null 2>&1\n/)
        } else if (params.command === versionCommand || params.command === permissionCommand ||
                   params.command === statusCmd) {
          assert.equal(Object.keys(params).length, 3)
        } else if (!deployment.command || !params.command.includes('PATCHKIT-DEPLOY/1')) {
          const cmd = params.command.split('\n').at(-1)
          const match = /^PATCHKIT_MAX_OUTPUT_KIB=([1-9]\d{1,3}) .* (scan|doctor)$/.exec(cmd)
          assert.ok(match)
          assert.equal(params.command, expectedCommand(match[2], match[1]))
        } else {
          assert.ok([deployment.command, deployment.command.replace(defaultPrefix, mirror)].includes(params.command))
        }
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
  function complete(task, payload = apt, exit = 0, serviceLine = 'PATCHKIT-SERVICES/1 none unavailable missing 0\n') {
    Object.assign(task.results[0], {
      exit_code: exit,
      finished_at: new Date(ms).toISOString(),
      result: typeof payload === 'string' ? payload : (task.command.startsWith(permissionCommand + '\n') ? rootHeader :
        task.command.startsWith(serviceCommand + '\n') ? serviceLine : '') +
        'PATCHKIT/' + payload.schema + ' ' + JSON.stringify(payload) + '\n',
    })
  }
  return {
    request,
    hasRoute: (method, url) => Boolean(handlers[method + ' ' + prefix + url.replace(/^\/nodes\/[^/]+/, '/nodes/:uuid')]),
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

const statusCmd = resolveWorker + '\n"$worker" status'
function requestApt(operation, pkg) {
  const maintenance = { operation, confirmed: true }
  if (pkg !== undefined) maintenance.package = pkg
  return { nodes: [A], maintenance }
}

async function currentWorker(h) {
  await h.start({ ...body, action: 'version' })
  h.complete(h.tasks[0], deployment.version + '\n')
  await h.tick(2000)
}
const initial = { stage: 'starting', current_package: null, progress: null, at: 1800000000 }
const installing = { stage: 'installing', current_package: 'nginx', progress: 51, at: initial.at + 4 }
const finished = { stage: 'finished', current_package: null, progress: 100, at: initial.at + 9 }
function sampleApt(id, events, exit = null, action = 'upgrade-package') {
  const { stage, progress, current_package, at } = events[events.length - 1]
  return {
    task_id: id, action, package: action === 'upgrade-package' ? 'nginx' : null,
    status: exit === null ? 'running' : exit === 0 ? 'success' : 'failed',
    stage, progress, current_package, started_at: initial.at, updated_at: at, exit_code: exit, events,
  }
}

test('actor grouping, Agent task ownership and split store validators keep their contracts', () => {
  const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  const third = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee'
  assert.deepEqual([...groupByActor([{ id: A, actor: USER }, { id: B, actor: other }, { id: third, actor: USER }])], [
    [USER, [A, third]], [other, [B]],
  ])
  assert.deepEqual([...groupByActor([]).entries()], [])
  assert.deepEqual([...groupByActor([{ id: A, actor: USER }, { id: A, actor: USER }]).entries()], [[USER, [A, A]]])

  const task = '00000000000000aa'
  assert.deepEqual(submittedTask({ task_id: task, clients: [A] }, A), { clients: [A], queued: [] })
  assert.deepEqual(submittedTask({ task_id: task, clients: null, queued_clients: [A] }, A), { clients: [], queued: [A] })
  for (const invalid of [
    null, [], {}, { task_id: 'short', clients: [A] }, { task_id: task },
    { task_id: task, clients: [A], queued_clients: [A] },
    { task_id: task, clients: [A, B] }, { task_id: task, clients: [B] },
    { task_id: task, clients: 'x' }, { task_id: task, clients: [A], queued_clients: 'x' },
  ]) assert.equal(submittedTask(invalid, A), null)
  const fetched = {
    task_id: task, clients: [A],
    results: [{ client: A, exit_code: 0, finished_at: '2026-01-01T00:00:00.000Z', result: '' }],
  }
  assert.equal(fetchedTask(fetched, A, task), true)
  for (const invalid of [
    null, [], { ...fetched, task_id: '00000000000000bb' }, { ...fetched, clients: [B] },
    { ...fetched, clients: [A, B] }, { ...fetched, clients: null }, { ...fetched, results: undefined },
  ]) assert.equal(fetchedTask(invalid, A, task), false)

  const id = '0000000000000001'
  const hash = 'a'.repeat(64)
  const legacyScan = {
    id, action: 'scan', actor: USER, source: 'schedule', created: 1800000000000,
    entries: [
      { uuid: A, status: 'success', error: null, task_id: task, finished: 1800000001000, worker_version: '0.1.1' },
      { uuid: B, status: 'pending', error: null, task_id: null, finished: null },
    ],
  }
  // Older records predate output budgets, probe flags and command hashes.
  assert.equal(validRun(legacyScan, id), true)
  assert.equal(validEntry(legacyScan, legacyScan.entries[0]), true)
  const legacyDeploy = {
    id, action: 'deploy', actor: USER, source: 'manual', created: 1800000000000,
    digest: hash, worker_target: deployment.version,
    entries: [{ uuid: A, status: 'success', error: null, task_id: task, finished: 1800000001000 }],
  }
  assert.equal(validRun(legacyDeploy, id), true)
  const deployRun = {
    id, action: 'deploy', actor: USER, source: 'manual', created: 1800000000000,
    digest: hash, worker_target: deployment.version, workerDownloadPrefix: defaultPrefix,
    entries: [
      { uuid: A, status: 'failed', error: 'DEPLOY_DOWNLOAD', task_id: task, finished: 1, agent_uid: 1002,
        deployment_step: 'DOWNLOAD', deployment_log: ['[DOWNLOAD] failed'], command_hash: hash },
      { uuid: B, status: 'skipped', error: null, task_id: task, finished: 1, setup_required: true,
        command_hash: hash },
    ],
  }
  assert.equal(validRun(deployRun, id), true)
  const older = outdatedCollectorVersions[0]
  const upgradeRun = {
    id, action: 'upgrade', actor: USER, source: 'manual', created: 1800000000000,
    digest: hash, worker_target: deployment.version, workerDownloadPrefix: defaultPrefix,
    entries: [{ uuid: A, status: 'skipped', error: null, task_id: task, finished: 1,
      setup_required: true, command_hash: hash, worker_from: older }],
  }
  assert.equal(validRun(upgradeRun, id), true)

  const failed = (overrides) => ({ status: 'failed', deployment_log: ['[DOWNLOAD] failed'], ...overrides })
  assert.equal(validDeploymentLog({ action: 'deploy' }, failed({})), true)
  assert.equal(validDeploymentLog({ action: 'version' }, failed({})), true)
  assert.equal(validDeploymentLog({ action: 'deploy' },
    failed({ deployment_log: Array.from({ length: 12 }, (_, i) => 'line ' + i) })), true)
  assert.equal(validDeploymentLog({ action: 'deploy' }, failed({ deployment_log: ['x'.repeat(240)] })), true)
  for (const [run, entry] of [
    [{ action: 'scan' }, failed({})],
    [{ action: 'maintenance' }, failed({})],
    [{ action: 'deploy' }, failed({ status: 'success' })],
    [{ action: 'deploy' }, failed({ deployment_log: [] })],
    [{ action: 'deploy' }, failed({ deployment_log: Array(13).fill('x') })],
    [{ action: 'deploy' }, failed({ deployment_log: ['x'.repeat(241)] })],
    [{ action: 'deploy' }, failed({ deployment_log: ['ok' + String.fromCharCode(10) + 'next'] })],
    [{ action: 'deploy' }, failed({ deployment_log: ['ok' + String.fromCharCode(1)] })],
    [{ action: 'deploy' }, failed({ deployment_log: [1] })],
    [{ action: 'deploy' }, failed({ deployment_log: [''] })],
  ]) assert.equal(validDeploymentLog(run, entry), false)

  const setupRun = { action: 'deploy', worker_target: deployment.version, workerDownloadPrefix: defaultPrefix }
  const setupEntry = (overrides = {}) => ({
    setup_required: true, status: 'skipped', error: null, task_id: task, command_hash: hash, ...overrides,
  })
  assert.equal(validSetupEntry(setupRun, setupEntry()), true)
  assert.equal(validSetupEntry({ ...setupRun, action: 'upgrade' }, setupEntry({ worker_from: older })), true)
  for (const [run, entry] of [
    [setupRun, setupEntry({ setup_required: false })],
    [setupRun, setupEntry({ status: 'failed' })],
    [setupRun, setupEntry({ error: 'DEPLOY_FAILED' })],
    [setupRun, setupEntry({ task_id: null })],
    [setupRun, setupEntry({ command_hash: '' })],
    [{ ...setupRun, worker_target: 'v' + deployment.version }, setupEntry()],
    [{ ...setupRun, workerDownloadPrefix: undefined }, setupEntry()],
    [{ ...setupRun, action: 'scan' }, setupEntry()],
    [{ ...setupRun, action: 'upgrade' }, setupEntry({ worker_from: deployment.version })],
    [{ ...setupRun, action: 'upgrade' }, setupEntry({ worker_from: '0.1.01' })],
  ]) assert.equal(validSetupEntry(run, entry), false)

  const hashBase = { uuid: A, status: 'pending', error: null, task_id: null, finished: null, command_hash: hash }
  assert.equal(validEntryCommandHash({ action: 'scan', checkServices: true }, hashBase), true)
  assert.equal(validEntryCommandHash({ action: 'maintenance' }, hashBase), true)
  assert.equal(validEntryCommandHash({ action: 'scan' }, hashBase), false)
  assert.equal(validEntryCommandHash({ action: 'deploy' }, { ...hashBase, command_hash: 'A'.repeat(64) }), false)

  for (const mutate of [
    (run) => { run.entries[0].deployment_log = ['bad' + String.fromCharCode(10) + 'line'] },
    (run) => { run.entries[0].deployment_log = Array(13).fill('x') },
    (run) => { run.entries[1].error = 'DEPLOY_FAILED' },
    (run) => { run.entries[1].command_hash = 'A'.repeat(64) },
    (run) => { run.entries[0].agent_uid = 4294967295 },
    (run) => { run.entries[0].deployment_step = 'UNKNOWN' },
    (run) => { run.entries[0].command_hash = 'A'.repeat(64) },
    (run) => { run.entries[0].worker_version = 'v' + deployment.version },
  ]) {
    const broken = JSON.parse(JSON.stringify(deployRun))
    mutate(broken)
    assert.equal(validRun(broken, id), false)
  }
})

test('maintenance requires an explicit single-node request, current worker and restricted package syntax', async t => {
  const h = harness(t)
  const single = requestApt('upgrade-package', 'nginx')
  const send = data => h.request('/maintenance', data)
  assert.equal((await send(single)).status, 403)
  await h.request('/nodes')
  for (const pkg of ['', 'nginx-','nginx=1', '--help', '+nginx', 'nginx:amd64', 'nginx a', 'nginx;id',
    'a\nb', 'a', 'a'.repeat(256), 1, null, undefined]) {
    assert.equal((await send(requestApt('upgrade-package', pkg))).status, 400)
  }
  for (const data of [
    { ...single, nodes: [A, B] }, { ...single, command: 'x' }, requestApt('upgrade', 'nginx'),
    { ...single, maintenance: { ...single.maintenance, confirmed: false } },
    { ...single, maintenance: { ...single.maintenance, cmd: 'x' } }, requestApt('history'), requestApt('logs'),
  ]) assert.equal((await send(data)).status, 400)
  assert.equal((await h.request('/maintenance', single, principal, {}, { action: 'abc' })).status, 400)
  assert.equal((await h.request('/scans', { ...body, action: 'maintenance' })).status, 400)
  assert.throws(() => h.svc.enqueue([A], 'maintenance', USER, 'schedule', new Map(), single.maintenance))
  const skipped = await send(single)
  assert.equal(h.svc.run(skipped.run_id)[0].error, 'WORKER_MISMATCH')
  await currentWorker(h)
  const expires = await send(single)
  await h.tick(181000)
  assert.equal(h.svc.run(expires.run_id)[0].error, 'APT_REQUEST_EXPIRED')
  assert.equal(h.tasks.length, 1)
  assert.equal(maintenance.validRequest(requestApt('upgrade-package', 'g++').maintenance), true)
  assert.throws(() => maintenance.maintenanceCommand({ id: expires.run_id, maintenance: requestApt('update', 'x').maintenance }))
})

test('maintenance commands check apt or dnf sudo rules before invoking the worker', () => {
  const id = '0000000000000001'
  const commandFor = (operation, pkg) => maintenance.maintenanceCommand({
    id,
    created: 1800000000000,
    maintenance: { operation, confirmed: true, ...(pkg ? { package: pkg } : {}) },
  })
  const status = commandFor('status')
  assert.equal(status, statusCmd)
  assert.ok(!status.includes('/usr/bin/sudo'))
  const rules = {
    update: ['update'],
    upgrade: ['upgrade', 'upgrade-package'],
    'upgrade-package': ['upgrade-package', 'upgrade'],
  }
  for (const [operation, pkg] of [['update', null], ['upgrade', null], ['upgrade-package', 'nginx']]) {
    const command = commandFor(operation, pkg)
    const action = operation === 'upgrade-package' ? 'update nginx' : operation
    assert.ok(command.startsWith('export PATH=/usr/sbin:/usr/bin:/sbin:/bin\n'))
    assert.ok(command.includes('if [ "$(/usr/bin/id -u)" != "0" ]; then'))
    assert.ok(command.includes('if [ -x /usr/bin/apt-get ] || [ -x /usr/bin/apt ]; then'))
    assert.ok(command.includes('helper=/opt/komari/patchkit/apt-maintenance'))
    assert.ok(command.includes('elif [ -x /usr/bin/dnf5 ] || [ -x /usr/bin/dnf ]; then'))
    assert.ok(command.includes('helper=/opt/komari/patchkit/dnf-maintenance'))
    assert.ok(command.includes('echo PATCHKIT_UNSUPPORTED'))
    assert.ok(command.includes('/usr/bin/sudo'))
    assert.ok(command.includes('[ -x /usr/bin/sudo ] || { echo PATCHKIT_SUDO_MISSING; exit 1; }'))
    assert.ok(command.includes('[ -x "$helper" ] || { echo PATCHKIT_PERMISSION_REQUIRED; exit 1; }'))
    for (const rule of rules[operation]) {
      assert.ok(command.includes('/usr/bin/sudo -n -k -l -u root -- "$helper" ' + rule + ' </dev/null'))
      assert.ok(command.includes('= "$helper ' + rule + '" ] || { echo PATCHKIT_PERMISSION_REQUIRED; exit 1; }'))
    }
    for (const rule of ['update', 'upgrade', 'upgrade-package'].filter((item) => !rules[operation].includes(item)))
      assert.ok(!command.includes('-- "$helper" ' + rule + ' '))
    assert.ok(command.includes('PATCHKIT_TASK_ID=' + id + ' "$worker" ' + action + ' >/dev/null 2>&1'))
    assert.ok(command.indexOf('echo PATCHKIT_PERMISSION_REQUIRED') < command.indexOf('PATCHKIT_TASK_ID='))
    assert.ok(command.endsWith('\n"$worker" status\nexit "$rc"'))
  }
})

test('maintenance results map inline permission failures and keep legacy codes', () => {
  const run = { id: '0000000000000001', maintenance: { operation: 'upgrade', confirmed: true } }
  const result = (output, exit = 1) => maintenance.maintenanceResult(run, {}, { exit_code: exit, result: output + '\n' })
  assert.equal(result('PATCHKIT_PERMISSION_REQUIRED'), 'PERMISSION_REQUIRED')
  assert.equal(result('PATCHKIT_SUDO_MISSING'), 'SUDO_MISSING')
  assert.equal(result('PATCHKIT_UNSUPPORTED'), 'APT_UNSUPPORTED')
  assert.equal(result('APT_HELPER_UNAVAILABLE'), 'APT_HELPER_UNAVAILABLE')
  assert.equal(result('WORKER_MISMATCH'), 'WORKER_MISMATCH')
  assert.equal(result('APT_REQUEST_EXPIRED'), 'APT_REQUEST_EXPIRED')
  assert.equal(result('PATCHKIT_PERMISSION_REQUIRED', 0), 'INVALID_RESULT')
  assert.equal(result('Remote control is disabled.', -1), 'REMOTE_DISABLED')
})

test('maintenance permission failures surface as errors without overwriting snapshots', async t => {
  const h = harness(t)
  await currentWorker(h)
  for (const [output, code] of [
    ['PATCHKIT_PERMISSION_REQUIRED', 'PERMISSION_REQUIRED'],
    ['PATCHKIT_SUDO_MISSING', 'SUDO_MISSING'],
    ['PATCHKIT_UNSUPPORTED', 'APT_UNSUPPORTED'],
  ]) {
    const { run_id } = await h.request('/maintenance', requestApt('upgrade'))
    await h.tick()
    h.complete(h.tasks.at(-1), output + '\n', 1)
    await h.tick(2000)
    const row = h.svc.run(run_id)[0]
    assert.equal(row.status, 'failed')
    assert.equal(row.error, code)
    assert.equal(row.maintenance, null)
    assert.equal(row.snapshot_id, null)
  }
  assert.equal(h.tasks.length, 4)
})

test('DNF and DNF5 nodes support maintenance while an explicitly missing manager is blocked', async t => {
  const h = harness(t)
  await currentWorker(h)
  for (const backend of ['dnf', 'dnf5']) {
    await h.start()
    h.complete(h.tasks.at(-1), { ...previousScan, backend, collector_version: deployment.version })
    await h.tick(2500)
    const { run_id } = await h.request('/maintenance', requestApt('update'))
    const before = h.tasks.length
    await h.tick()
    assert.equal(h.tasks.length, before + 1)
    const task = h.tasks.at(-1)
    assert.ok(task.command.includes('apt-maintenance') && task.command.includes('dnf-maintenance'))
    h.complete(task, JSON.stringify(sampleApt(run_id, [initial, finished], 0, 'update')))
    await h.tick(2500)
    assert.equal(h.svc.run(run_id)[0].status, 'success')
  }
  // Old probe data marked DNF as not_applicable; DNF maintenance is now allowed.
  const legacyProbe = await h.start(checkPermissions)
  h.complete(h.tasks.at(-1), 'PATCHKIT-PERMISSIONS/1 1000 not_applicable not_applicable\n')
  await h.tick(2000)
  const legacyDnf = await h.request('/maintenance', requestApt('update'))
  await h.tick()
  const legacyRow = h.svc.run(legacyDnf.run_id)[0]
  assert.equal(legacyRow.status, 'waiting')
  h.complete(h.tasks.at(-1), JSON.stringify(sampleApt(legacyDnf.run_id, [initial, finished], 0, 'update')))
  await h.tick(2500)
  // An explicit "no supported manager" probe result still blocks before dispatch.
  const noManager = await h.start(checkPermissions)
  h.complete(h.tasks.at(-1), 'PATCHKIT-PERMISSIONS/1 1000 no_apt no_apt\n')
  await h.tick(2000)
  const blocked = await h.request('/maintenance', requestApt('update'))
  assert.equal(h.svc.run(blocked.run_id)[0].error, 'APT_UNSUPPORTED')
  assert.equal(h.svc.run(legacyProbe)[0].permissions.error, null)
})

test('live Agent samples survive reload, merge into server logs, and never redispatch the upgrade', async t => {
  const h = harness(t)
  await currentWorker(h)
  const { run_id } = await h.request('/maintenance', requestApt('upgrade-package', 'nginx'))
  const log = (node = A) => h.request('/nodes/' + node + '/logs', undefined, principal, {}, { run_id })
  await h.tick()
  const primary = h.tasks[1]
  assert.ok(primary.command.includes('PATCHKIT_TASK_ID=' + run_id + ' "$worker" update nginx '))
  assert.ok(primary.command.endsWith('\n"$worker" status\nexit "$rc"'))
  await h.tick(3000)
  assert.equal(h.tasks[2].command, statusCmd)
  h.complete(h.tasks[2], JSON.stringify(sampleApt(run_id, [initial, installing])))
  await h.tick(1000)
  const row = h.svc.run(run_id)[0]
  assert.equal(row.status, 'waiting')
  assert.equal(row.maintenance.progress, 51)
  assert.equal('events' in row.maintenance, false)
  assert.equal((await log(B)).status, 404)
  assert.deepEqual((await log()).events, [initial, installing])
  h.reload()
  await h.request('/nodes')
  assert.equal(h.svc.run(run_id)[0].maintenance.current_package, 'nginx')
  const busy = await h.request('/maintenance', requestApt('update'))
  assert.equal(h.svc.run(busy.run_id)[0].error, 'BUSY')
  await h.tick()
  assert.equal(h.tasks[3].command, statusCmd)
  h.complete(h.tasks[3], JSON.stringify(sampleApt(B, [initial])))
  await h.tick(1000)
  assert.equal(h.svc.run(run_id)[0].maintenance.progress, 51)
  h.complete(primary, JSON.stringify(sampleApt(run_id, [installing, finished], 0)))
  await h.tick(3000)
  h.reload()
  assert.equal(h.svc.run(run_id)[0].status, 'success')
  assert.deepEqual(await log(), { status: 200, run_id, events: [initial, installing, finished], truncated: false })
  assert.equal(h.tasks.filter(x => x.command.includes('PATCHKIT_TASK_ID=')).length, 1)
  assert.equal(h.svc.history(A).find(e => e.run_id === run_id).maintenance.exit_code, 0)
  delete h.nodes[A]
  assert.equal((await log()).status, 403)
  h.nodes[A] = { uuid: A }
  await h.tick(31 * 86400000)
  assert.equal((await log()).status, 404)
})

test('status can follow an SSH transaction without writing, and rejects a switched task', async t => {
  for (const changed of [true, false]) {
    const h = harness(t)
    await currentWorker(h)
    const { run_id } = await h.request('/maintenance', requestApt('status'))
    await h.tick()
    h.complete(h.tasks[1], JSON.stringify(sampleApt(A, [initial])))
    await h.tick(2000)
    assert.equal(h.svc.run(run_id)[0].maintenance.task_id, A)
    await h.tick(1000)
    h.complete(h.tasks[2], JSON.stringify(sampleApt(changed ? B : A, [initial, finished], 0)))
    await h.tick(1000)
    assert.equal(h.svc.run(run_id)[0].error, changed ? 'APT_STATUS_CHANGED' : null)
    assert.equal(h.svc.run(run_id)[0].status, changed ? 'failed' : 'success')
    assert.ok(h.tasks.slice(1).every(item => item.command === statusCmd))
  }
})

test('idle, immediate completion, APT errors, and task mismatch never overwrite query snapshots', async t => {
  const h = harness(t)
  await currentWorker(h)
  for (const [operation, code, payload, expected] of [
    ['status', 0, () => '{"status":"idle"}', null],
    ['update', 0, id => JSON.stringify(sampleApt(id, [initial, finished], 0, 'update')), null],
    ['upgrade', 100, id => JSON.stringify(sampleApt(id, [initial, { ...finished, progress: null }], 100, 'upgrade')), 'APT_FAILED'],
    ['upgrade', 1, () => 'APT_HELPER_UNAVAILABLE\n', 'APT_HELPER_UNAVAILABLE'],
    ['upgrade', 0, id => JSON.stringify(sampleApt(id, [initial, finished], 0, 'update')), 'APT_STATUS_CHANGED'],
    ['status', 0, () => '{"status":"idle","token":"private"}', 'INVALID_RESULT'],
    ['status', -1, () => 'Remote control is disabled.', 'REMOTE_DISABLED'],
  ]) {
    const { run_id } = await h.request('/maintenance', requestApt(operation))
    await h.tick()
    h.complete(h.tasks.at(-1), payload(run_id), code)
    await h.tick(2000)
    const row = h.svc.run(run_id)[0]
    assert.equal(row.error, expected)
    assert.equal(JSON.stringify(row).includes('private'), false)
    assert.equal(row.snapshot_id, null)
  }
  const blocked = await h.request('/maintenance', requestApt('upgrade'))
  assert.equal(h.svc.run(blocked.run_id)[0].error, 'REMOTE_DISABLED')
})

test('status validates keys, event bounds and time order, and limits server log size', () => {
  const example = require('../doc/examples/status.json')
  const parsed = maintenance.parseStatus({ result: JSON.stringify(example) })
  assert.deepEqual({ ...parsed.data, events: parsed.events }, example)
  assert.equal(maintenance.matches({ id: example.task_id, maintenance: requestApt('upgrade-package', 'nginx').maintenance },
    { maintenance: parsed.data }, { ...parsed.data, started_at: example.started_at + 1 }), false)
  assert.equal(maintenance.parseStatus({ result: '{"status":"running","status":"idle"}' }), null)
  const data = sampleApt(A, [initial, installing])
  for (const extra of [
    { progress: 101 }, { exit_code: 0 }, { current_package: '<alert>' }, { task_id: '' },
    { events: [{ ...initial, at: 1 }] }, { events: [{ ...initial, token: 'private' }] },
    { events: Array(65).fill(initial) }, { stage: 'unexpected' }, { source: 'url' },
  ]) assert.equal(maintenance.parseStatus({ result: JSON.stringify({ ...data, ...extra }) }), null)
  const entry = {}
  for (let i = 0; i < 1025; i++) {
    const event = { ...installing, at: installing.at + i }
    const row = { result: JSON.stringify(sampleApt(A, [event])) }
    assert.ok(maintenance.record(entry, maintenance.parseStatus(row)))
    assert.equal(maintenance.record(entry, maintenance.parseStatus(row)), false)
  }
  assert.equal(entry.events.length, 1024)
  assert.equal(entry.truncated, true)
})

test('only an authenticated manual request can dispatch the fixed permission probe', async (t) => {
  const h = harness(t)
  const post = (...args) => h.request('/scans', ...args)
  assert.equal((await post(checkPermissions)).status, 403)
  assert.equal((await h.request('/nodes')).nodes[0].permissions, null)
  assert.equal((await post(checkPermissions, { ...principal, roles: [] })).status, 403)
  assert.equal((await post({ ...checkPermissions, nodes: [USER] })).status, 403)
  assert.equal((await post({ ...checkPermissions, command: 'anything' })).status, 400)
  assert.equal((await post(checkPermissions, principal, {}, { uid: '0' })).status, 400)
  assert.throws(() => h.svc.enqueue([A], 'permissions', USER, 'schedule', new Map()), /INVALID_REQUEST/)
  await h.tick()
  assert.equal(h.tasks.length, 0)
  const run = await h.start(checkPermissions)
  assert.equal(h.tasks[0].command, permissionCommand)
  assert.equal(h.svc.run(run)[0].permissions, null)
  h.tasks[0].command += '\nother'
  h.complete(h.tasks[0], rootHeader)
  await h.tick(2000)
  assert.equal(h.svc.run(run)[0].error, 'TASK_MISMATCH')
  assert.equal(h.svc.describe(h.nodes[A]).permissions, null)
})

test('permission reports retain both APT decisions across reloads and do not change Worker or snapshots', async (t) => {
  const h = harness(t)
  await h.start()
  h.complete(h.tasks[0])
  await h.tick(2000)
  const before = h.svc.describe(h.nodes[A])
  for (const [fields, error, warning] of [
    ['1000 allowed denied', 'APT_PERMISSION_DENIED', null],
    ['1000 denied allowed', 'APT_PERMISSION_DENIED', null],
    ['1000 no_sudo no_sudo', 'SUDO_MISSING', null],
    ['1000 no_apt no_apt', 'APT_MISSING', null],
    ['1000 allowed unknown', null, 'APT_PERMISSION_UNKNOWN'],
    ['1000 allowed allowed', null, null],
    ['0 root root', null, 'ROOT_EXECUTION'],
    ['0 not_applicable not_applicable', null, 'ROOT_EXECUTION'],
  ]) {
    const run = await h.start(checkPermissions)
    h.reload()
    h.complete(h.tasks.at(-1), 'PATCHKIT-PERMISSIONS/1 ' + fields + '\n')
    await h.tick(2000)
    h.reload()
    const [row] = (await h.request('/runs/' + run)).entries
    const [uid, apt_update, apt_upgrade] = fields.split(' ')
    assert.equal(row.status, error ? 'failed' : 'success')
    assert.equal(row.error, error)
    assert.deepEqual(row.permissions, {
      uid: Number(uid), remote: 'enabled', apt_update, apt_upgrade, error, warning, checked_at: row.finished_at,
    })
    const node = (await h.request('/nodes')).nodes.find(n => n.uuid === A)
    assert.deepEqual(node.permissions, row.permissions)
    assert.deepEqual((await h.request('/nodes/' + A + '/history')).entries[0], row)
    assert.deepEqual(node.worker, before.worker)
    assert.deepEqual(node.latest, before.latest)
    assert.equal(node.doctor, null)
  }
})

test('disabled remote execution is distinct from offline, timeout and malformed replies and can be rechecked', async (t) => {
  const h = harness(t)
  const report = () => h.svc.describe(h.nodes[A]).permissions
  h.status[A].online = false
  assert.equal(h.svc.run(await h.start(checkPermissions))[0].error, 'OFFLINE')
  assert.equal(report(), null)
  h.status[A].online = true
  await h.start(checkPermissions)
  await h.tick(120000)
  assert.equal(report(), null)
  const invalid = await h.start(checkPermissions)
  h.complete(h.tasks.at(-1), 'private-diagnostic', -1)
  await h.tick(2000)
  assert.equal(report().remote, 'unknown')
  assert.equal(report().error, 'PERMISSION_CHECK_FAILED')
  assert.doesNotMatch(fs.readFileSync(path.join(h.root, 'runs', invalid + '.json'), 'utf8'), /private-diagnostic/)
  for (const action of ['permissions', 'doctor', 'scan', 'version']) {
    const run = await h.start({ nodes: [A], action })
    h.complete(h.tasks.at(-1), 'Remote control is disabled.', -1)
    await h.tick(2000)
    h.reload()
    const row = h.svc.run(run)[0]
    assert.equal(row.error, 'REMOTE_DISABLED')
    assert.equal(report().remote, 'disabled')
    assert.equal(report().uid, null)
    assert.deepEqual(report(), row.permissions)
    assert.equal((await h.request('/nodes')).nodes.at(-1).uuid, A)
  }
  h.status[A].online = false
  await h.start(checkPermissions)
  assert.equal(report().remote, 'disabled')
  h.status[A].online = true
  const unavailable = await h.start()
  h.complete(h.tasks.at(-1), error, 1)
  await h.tick(2000)
  const autoDoctor = h.tasks.at(-1)
  assert.equal(autoDoctor.command, expectedCommand('doctor'))
  h.complete(autoDoctor, error, 1)
  await h.tick(2000)
  h.reload()
  assert.equal(h.svc.run(unavailable)[0].error, 'BUS_UNAVAILABLE')
  // The automatic diagnostic doctor ran the permission probe and reported root.
  assert.equal(report().warning, 'ROOT_EXECUTION')
  await h.start()
  h.complete(h.tasks.at(-1), 'Remote control is disabled.', -1)
  await h.tick(2000)
  assert.equal(report().remote, 'disabled')
  await h.start()
  h.complete(h.tasks.at(-1))
  await h.tick(2000)
  assert.equal(report(), null)
  await h.start(checkPermissions)
  h.complete(h.tasks.at(-1), rootHeader)
  await h.tick(2000)
  assert.equal(report().remote, 'enabled')
  assert.equal(report().warning, 'ROOT_EXECUTION')
})

test('doctor and permission outcomes are independent, including a missing Worker and legacy in-flight tasks', async (t) => {
  const h = harness(t)
  const self = { nodes: [A], action: 'doctor' }
  const frame = 'PATCHKIT/' + doctor.schema + ' ' + JSON.stringify(doctor) + '\n'
  const prior = await h.start(self)
  const file = path.join(h.root, 'runs', prior + '.json')
  const stored = JSON.parse(fs.readFileSync(file))
  delete stored.data.checkPermissions
  delete stored.data.entries[0].command_hash
  fs.writeFileSync(file, JSON.stringify(stored))
  h.tasks[0].command = 'PATCHKIT_MAX_OUTPUT_KIB=4096 /opt/komari/patchkit/patchkit doctor'
  h.reload()
  h.complete(h.tasks[0], frame)
  await h.tick(2000)
  assert.equal(h.svc.run(prior)[0].status, 'success')
  assert.equal(h.svc.run(prior)[0].permissions, null)
  const run = await h.start(self)
  h.complete(h.tasks[1], 'PATCHKIT-PERMISSIONS/1 1000 allowed denied\r\n' + frame)
  await h.tick(2000)
  h.reload()
  assert.equal(h.svc.run(run)[0].status, 'success')
  assert.equal(h.svc.run(run)[0].permissions.error, 'APT_PERMISSION_DENIED')
  const failed = await h.start(self)
  h.complete(h.tasks[2], rootHeader + 'worker not found', 127)
  await h.tick(2000)
  const node = h.svc.describe(h.nodes[A])
  assert.equal(node.doctor.snapshot_id, run)
  assert.equal(node.permissions.warning, 'ROOT_EXECUTION')
  assert.equal(h.svc.run(failed)[0].error, 'START_FAILED')
  const missing = await h.start(self)
  h.complete(h.tasks[3], frame)
  await h.tick(2000)
  assert.equal(h.svc.run(missing)[0].permissions.error, 'PERMISSION_CHECK_FAILED')
})

test('version polling matches pre-0.1.6 fixed paths only for legacy tasks without a hash', async t => {
  const h = harness(t)
  for (const legacy of [true, false]) {
    const id = await h.start({ nodes: [A], action: 'version' })
    const file = path.join(h.root, 'runs', id + '.json')
    const stored = JSON.parse(fs.readFileSync(file))
    assert.match(stored.data.entries[0].command_hash, /^[a-f0-9]{64}$/)
    if (legacy) {
      delete stored.data.entries[0].command_hash
      fs.writeFileSync(file, JSON.stringify(stored))
    }
    const task = h.tasks.at(-1)
    task.command = '/opt/komari/patchkit/patchkit --version'
    h.reload()
    h.complete(task, '0.1.5\n')
    await h.tick(2000)
    assert.equal(h.svc.run(id)[0].error, legacy ? null : 'TASK_MISMATCH')
  }
})

test('Worker version detection is read-only, numeric and independent of PackageKit', async (t) => {
  const h = harness(t)
  const data = await h.request('/nodes')
  assert.equal(data.workerTargetVersion, require(path.join(plugin, 'komari-plugin.json')).version)
  assert.equal(data.workerUpgradeAvailable, !!deployment.digest)
  assert.equal('autoUpgradeWorker' in data.policy, false)
  assert.equal(data.nodes[0].worker.status, 'unknown')
  assert.equal(workerStatus('1.2.9', '1.2.10'), 'outdated')
  assert.equal(workerStatus('1.10.1', '1.9.9'), 'newer')
  for (const invalid of ['1.2', '0.1.01', '0.1.1;true', '0.1.1\n', 'v0.1.1', '0.1.1-rc', {}, null]) {
    assert.equal(validVersion(invalid), false)
    assert.throws(() => workerCommand(defaultPrefix, invalid), /WORKER_CHANGED/)
  }
  for (const [answer, status] of [
    ...outdatedCollectorVersions.map((version) => [version, 'outdated']),
    [deployment.version, 'current'], ['0.1.15', 'newer'],
  ]) {
    const id = await h.start({ nodes: [A], action: 'version' })
    const task = h.tasks.at(-1)
    assert.equal(task.command, versionCommand)
    h.complete(task, answer + '\r\n')
    await h.tick(2000)
    h.reload()
    const [node] = (await h.request('/nodes')).nodes
    assert.equal(node.worker.version, answer)
    assert.equal(node.worker.status, status)
    assert.equal(node.worker.checked_at, h.svc.run(id)[0].finished_at)
    assert.equal(node.latest, null)
    assert.equal(node.doctor, null)
  }
  for (const [answer, code, error] of [['0.1.1\n0.1.1', 0, 'INVALID_RESULT'], ['not found', 127, 'START_FAILED'],
    ['Remote control is disabled.', -1, 'REMOTE_DISABLED']]) {
    const id = await h.start({ nodes: [A], action: 'version' })
    h.complete(h.tasks.at(-1), answer, code)
    await h.tick(2000)
    assert.equal(h.svc.run(id)[0].error, error)
    assert.equal(h.svc.describe(h.nodes[A]).worker.status, 'unknown')
  }
})

test('upgrade requires admin confirmation and cannot be smuggled into a scan or supplied by the browser', async (t) => {
  const h = harness(t)
  const request = (...args) => h.request('/upgrades', ...args)
  assert.equal((await request(upgrade)).status, 403)
  await h.request('/nodes')
  assert.equal((await request(upgrade, { ...principal, roles: [] })).status, 403)
  assert.equal((await request({ ...upgrade, nodes: [USER] })).status, 403)
  assert.equal((await request(upgrade, principal, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await request(upgrade, principal, {}, { version: '1.0.0' })).status, 400)
  for (const extra of [{ confirmed: false }, { confirmed: 'true' }, { version: '1.0.0' },
    { command: 'anything' }, { worker_from: '0.1.1' }, { workerDownloadPrefix: mirror }]) {
    assert.equal((await request({ ...upgrade, ...extra })).status, 400)
  }
  assert.equal((await h.request('/scans', { ...body, action: 'upgrade' })).status, 400)
  assert.throws(() => h.svc.enqueue([A], 'upgrade', USER, 'auto', new Map()), /INVALID_REQUEST/)
  if (!deployment.digest) assert.equal((await request(upgrade)).error, 'DEPLOY_UNAVAILABLE')
  h.config.workerDownloadPrefix = 'http://mirror.example.org'
  h.reload()
  await h.request('/nodes')
  assert.equal((await request(upgrade)).error, 'DEPLOY_INVALID_PREFIX')
  assert.equal(h.tasks.length, 0)
})

test('a mixed batch skips unknown, current, newer or busy nodes and never downgrades',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    const submit = async () => {
      const result = await h.request('/upgrades', { nodes: [A, B], confirmed: true })
      assert.equal(result.status, 202)
      return h.svc.run(result.run_id)
    }
    await h.request('/nodes')
    assert.deepEqual((await submit()).map(e => e.error), ['WORKER_UNKNOWN', 'WORKER_UNKNOWN'])
    await h.start({ ...body, action: 'version' })
    h.complete(h.tasks[0], '0.1.15')
    await h.tick(2000)
    await h.start({ nodes: [B], action: 'doctor' })
    assert.deepEqual((await submit()).map(e => e.error), ['WORKER_NEWER', 'BUSY'])
    h.complete(h.tasks[1], currentDoctor)
    await h.tick(2000)
    assert.deepEqual((await submit()).map(e => e.error), ['WORKER_NEWER', 'WORKER_CURRENT'])
    await h.tick()
    assert.equal(h.tasks.length, 2)
  })

test('upgrades bind each original version and mirror across reload and keep the last scan unchanged',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    h.config.workerDownloadPrefix = mirror
    const scan = await h.start({ nodes: [A, B], action: 'scan' })
    await h.tick(1000)
    h.complete(h.tasks[0], { ...previousScan, collector_version: '0.1.2' })
    h.complete(h.tasks[1], { ...apt, collector_version: '0.1.0' })
    await h.tick(2000)
    const { run_id } = await h.request('/upgrades', { nodes: [A, B], confirmed: true })
    await h.tick()
    assert.equal(h.tasks[2].command, workerCommand(mirror, '0.1.2'))
    assert.ok(h.tasks[2].command.includes("marker='PATCHKIT-UPGRADE/1'"))
    assert.ok(h.tasks[2].command.includes("target='/opt/komari/patchkit-agent'"))
    assert.ok(h.tasks[2].command.includes(mirror + deployment.assetPath))
    h.config.workerDownloadPrefix = ''
    h.reload()
    h.complete(h.tasks[2], 'PATCHKIT-UPGRADE/1 UPGRADE_ROLLED_BACK\n', 1)
    await h.tick(2000)
    assert.equal(h.tasks[3].command, workerCommand(mirror, '0.1.0'))
    h.complete(h.tasks[3], upgradeOK + '\n')
    await h.tick(2000)
    const rows = h.svc.run(run_id)
    assert.deepEqual(rows.map(r => [r.status, r.error, r.worker_from, r.worker_target, r.worker_version]), [
      ['failed', 'UPGRADE_ROLLED_BACK', '0.1.2', deployment.version, '0.1.2'],
      ['success', null, '0.1.0', deployment.version, deployment.version],
    ])
    h.reload()
    await h.request('/nodes')
    for (const id of [A, B]) assert.equal(h.svc.packages(id).id, scan)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, true)
    assert.equal(h.svc.describe(h.nodes[B]).worker.status, 'current')
    assert.equal(h.svc.history(A)[0].action, 'upgrade')
    await h.request('/upgrades', upgrade)
    await h.tick()
    h.complete(h.tasks[4], upgradeOK)
    await h.tick(2000)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, false)
    assert.equal(h.svc.describe(h.nodes[A]).worker.status, 'current')
  })

test('an ambiguous or failed upgrade never implies an installed target', { skip: !deployment.digest }, async (t) => {
  const h = harness(t)
  for (const [result, exit, code] of [
    ['PATCHKIT-UPGRADE/1 UPGRADE_ROLLBACK_FAILED', 1, 'UPGRADE_ROLLBACK_FAILED'],
    ['PATCHKIT-UPGRADE/1 WORKER_CHANGED', 1, 'WORKER_CHANGED'],
    ['PATCHKIT-DEPLOY/1 OK ' + deployment.digest, 0, 'DEPLOY_FAILED'],
    ['PATCHKIT-UPGRADE/1 OK ' + '0'.repeat(64), 0, 'DEPLOY_FAILED'],
    [upgradeOK, 1, 'DEPLOY_FAILED'],
    [upgradeOK + '\n' + upgradeOK, 0, 'DEPLOY_FAILED'],
  ]) {
    await h.start()
    h.complete(h.tasks.at(-1), oldScan)
    await h.tick(2000)
    const { run_id } = await h.request('/upgrades', upgrade)
    await h.tick()
    h.complete(h.tasks.at(-1), result, exit)
    await h.tick(2000)
    assert.equal(h.svc.run(run_id)[0].error, code)
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, null)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, true)
  }
})

const hour = 3600000
async function scheduleWorker(h, ids = [A]) {
  Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
  await h.request('/nodes')
  const others = Object.keys(h.nodes).filter((id) => !ids.includes(id))
  if (others.length) await h.request('/schedule', { nodes: others, enabled: false })
  await h.request('/schedule', { nodes: ids, enabled: true })
  await h.tick(hour)
}

test('scheduled scans are enabled by default for all machines, including existing ones', async (t) => {
  const h = harness(t)
  Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
  const data = await h.request('/nodes')
  assert.equal(data.nodes.length, 2)
  for (const node of data.nodes) {
    assert.equal(node.scheduled, true)
    assert.equal(node.next_at, '2026-01-01T01:00:00.000Z')
  }
  assert.equal(h.tasks.length, 0)
  // No manual /schedule call: the next interval dispatches the scan itself.
  await h.tick(hour)
  assert.equal(h.tasks.length, 1)
  await h.tick(1000)
  assert.equal(h.tasks.length, 2)
  assert.deepEqual(h.tasks.map((task) => task.clients[0]).sort(), [A, B].sort())
  for (const task of h.tasks) assert.match(task.command, / scan$/)
  for (const id of [A, B]) assert.equal(h.svc.history(id)[0].source, 'schedule')
})

test('disabled default schedules persist across reloads and can be re-enabled', async (t) => {
  const h = harness(t)
  Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
  let nodes = (await h.request('/nodes')).nodes
  assert.equal(nodes.every((n) => n.scheduled), true)
  await h.request('/schedule', { nodes: [A, B], enabled: false })
  assert.equal((await h.request('/nodes')).nodes.find((n) => n.uuid === A).scheduled, false)
  h.reload()
  await h.tick(hour)
  assert.equal(h.tasks.length, 0)
  assert.equal((await h.request('/nodes')).nodes.find((n) => n.uuid === A).scheduled, false)
  await h.request('/schedule', { nodes: [A], enabled: true })
  h.reload()
  nodes = (await h.request('/nodes')).nodes
  assert.equal(nodes.find((n) => n.uuid === A).scheduled, true)
  assert.equal(nodes.find((n) => n.uuid === B).scheduled, false)
  await h.tick(hour)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].clients[0], A)
  assert.equal(h.svc.history(A)[0].source, 'schedule')
})

test('only a failed scan runs one automatic diagnostic doctor', async (t) => {
  const h = harness(t)
  await h.start()
  h.complete(h.tasks[0])
  await h.tick(2000)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.svc.history(A)[0].action, 'scan')

  // A collector-reported scan failure runs one doctor with source "auto".
  await h.start()
  h.complete(h.tasks[1], error, 1)
  await h.tick(2000)
  assert.equal(h.tasks.length, 3)
  assert.equal(h.tasks[2].command, expectedCommand('doctor'))
  let latest = h.svc.history(A)[0]
  assert.equal(latest.action, 'doctor')
  assert.equal(latest.source, 'auto')
  assert.equal(latest.uuid, A)
  // The pending doctor itself is not a reason to queue another one.
  await h.tick(2000)
  assert.equal(h.tasks.length, 3)
  h.complete(h.tasks[2], error, 1)
  await h.tick(5000)
  assert.equal(h.tasks.length, 3)
  assert.equal(h.svc.history(A)[0].action, 'doctor')
  assert.equal(h.svc.history(A)[0].status, 'failed')
  // A new failed scan is again diagnosed once; a skipped failure is not.
  await h.start()
  h.complete(h.tasks[3], error, 1)
  await h.tick(2000)
  assert.equal(h.tasks.length, 5)
  assert.equal(h.tasks[4].command, expectedCommand('doctor'))
  h.complete(h.tasks[4], currentDoctor)
  await h.tick(2000)
  await h.start()
  h.complete(h.tasks[5], 'Remote control is disabled.', -1)
  await h.tick(2000)
  assert.equal(h.tasks.length, 6)
  assert.equal(h.svc.history(A)[0].error, 'REMOTE_DISABLED')
})

test('scheduled work is grouped into one batch per owning actor', async t => {
  const h = harness(t)
  const other = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd'
  Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
  await h.request('/nodes')
  h.svc.setSchedule([A], true, USER)
  h.svc.setSchedule([B], true, other)
  await h.tick(hour)
  const runs = fs.readdirSync(path.join(h.root, 'runs')).sort().map((name) =>
    JSON.parse(fs.readFileSync(path.join(h.root, 'runs', name), 'utf8')).data)
  assert.deepEqual(runs.map((run) => [run.actor, run.entries.map((e) => e.uuid)]), [
    [USER, [A]], [other, [B]],
  ])
  assert.equal(h.tasks.length, 2)
  assert.deepEqual(h.tasks.map((task) => task.clients[0]), [A, B])
})

test('scheduled scans record the collector_version they return as the current Worker version', async (t) => {
  const h = harness(t)
  Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
  await h.request('/nodes')
  await h.request('/schedule', { nodes: [B], enabled: false })
  await h.request('/schedule', { nodes: [A], enabled: true })
  await h.tick(hour)
  assert.equal(h.tasks[0].command, expectedCommand('scan'))
  h.complete(h.tasks[0], oldScan)
  await h.tick(2000)
  assert.equal(h.svc.describe(h.nodes[A]).worker.version, '0.1.1')
  assert.equal(h.svc.describe(h.nodes[A]).worker.status, 'outdated')
  assert.equal(h.svc.history(A).find((e) => e.action === 'scan').worker_version, '0.1.1')
  if (!deployment.digest) assert.equal(h.tasks.length, 1)
})

test('scheduled scans auto-upgrade outdated versions by default and skip current versions',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
    const data = await h.request('/nodes')
    assert.equal('autoUpgradeWorker' in data.policy, false)
    await h.request('/schedule', { nodes: [B], enabled: false })
    await h.tick(hour)
    assert.equal(h.tasks[0].command, expectedCommand('scan'))
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, '0.1.1')
    // The scan-reported version differs from the server target -> auto upgrade.
    assert.equal(h.tasks.length, 2)
    assert.equal(h.tasks[1].command, workerCommand(defaultPrefix, '0.1.1'))
    let latest = h.svc.history(A)[0]
    assert.equal(latest.action, 'upgrade')
    assert.equal(latest.source, 'schedule')
    assert.equal(latest.worker_from, '0.1.1')
    h.complete(h.tasks[1], upgradeOK)
    await h.tick(2000)
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, deployment.version)
    // A successful upgrade refreshes the snapshot with the new Worker so the
    // package evidence is no longer the legacy unmarked value.
    assert.equal(h.tasks.length, 3)
    assert.equal(h.tasks[2].command, expectedCommand('scan'))
    assert.equal(h.svc.history(A)[0].source, 'auto')
    h.complete(h.tasks[2], currentScan)
    await h.tick(2000)
    assert.equal(h.svc.history(A)[0].action, 'scan')
    assert.equal(h.svc.history(A)[0].worker_version, deployment.version)
    assert.deepEqual(h.svc.packages(A).payload.packages.map((p) => p.evidence), [
      'packagekit.info.security', 'packagekit.info.normal',
    ])
    // A later scheduled scan reporting the target version must not upgrade.
    await h.tick(hour)
    assert.equal(h.tasks.length, 4)
    assert.equal(h.tasks[3].command, expectedCommand('scan'))
    h.complete(h.tasks[3], currentScan)
    await h.tick(2000)
    assert.equal(h.tasks.length, 4)
    assert.equal(h.svc.history(A)[0].action, 'scan')
    assert.equal(h.svc.history(A)[0].source, 'schedule')
  })

test('legacy saved autoUpgradeWorker=false is ignored and scheduled scans still auto-upgrade',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0, autoUpgradeWorker: false })
    const data = await h.request('/nodes')
    assert.equal('autoUpgradeWorker' in data.policy, false)
    await h.request('/schedule', { nodes: [B], enabled: false })
    await h.tick(hour)
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    assert.equal(h.tasks.length, 2)
    assert.equal(h.tasks[1].command, workerCommand(defaultPrefix, '0.1.1'))
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, '0.1.1')
    assert.equal(h.svc.history(A)[0].action, 'upgrade')
  })

test('existing nodes with legacy snapshots auto-schedule and auto-upgrade after reload',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    Object.assign(h.config, { intervalHours: 1, jitterMinutes: 0 })
    const scan = await h.start()
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    // Simulate data migrated from an older plugin without a worker record.
    fs.rmSync(path.join(h.root, 'nodes', A, 'worker.json'))
    h.reload()
    const data = await h.request('/nodes')
    const node = data.nodes.find((n) => n.uuid === A)
    assert.equal(node.scheduled, true)
    assert.equal(node.worker.version, '0.1.1')
    await h.request('/schedule', { nodes: [B], enabled: false })
    await h.tick(hour)
    const scheduled = h.tasks.at(-1)
    assert.equal(scheduled.command, expectedCommand('scan'))
    h.complete(scheduled, oldScan)
    await h.tick(2000)
    assert.equal(h.svc.history(A)[0].action, 'upgrade')
    assert.equal(h.svc.history(A)[0].source, 'schedule')
    assert.equal(h.svc.packages(A, scan).id, scan)
  })

test('automatic upgrade holds after rollback through reload, history pruning and later scans',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    h.config.historyDays = 1
    await scheduleWorker(h)
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    const row = h.svc.history(A)[0]
    assert.equal(row.source, 'schedule')
    assert.equal(row.action, 'upgrade')
    assert.equal(row.worker_from, '0.1.1')
    assert.equal(h.tasks[1].command, workerCommand(defaultPrefix, '0.1.1'))
    h.complete(h.tasks[1], 'PATCHKIT-UPGRADE/1 UPGRADE_ROLLED_BACK', 1)
    await h.tick(2000)
    h.reload()
    await h.tick(2 * 24 * hour)
    assert.equal(h.tasks[2].command, expectedCommand('scan'))
    h.complete(h.tasks[2], oldScan)
    await h.tick(2000)
    h.reload()
    await h.request('/nodes')
    assert.equal(h.svc.history(A).length, 1)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, true)
    assert.equal(h.tasks.length, 3)
    await h.request('/upgrades', upgrade)
    await h.tick()
    h.complete(h.tasks[3], upgradeOK)
    await h.tick(2000)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, false)
    const audit = fs.readFileSync(path.join(h.root, 'audit', '2026-01-01.jsonl'), 'utf8')
    assert.match(audit, /UPGRADE_ROLLED_BACK/)
    assert.match(audit, /"worker_from":"0.1.1"/)
    assert.doesNotMatch(audit, /https:|PATCHKIT-UPGRADE/)
  })

test('stopping scheduled scans skips queued auto upgrades but leaves the already dispatched upgrade alone',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await scheduleWorker(h, [A, B])
    await h.tick(1000)
    h.complete(h.tasks[0], oldScan)
    h.complete(h.tasks[1], oldScan)
    await h.tick(2000)
    assert.equal(h.tasks.length, 3)
    const run = h.svc.history(A)[0].run_id
    assert.deepEqual(h.svc.run(run).map(e => e.status), ['waiting', 'pending'])
    await h.request('/schedule', { nodes: [B], enabled: false })
    await h.tick(1000)
    assert.deepEqual(h.svc.run(run).map(e => e.status), ['waiting', 'skipped'])
    assert.equal(h.svc.run(run)[1].error, 'SCHEDULE_DISABLED')
    h.complete(h.tasks[2], upgradeOK)
    await h.tick(2000)
    assert.equal(h.svc.run(run)[0].status, 'success')
    // The upgraded node is refreshed once by a read-only automatic scan.
    assert.equal(h.tasks.length, 4)
    assert.equal(h.tasks[3].command, expectedCommand('scan'))
  })

test('late Worker replies are audit only and an uncertain dispatch is never resubmitted',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await scheduleWorker(h)
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    await h.tick(230000)
    assert.equal(h.svc.history(A)[0].error, 'SERVER_TIMEOUT')
    h.reload()
    h.complete(h.tasks[1], upgradeOK)
    await h.tick(16000)
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, null)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, true)
    await h.tick(hour)
    h.complete(h.tasks[2], oldScan)
    await h.tick(2000)
    assert.equal(h.tasks.length, 3)
    assert.equal(h.svc.describe(h.nodes[A]).worker.version, '0.1.1')
    await h.start({ ...body, action: 'version' })
    h.complete(h.tasks[3], deployment.version)
    await h.tick(2000)
    h.reload()
    const verified = (await h.request('/nodes')).nodes[0].worker
    assert.equal(verified.status, 'current')
    assert.equal(verified.auto_blocked, false)
  })

test('previously dispatched upgrades can finish across a plugin update without sending a changed script',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.start({ nodes: [A, B], action: 'scan' })
    await h.tick(1000)
    for (const task of h.tasks) h.complete(task, oldScan)
    await h.tick(2000)
    const { run_id } = await h.request('/upgrades', { nodes: [A, B], confirmed: true })
    await h.tick()
    h.complete(h.tasks[2], upgradeOK)
    const original = deployment.upgradeCommand
    try {
      deployment.upgradeCommand += '\n# different build'
      h.reload()
      await h.tick(2000)
      assert.deepEqual(h.svc.run(run_id).map(e => [e.status, e.error]), [
        ['success', null], ['failed', 'DEPLOY_UNAVAILABLE'],
      ])
      assert.equal(h.tasks.length, 3)
    } finally {
      deployment.upgradeCommand = original
    }
  })

test('old snapshots seed Worker state and untrusted persisted source versions cannot reach Agent',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.start()
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    fs.unlinkSync(path.join(h.root, 'nodes', A, 'worker.json'))
    h.reload()
    assert.equal((await h.request('/nodes')).nodes[0].worker.status, 'outdated')
    const { run_id } = await h.request('/upgrades', upgrade)
    const file = path.join(h.root, 'runs', run_id + '.json')
    const saved = JSON.parse(fs.readFileSync(file))
    saved.data.entries[0].worker_from = "0.1.1' &"
    fs.writeFileSync(file, JSON.stringify(saved))
    h.reload()
    await h.tick()
    assert.equal(h.tasks.length, 1)
    assert.equal(fs.existsSync(file), false)
    assert.throws(() => h.svc.run(run_id), /NOT_FOUND/)
  })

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
    { ...input, workerDownloadPrefix: mirror }, { ...input, workerDownloadUrl: mirror },
    { ...input, nodes: [A, A] },
  ]) assert.equal((await request(data)).status, 400)
  assert.equal((await h.request('/scans', { nodes: [A], action: 'deploy' })).status, 400)
  assert.equal((await request(input, principal, {}, { url: 'other' })).status, 400)
  assert.throws(() => h.svc.enqueue([A], 'deploy', USER, 'schedule', new Map()), /INVALID_REQUEST/)
  await h.tick()
  assert.equal(h.tasks.length, 0)
  if (!deployment.digest) assert.equal((await request(input)).error, 'DEPLOY_UNAVAILABLE')
})

test('worker prefix defaults to the project, supports mirrors and builds a versioned preview', async (t) => {
  const h = harness(t)
  const manifest = require(path.join(plugin, 'komari-plugin.json'))
  const field = manifest.configuration.data.find(item => item.key === 'workerDownloadPrefix')
  assert.equal(field.default, defaultPrefix)
  assert.equal(field.type, 'string')
  const suffix = '/v' + manifest.version + '/patchkit-linux-amd64'
  for (const [value, expected] of [
    [undefined, defaultPrefix], ['', defaultPrefix], ['  ', defaultPrefix],
    ['  ' + mirror + '/// ', mirror], ['https://[::1]:9443/a/', 'https://[::1]:9443/a'],
    ['https://proxy.example.com/' + defaultPrefix, 'https://proxy.example.com/' + defaultPrefix],
  ]) {
    h.config.workerDownloadPrefix = value
    h.reload()
    assert.equal((await h.request('/nodes')).workerDownloadUrl, expected + suffix)
  }
  assert.equal(workerCommand(undefined), deployment.command)
  if (deployment.digest) assert.ok(deployment.command.includes("url='" + defaultPrefix + suffix + "'"))
})

test('invalid worker settings cannot enter Agent commands or block unrelated scans', async (t) => {
  for (const value of [
    null, 1234, false, {}, 'http://mirror.local', 'file:///tmp/app', '//other', 'https://',
    'https://user:token@host', 'https://host?q=key', 'https://host/path#fragment', 'https://host:99999',
    "https://host/a'; id; '", 'https://host/$(id)', 'https://host/a\nb', 'https://host/a/../b',
    'https://host/%27', 'https://host/' + 'x'.repeat(2049),
  ]) {
    assert.equal(workerPrefix(value), null)
    assert.throws(() => workerCommand(value), /DEPLOY_INVALID_PREFIX/)
  }
  const h = harness(t)
  h.config.workerDownloadPrefix = 'https://host/?secret=private'
  const preview = await h.request('/nodes')
  assert.equal(preview.workerDownloadUrl, null)
  assert.doesNotMatch(JSON.stringify(preview), /private/)
  const result = await h.request('/deployments', { nodes: [A], confirmed: true })
  assert.equal(result.error, 'DEPLOY_INVALID_PREFIX')
  assert.equal(result.status, 503)
  await h.start()
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].command, expectedCommand('scan'))
})

test('queued and in-flight downloads pin the approved source across reloads',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    h.config.workerDownloadPrefix = mirror + '/'
    const { workerDownloadUrl } = await h.request('/nodes')
    const { run_id } = await h.request('/deployments', { nodes: [A, B], confirmed: true })
    await h.tick()
    assert.equal(h.tasks.length, 1)
    const expected = deployment.command.replace(defaultPrefix, mirror)
    assert.equal(h.tasks[0].command, expected)
    assert.ok(expected.includes("url='" + workerDownloadUrl + "'"))
    h.config.workerDownloadPrefix = ''
    h.reload()
    const ok = 'PATCHKIT-DEPLOY/1 OK ' + deployment.digest + '\n'
    h.complete(h.tasks[0], ok)
    await h.tick(2500)
    assert.equal(h.tasks[1].command, expected)
    h.complete(h.tasks[1], ok)
    await h.tick(2500)
    assert.deepEqual(h.svc.run(run_id).map(row => row.status), ['success', 'success'])
    await h.request('/nodes')
    await h.request('/deployments', { nodes: [A], confirmed: true })
    await h.tick()
    assert.equal(h.tasks[2].command, deployment.command)
  })

test('legacy setup frames remain readable while new deployments report active steps', () => {
  const result = (action, result, exit_code) => workerResult({ action }, {}, { result, exit_code })
  for (const action of ['deploy', 'upgrade']) {
    const prefix = action === 'deploy' ? 'PATCHKIT-DEPLOY/1 ' : 'PATCHKIT-UPGRADE/1 '
    // Old history and in-flight tasks may still carry the removed setup flow.
    assert.deepEqual(result(action, prefix + 'SETUP_REQUIRED\n', 0), { setup_required: true })
    assert.deepEqual(result(action, prefix + 'SETUP_REQUIRED 1002', 0), { setup_required: true, agent_uid: 1002 })
    assert.deepEqual(result(action, prefix + 'DEPLOY_PERMISSION', 1), { error: 'DEPLOY_PERMISSION' })
    assert.deepEqual(result(action, prefix + 'DEPLOY_CHECKSUM 1002 CHECKSUM', 1),
      { error: 'DEPLOY_CHECKSUM', agent_uid: 1002, deployment_step: 'CHECKSUM' })
    assert.deepEqual(result(action, prefix + 'DEPLOY_PERMISSION 0 DIRECTORY', 1),
      { error: 'DEPLOY_PERMISSION', agent_uid: 0, deployment_step: 'DIRECTORY' })
    assert.deepEqual(result(action, prefix + 'DEPLOY_CHECKSUM 0 HELPER_CHECKSUM', 1),
      { error: 'DEPLOY_CHECKSUM', agent_uid: 0, deployment_step: 'HELPER_CHECKSUM' })
    for (const [message, code] of [['SETUP_REQUIRED 0', 0], ['SETUP_REQUIRED 01', 0],
      ['SETUP_REQUIRED 4294967295', 0], ['SETUP_REQUIRED 5 x', 0], ['DEPLOY_PERMISSION 0 unknown', 1],
      ['DEPLOY_PERMISSION 0', 1], ['SETUP_REQUIRED', 1], ['SETUP_REQUIRED sudo id', 0], ['DEPLOY_PERMISSION', 0]]) {
      assert.deepEqual(result(action, prefix + message, code), { error: 'DEPLOY_FAILED' })
    }
  }
  assert.equal(require(path.join(plugin, 'lib/download')).setupCommands, undefined)
})

test('failed deployment diagnostics are bounded and old frames stay compatible', () => {
  const result = (action, output, exit_code) =>
    workerResult({ action }, { worker_from: '0.1.5' }, { result: output, exit_code })
  const deploy = 'PATCHKIT-DEPLOY/1 '
  const frame = deploy + 'DEPLOY_DOWNLOAD 1002 DOWNLOAD'
  const line = 'PATCHKIT-LOG/1 [DOWNLOAD] curl failed (exit 22): returned error 404'
  assert.deepEqual(result('deploy', frame, 1), {
    error: 'DEPLOY_DOWNLOAD', agent_uid: 1002, deployment_step: 'DOWNLOAD',
  })
  assert.deepEqual(result('deploy', frame + '\n' + line + '\n', 1), {
    error: 'DEPLOY_DOWNLOAD', agent_uid: 1002, deployment_step: 'DOWNLOAD',
    deployment_log: ['[DOWNLOAD] curl failed (exit 22): returned error 404'],
  })
  assert.deepEqual(result('deploy', frame + '\nunknown line', 1), {
    error: 'DEPLOY_DOWNLOAD', agent_uid: 1002, deployment_step: 'DOWNLOAD',
    deployment_log: ['unknown line'],
  })
  assert.deepEqual(result('deploy', frame + '\nPATCHKIT-LOG/1 bad\u0001char', 1), {
    error: 'DEPLOY_DOWNLOAD', agent_uid: 1002, deployment_step: 'DOWNLOAD',
    deployment_log: ['bad?char'],
  })
  assert.deepEqual(result('deploy', 'sh: 1: /opt/komari/patchkit/patchkit: not found\n', 127), {
    error: 'DEPLOY_FAILED', deployment_log: ['sh: 1: /opt/komari/patchkit/patchkit: not found'],
  })
  assert.deepEqual(result('version', 'worker not runnable: missing library\n', 126), {
    error: 'START_FAILED', deployment_log: ['worker not runnable: missing library'],
  })
  assert.deepEqual(
    result('upgrade', 'PATCHKIT-UPGRADE/1 UPGRADE_ROLLED_BACK 1000 DOCTOR\nPATCHKIT-LOG/1 [DOCTOR] failed\n', 1),
    {
      error: 'UPGRADE_ROLLED_BACK', version: '0.1.5', agent_uid: 1000, deployment_step: 'DOCTOR',
      deployment_log: ['[DOCTOR] failed'],
    }
  )
  const tooMany = Array.from({ length: 13 }, (_, i) => 'PATCHKIT-LOG/1 line ' + i).join('\n')
  assert.equal(result('deploy', frame + '\n' + tooMany, 1).deployment_log.length, 12)
  assert.equal(result('deploy', frame + '\nPATCHKIT-LOG/1 ' + 'x'.repeat(300), 1).deployment_log[0].length, 240)
  assert.deepEqual(result('deploy', frame + '\nPATCHKIT-LOG/1 ', 1), {
    error: 'DEPLOY_DOWNLOAD', agent_uid: 1002, deployment_step: 'DOWNLOAD',
  })
  assert.deepEqual(result('deploy', deploy + 'OK ' + deployment.digest + '\nPATCHKIT-LOG/1 success log', 0),
    { error: 'DEPLOY_FAILED' })
  assert.deepEqual(result('version', deployment.version + '\nPATCHKIT-LOG/1 extra', 0), { error: 'INVALID_RESULT' })
})

test('deployment bootstrap downloads only the worker archive and has no legacy setup commands',
  { skip: !deployment.digest }, () => {
    const download = require(path.join(plugin, 'lib/download'))
    assert.equal(download.setupCommands, undefined)
    assert.equal(deployment.privilegeDigest, undefined)
    assert.match(deployment.digest, /^[0-9a-f]{64}$/)
    assert.ok(deployment.assetPath.endsWith('/patchkit-linux-amd64'))
    for (const [command, mode] of [[deployment.command, 'DEPLOY'], [deployment.upgradeCommand, 'UPGRADE']]) {
      assert.ok(command.includes(deployment.digest))
      assert.ok(command.includes(defaultPrefix + deployment.assetPath))
      assert.ok(command.includes("target='/opt/komari/patchkit-agent'"))
      assert.ok(command.includes("marker='PATCHKIT-" + mode + "/1'"))
      assert.ok(command.includes('--version'))
      assert.ok(!command.includes('verify') && !command.includes('--worker-digest'))
      assert.doesNotMatch(command,
        /privilege-helper|--helper|HELPER_DOWNLOAD|HELPER_CHECKSUM|step=HELPER_|setup-worker|worker-admin|--prefix /)
    }
  })

test('plugin listing has bilingual descriptions and project metadata', () => {
  const { description, author, url } = require(path.join(plugin, 'komari-plugin.json'))
  assert.equal(author, 'hanzec')
  assert.equal(url, 'https://github.com/hanzec/Komari-Plugin-PatchKit')
  assert.match(description.zh_CN, /更新/)
  assert.match(description.en, /update/i)
  for (const text of Object.values(description)) {
    assert.match(text, /APT\/DNF/)
    assert.doesNotMatch(text, /\/opt\/|sudo|deploy|hooks|部署|授权|自动回滚|检测权限|privilege.helper/i)
  }
})

test('manifest and management page expose no legacy authorization flow', () => {
  const manifest = require(path.join(plugin, 'komari-plugin.json'))
  const prefixHelp = manifest.configuration.data.find((item) => item.key === 'workerDownloadPrefix').help
  assert.equal(manifest.configuration.data.some((item) => item.key === 'autoUpgradeWorker'), false)
  assert.match(prefixHelp, /patchkit-linux-amd64/)
  assert.doesNotMatch(prefixHelp, /privilege|helper/i)
  for (const item of manifest.configuration.data) {
    if (typeof item.help === 'string')
      assert.doesNotMatch(item.help, /privilege-helper|Privilege Helper|目录待授权|自动回滚/)
  }
  assert.doesNotMatch(prefixHelp, /目录待授权|自动回滚|检测权限/)
  const app = fs.readFileSync(path.join(plugin, 'pages/app.js'), 'utf8')
  assert.doesNotMatch(app, /workerSetup|showWorkerSetup|needsSetup|hasSetupCommand|worker-setup|Privilege Helper|目录待授权/)
  assert.match(app, /\/opt\/komari\/patchkit-agent/)
  assert.ok(app.includes('/usr/bin/sudo /opt/komari/patchkit-agent deploy'))
  assert.match(app, /PERMISSION_REQUIRED/)
  assert.doesNotMatch(app,
    /aptGrantCommand|aptGrantPanel|grantTargets|permissionTags|permissionDetails|permissionHelp|commandPreview|apt-grants/)
  assert.match(app, /HELPER_DOWNLOAD:/, 'legacy deployment step labels stay available for old history')
  const index = fs.readFileSync(path.join(plugin, 'pages/index.html'), 'utf8')
  assert.doesNotMatch(index, /needsSetup|目录待授权|apt-grants|id="permissions"|permissionError|permissionWarning|uncheckedPermissions/)
})

test('package table renders actual PackageKit InfoEnum evidence and guards the security badge', () => {
  const app = fs.readFileSync(path.join(plugin, 'pages/app.js'), 'utf8')
  assert.match(app, /classificationBasis\(p\.evidence\)/)
  assert.match(app, /PackageKit InfoEnum: /)
  assert.doesNotMatch(app, /InfoEnum\.SECURITY/)
  assert.match(app, /marked \? \[el\('span', 'miniTag purple', svgIcon\('shield'\), '安全更新'\)\] : \[\]/)
  const body = app.match(/function classificationBasis\(evidence\) \{[\s\S]*?\n\}/)
  assert.ok(body, 'missing classificationBasis helper')
  const basis = require('node:vm').runInNewContext('(' + body[0] + ')')
  assert.equal(basis('packagekit.info.security'), 'PackageKit InfoEnum: security')
  assert.equal(basis('packagekit.info.bugfix'), 'PackageKit InfoEnum: bugfix')
  assert.equal(basis('packagekit.info.normal'), 'PackageKit InfoEnum: normal')
  assert.equal(basis('packagekit.info.unknown'), 'PackageKit InfoEnum: unknown')
  assert.equal(basis('packagekit.info.unmarked'), '旧采集器未上报（需重新扫描）')
  assert.equal(basis(undefined), 'PackageKit InfoEnum: unknown')
})

test('worker lifecycle actions live in node details instead of the toolbar', () => {
  const app = fs.readFileSync(path.join(plugin, 'pages/app.js'), 'utf8')
  const index = fs.readFileSync(path.join(plugin, 'pages/index.html'), 'utf8')
  for (const id of ['version', 'deploy', 'upgrade', 'workerTarget', 'outdated', 'autoUpgrade', 'workerHint'])
    assert.doesNotMatch(index, new RegExp('id="' + id + '"'))
  assert.doesNotMatch(index, /workerBar/)
  assert.match(index, /id="toolbar" hidden/)
  assert.match(index, /id="scan"/)
  assert.match(index, /id="doctor"/)
  assert.match(index, /role="switch"[^>]*id="schedule"/)
  assert.doesNotMatch(app, /\$\('version'\)\.onclick|\$\('deploy'\)\.onclick|\$\('upgrade'\)\.onclick|renderWorkerBar|function showSchedule/)
  const showNode = app.slice(app.indexOf('function showNode('), app.indexOf('\nfunction filter()'))
  assert.match(showNode, /nodeWorkerActions/)
  assert.match(showNode, /submit\('scan', \{ nodes: \[n\.uuid\] \}\)/)
  assert.match(showNode, /submit\('doctor', \{ nodes: \[n\.uuid\] \}\)/)
  assert.match(showNode, /switchControl\(\s*'定时扫描'/)
  assert.match(showNode, /submit\('schedule', \{ nodes: \[n\.uuid\], enabled: next, keepDrawer: true \}\)/)
  assert.doesNotMatch(showNode, /最近检测|目标 v/)
  assert.match(showNode, /submit\('version', \{ nodes: \[n\.uuid\] \}\)/)
  assert.match(showNode, /showDeployment\('deploy', \[n\], n\.uuid\)/)
  assert.match(showNode, /showDeployment\('upgrade', \[n\], n\.uuid\)/)
  assert.match(showNode, /drawer\(n\.name, \[status, workerActions, tabs, area\]/)
  assert.match(showNode, /filters\.outdated\(n\)/)
  assert.match(showNode, /!installable\(n\)/)
})

test('management page syncs Komari Radix theme tokens and preserves accessible controls', () => {
  const app = fs.readFileSync(path.join(plugin, 'pages/app.js'), 'utf8')
  const style = fs.readFileSync(path.join(plugin, 'pages/style.css'), 'utf8')
  const index = fs.readFileSync(path.join(plugin, 'pages/index.html'), 'utf8')
  assert.match(app, /function initHostThemeSync\(\)/)
  assert.match(app, /HOST_RADIX_TOKENS/)
  assert.match(app, /--accent-contrast/)
  assert.match(app, /--color-panel-solid/)
  assert.match(app, /role', 'tabpanel'/)
  assert.match(app, /aria-controls', 'nodeTabPanel'/)
  assert.match(app, /ArrowRight/)
  assert.match(app, /focusId: 'open-' \+ n\.uuid/)
  assert.match(style, /:root\[data-theme="dark"\]/)
  assert.match(style, /prefers-reduced-motion: reduce/)
  assert.match(style, /select option/)
  assert.doesNotMatch(style, /\.toolbar \.actionGroup \{ grid-template-columns: repeat\(4/)
  assert.match(index, /id="selectionBadge"/)

  const fnMatch = app.match(/function readStoredAppearance\(\) \{[\s\S]*?\n\}/)
  assert.ok(fnMatch, 'missing readStoredAppearance helper')
  const runAppearance = (stored) =>
    require('node:vm').runInNewContext('(' + fnMatch[0] + ')()', {
      localStorage: { getItem: () => stored },
    })
  assert.equal(runAppearance('"dark"'), 'dark')
  assert.equal(runAppearance('"light"'), 'light')
  assert.equal(runAppearance('dark'), 'dark')
  assert.equal(runAppearance('"invalid"'), 'system')
  assert.equal(runAppearance(null), 'system')
})

test('legacy setup records stay readable across reload but expose no authorization endpoint',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    h.config.workerDownloadPrefix = mirror
    await h.request('/nodes')
    const { run_id } = await h.request('/deployments', upgrade)
    await h.tick()
    h.complete(h.tasks[0], 'PATCHKIT-DEPLOY/1 SETUP_REQUIRED 1002\n')
    await h.tick(2500)
    h.config.workerDownloadPrefix = defaultPrefix
    h.reload()
    await h.request('/nodes')
    const row = h.svc.run(run_id)[0]
    assert.equal(row.status, 'skipped')
    assert.equal(row.setup_required, true)
    assert.equal(row.error, null)
    assert.equal(row.agent_uid, 1002)
    assert.equal(row.worker_version, null)
    assert.equal(h.svc.describe(h.nodes[A]).worker.status, 'unknown')
    assert.equal(h.svc.describe(h.nodes[A]).last.setup_required, true)
    assert.equal(h.svc.history(A)[0].setup_required, true)
    assert.equal(h.hasRoute('GET', '/nodes/' + A + '/worker-setup'), false)
    assert.equal(h.hasRoute('GET', '/nodes/' + A + '/logs'), true)
    assert.equal(h.tasks.length, 1)
    await h.request('/nodes')
    const second = await h.request('/deployments', upgrade)
    await h.tick()
    h.complete(h.tasks[1], 'PATCHKIT-DEPLOY/1 DEPLOY_PERMISSION 1002 DIRECTORY\n', 1)
    await h.tick(2500)
    const failed = h.svc.run(second.run_id)[0]
    assert.equal(failed.status, 'failed')
    assert.equal(failed.error, 'DEPLOY_PERMISSION')
    assert.equal(failed.deployment_step, 'DIRECTORY')
    assert.equal(failed.agent_uid, 1002)
    assert.equal(failed.setup_required, undefined)
    assert.equal(h.svc.describe(h.nodes[A]).worker.status, 'unknown')
  })

test('legacy upgrade setup records preserve the installed version and auto-retry pause',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.start()
    h.complete(h.tasks[0], { ...previousScan, collector_version: '0.1.4' })
    await h.tick(2500)
    const { run_id } = await h.request('/upgrades', upgrade)
    await h.tick()
    h.complete(h.tasks[1], 'PATCHKIT-UPGRADE/1 SETUP_REQUIRED 1003')
    await h.tick(2500)
    h.reload()
    await h.request('/nodes')
    const state = h.svc.describe(h.nodes[A])
    assert.equal(state.last.setup_required, true)
    assert.equal(state.worker.version, '0.1.4')
    assert.equal(state.worker.auto_blocked, true)
    assert.equal(h.svc.run(run_id)[0].agent_uid, 1003)
    assert.equal(h.hasRoute('GET', '/nodes/' + A + '/worker-setup'), false)
    await h.start({ ...body, action: 'version' })
    h.complete(h.tasks.at(-1), deployment.version)
    await h.tick(2500)
    assert.equal(h.svc.describe(h.nodes[A]).worker.auto_blocked, false)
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
    assert.ok(task.command.includes('/opt/komari/patchkit-agent'))
    assert.ok(task.command.includes('--version'))
    const busy = await h.request('/scans', body)
    assert.equal(h.svc.run(busy.run_id)[0].error, 'BUSY')
    h.reload()
    h.complete(task, 'PATCHKIT-DEPLOY/1 OK ' + deployment.digest + ' 1002\n')
    await h.tick(2500)
    assert.equal(h.svc.run(result.run_id)[0].status, 'success')
    assert.equal(h.svc.run(result.run_id)[0].agent_uid, 1002)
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

test('failed deployment diagnostics survive reload and stay with the batch',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.request('/nodes')
    const { run_id } = await h.request('/deployments', { nodes: [A], confirmed: true })
    await h.tick()
    h.complete(h.tasks[0],
      'PATCHKIT-DEPLOY/1 DEPLOY_DOWNLOAD 1002 DOWNLOAD\n' +
      'PATCHKIT-LOG/1 [DOWNLOAD] curl failed (exit 22): returned error 404\n', 1)
    await h.tick(2500)
    const expected = ['[DOWNLOAD] curl failed (exit 22): returned error 404']
    const row = h.svc.run(run_id)[0]
    assert.equal(row.error, 'DEPLOY_DOWNLOAD')
    assert.deepEqual(row.deployment_log, expected)
    assert.deepEqual(h.svc.describe(h.nodes[A]).last.deployment_log, expected)
    h.reload()
    await h.request('/nodes')
    assert.deepEqual(h.svc.run(run_id)[0].deployment_log, expected)
    assert.deepEqual(h.svc.history(A)[0].deployment_log, expected)
  })

test('diagnosed deployment failures preserve the last confirmed Worker version',
  { skip: !deployment.digest }, async (t) => {
    const h = harness(t)
    await h.start()
    h.complete(h.tasks[0], oldScan)
    await h.tick(2000)
    const { run_id } = await h.request('/upgrades', upgrade)
    await h.tick()
    h.complete(h.tasks.at(-1),
      'PATCHKIT-UPGRADE/1 DEPLOY_FAILED 1000 DOCTOR\nPATCHKIT-LOG/1 [DOCTOR] doctor failed\n', 1)
    await h.tick(2000)
    const row = h.svc.run(run_id)[0]
    assert.equal(row.error, 'DEPLOY_FAILED')
    assert.deepEqual(row.deployment_log, ['[DOCTOR] doctor failed'])
    const worker = h.svc.describe(h.nodes[A]).worker
    assert.equal(worker.version, '0.1.1')
    assert.equal(worker.auto_blocked, true)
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
  // Blank origin uses the browser's site URL (Origin) automatically, so a
  // missing Sec-Fetch-Site header is accepted while Referer still matches.
  assert.equal((await api('/scans', body, principal, { 'sec-fetch-site': undefined })).status, 202)
  h.config.origin = origin
  h.reload()
  await api('/nodes')
  assert.equal((await api('/scans', body, principal, {
    origin: 'https://attack.invalid', referer: 'https://attack.invalid/admin', 'sec-fetch-site': undefined,
  })).status, 403)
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
    // Collector-reported failures trigger one automatic diagnostic doctor.
    const autoDoctor = h.tasks.findLast((t) =>
      t.command === expectedCommand('doctor') && t.results[0].finished_at === null)
    if (autoDoctor) {
      assert.equal(h.svc.history(A)[0].action, 'doctor')
      assert.equal(h.svc.history(A)[0].source, 'auto')
      h.complete(autoDoctor, currentDoctor)
      await h.tick(2000)
      assert.equal(h.svc.history(A)[0].status, 'success')
    }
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

test('manual schedule timing, jitter, locks, expiry and retention preserve last success', async (t) => {
  const h = harness(t)
  await h.tick(7 * 3600000)
  assert.equal(h.tasks.length, 0)
  await h.request('/nodes')
  await h.request('/schedule', { nodes: [A], enabled: false })
  await h.request('/schedule', { nodes: [B], enabled: true })
  h.reload()
  await h.tick(6 * 3600000 - 1)
  assert.equal(h.tasks.length, 0)
  await h.tick(900002)
  assert.equal(h.tasks.length, 1)
  assert.equal(h.tasks[0].clients[0], B)
  assert.equal(h.svc.history(B)[0].source, 'schedule')
  h.complete(h.tasks[0], currentScan)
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
  h.complete(h.tasks[0], currentScan)
  await h.tick(1000)
  assert.equal(h.svc.history(pending)[0].error, 'SCHEDULE_DISABLED')
  await h.tick(3600001)
  assert.equal(h.svc.describe(h.nodes[waiting]).stale, true)
  assert.equal(h.tasks.length, 1)
})

test('service restarts remain separate from package hints, reboot state and the Worker exit code', async t => {
  const h = harness(t)
  assert.equal(h.svc.describe(h.nodes[A]).restart_services, null)
  const first = await h.start()
  h.complete(h.tasks[0], currentScan, 0, 'PATCHKIT-SERVICES/1 needrestart ok none 0 ssh.service app@2.service\n')
  await h.tick(2500)
  h.reload()
  await h.request('/nodes')
  const row = h.svc.run(first)[0]
  assert.equal(row.status, 'success')
  const report = { status: 'ok', source: 'needrestart', reason: null, truncated: false,
    services: ['ssh.service', 'app@2.service'], checked_at: row.finished_at }
  assert.deepEqual(row.restart_services, report)
  assert.deepEqual(h.svc.describe(h.nodes[A]).restart_services, report)
  assert.equal(h.svc.describe(h.nodes[A]).latest.reboot_required, currentScan.reboot_required)
  assert.equal(h.svc.packages(A).payload.restart_services, undefined)
  const next = await h.start()
  h.complete(h.tasks[1], currentScan, 0, 'PATCHKIT-SERVICES/1 dnf ok none 0 <script>.service\n')
  await h.tick(2500)
  assert.equal(h.svc.run(next)[0].status, 'success')
  assert.equal(h.svc.describe(h.nodes[A]).restart_services.reason, 'invalid')
  assert.deepEqual(h.svc.history(A)[1].restart_services, report)
  const third = await h.start()
  h.complete(h.tasks[2], error, 1, 'PATCHKIT-SERVICES/1 dnf5 partial permission 1 dbus.service\n')
  await h.tick(2500)
  h.reload()
  await h.request('/nodes')
  assert.equal(h.svc.run(third)[0].error, error.error.code)
  assert.equal(h.svc.describe(h.nodes[A]).latest.snapshot_id, next)
  assert.deepEqual(h.svc.describe(h.nodes[A]).restart_services.services, ['dbus.service'])
  assert.equal(h.svc.describe(h.nodes[A]).restart_services.status, 'partial')
})

test('service frames reject duplicate, malformed and overlong names or inconsistent states', () => {
  for (const tail of ['dnf ok none 0 a.service a.service', 'dnf ok none 0 /bad.service',
    'unknown ok none 0', 'dnf ok permission 0', 'none failed failed 0 ssh.service',
    'needrestart ok none 0 ' + 'a'.repeat(249) + '.service',
    'dnf ok none 0 ' + Array.from({ length: 65 }, (_, i) => 's' + i + '.service').join(' ')])
    assert.equal(parseServices('PATCHKIT-SERVICES/1 ' + tail), null, tail)
})

test('limits are pinned per run and expanded snapshots remain readable after lowering the limit', async (t) => {
  const h = harness(t)
  const compact = require('../doc/examples/apt-v2.json')
  const packages = Array.from({ length: 900 }, (_, i) => ({
    ...compact.packages[1], id: 'pkg-' + i + ';2:1.4;amd64;updates',
  }))
  const data = { ...compact, packages, counts: { updates: 900, security_marked: 0, unclassified: 900 } }
  const size = Buffer.byteLength('PATCHKIT/2 ' + JSON.stringify(data) + '\n')
  assert.ok(size > 64 * 1024 && size < 128 * 1024)
  h.config.maxOutputKiB = 128
  const run = await h.start()
  assert.equal(h.tasks[0].command, expectedCommand('scan', 128))
  h.config.maxOutputKiB = 64
  h.reload()
  h.complete(h.tasks[0], data)
  await h.tick(2000)
  assert.equal(h.svc.run(run)[0].status, 'success')
  const file = path.join(h.root, 'nodes', A, run + '.json')
  assert.ok(fs.statSync(file).size > 128 * 1024)
  h.reload()
  const next = await h.start()
  assert.equal(h.tasks[1].command, expectedCommand('scan', 64))
  h.complete(h.tasks[1], data)
  await h.tick(2000)
  assert.equal(h.svc.run(next)[0].error, 'OUTPUT_TOO_LARGE')
  assert.equal(h.svc.describe(h.nodes[A]).latest.snapshot_id, run)
  const page = await h.request('/nodes/' + A + '/packages', undefined, principal, {}, {
    snapshot_id: run, classification: 'unknown', page: '9', limit: '100',
  })
  assert.equal(page.total, 900)
  assert.equal(page.packages[99].name, 'pkg-899')
  assert.equal(page.packages[99].candidate, '2:1.4')
  assert.equal(page.packages[99].classification, 'unknown')
  assert.equal(page.packages[99].evidence, 'packagekit.info.normal')
})

test('invalid settings cannot inject command text and scheduled runs use the configured budget', async (t) => {
  const h = harness(t)
  h.config.maxOutputKiB = '128; echo bad'
  const run = await h.start()
  assert.equal(h.tasks[0].command, expectedCommand('scan'))
  h.complete(h.tasks[0])
  await h.tick(2000)
  assert.equal(h.svc.run(run)[0].status, 'success')
  Object.assign(h.config, { maxOutputKiB: 8192, intervalHours: 1, jitterMinutes: 0 })
  h.reload()
  await h.request('/nodes')
  await h.request('/schedule', { nodes: [A], enabled: true })
  await h.tick(3600000)
  assert.equal(h.tasks[1].command, expectedCommand('scan', 8192))
})

test('a pre-upgrade task without an output setting resumes with its original command', async (t) => {
  const h = harness(t)
  const run = await h.start()
  const file = path.join(h.root, 'runs', run + '.json')
  const stored = JSON.parse(fs.readFileSync(file))
  delete stored.data.maxOutputKiB
  delete stored.data.checkServices
  delete stored.data.entries[0].command_hash
  fs.writeFileSync(file, JSON.stringify(stored))
  h.tasks[0].command = '/opt/komari/patchkit/patchkit scan'
  h.reload()
  h.complete(h.tasks[0], { ...apt, collector_version: '0.1.1' })
  await h.tick(2000)
  assert.equal(h.svc.run(run)[0].status, 'success')
  assert.equal(h.tasks.length, 1)
  assert.equal(h.svc.packages(A).payload.collector_version, '0.1.1')
})
