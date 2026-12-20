'use strict'

const $ = (id) => document.getElementById(id)
const selected = new Set()
const PAGE = 50,
  PACKAGES = 25
let inventory = [],
  visible = [],
  page = 1,
  csrf,
  posting = false
let policy, workerDownloadUrl
let batch,
  timer,
  refreshId = 0,
  openedNode,
  returnFocus

const errors = {
  UNAUTHORIZED: '会话已过期，请重新登录 Komari。',
  FORBIDDEN: '需要管理员会话和相应的节点权限。',
  CSRF: '请求验证失败，请刷新列表并核对插件的同源设置。',
  NOT_FOUND: '记录不存在或已清理。',
  INVALID_REQUEST: '请求无效，请核对节点选择。',
  STORAGE_ERROR: '无法读写插件数据，请查看 Komari 日志。',
  RPC_UNAVAILABLE: '无法读取 Komari 节点信息，请稍后重试。',
  OFFLINE: '节点离线，已跳过。',
  BUSY: '节点已有任务，已跳过。',
  SCHEDULE_DISABLED: '已停用定时扫描，跳过排队任务。',
  NODE_REMOVED: '节点已移除。',
  TASK_MISMATCH: '任务或目标节点不匹配。',
  DISPATCH_FAILED: '任务下发失败，远端状态未知。',
  DISPATCH_UNKNOWN: '下发期间服务中断，远端状态未知。',
  MISSING_TASK_ID: '没有收到任务 ID，远端状态未知。',
  SERVER_TIMEOUT: '等待回包超时，远端任务可能仍在运行。',
  REMOTE_DISABLED: 'Agent 已禁用远程任务。',
  DEPLOY_UNAVAILABLE: '当前插件缺少配套采集器的构建信息，请使用 GitHub Release 中的插件包。',
  DEPLOY_UNSUPPORTED: '仅支持在 Linux amd64 节点上安装采集器。',
  DEPLOY_PERMISSION: '请检查 Komari Agent 的 root 权限、安装目录的所有者和写入权限。',
  DEPLOY_INVALID_PREFIX: '下载地址无效。请在插件设置中填写有效的 HTTPS 下载目录，或清空「Worker 二进制下载地址前缀」以恢复默认值。',
  DEPLOY_DOWNLOAD: '下载采集器失败，请确认节点已安装 curl，并能访问配置的下载地址和对应版本文件。',
  DEPLOY_CHECKSUM: '采集器未通过 SHA-256 校验，已停止安装。',
  DEPLOY_FAILED: '采集器安装失败，请检查节点架构、目标目录和磁盘空间。',
  START_FAILED: '采集器未能启动。请先勾选节点并点击「安装采集器」，或检查安装路径和执行权限。',
  GI_MISSING: '旧版采集器无法加载 PyGObject，请升级为原生采集器。',
  TYPELIB_MISSING: '旧版采集器缺少 PackageKitGlib 类型库，请升级为原生采集器。',
  BUS_UNAVAILABLE: '无法连接系统 D-Bus，请检查节点上的系统总线和 Agent 的访问权限。',
  SERVICE_UNAVAILABLE: '无法读取 PackageKit 服务状态，请确认节点已安装 PackageKit，且系统 D-Bus 能激活该服务。',
  BACKEND_UNSUPPORTED: '暂不支持当前 PackageKit 后端。',
  QUERY_UNSUPPORTED: '当前后端不支持查询更新。',
  NOT_AUTHORIZED: 'PackageKit 拒绝了 Agent 的请求。',
  TRANSACTION_FAILED: 'PackageKit 事务失败。',
  PACKAGE_INVALID: 'PackageKit 返回了无效的软件包信息。',
  TIMEOUT: '采集器执行超时。',
  INTERNAL_ERROR: '采集器发生内部错误。',
  INVALID_ACTION: '采集器不支持此操作。',
  OUTPUT_TOO_LARGE: '回包超过任务的大小上限，请检查节点输出及插件设置中的「单节点回包上限」。',
  MISSING_RESULT: '没有收到有效的采集结果。',
  DUPLICATE_RESULT: '收到重复结果。',
  UNSUPPORTED_PROTOCOL: '采集器或协议版本不兼容。',
  INVALID_RESULT: '采集结果未通过校验。',
  ACTION_MISMATCH: '返回的操作与请求不匹配。',
  EXIT_MISMATCH: '退出码与采集结果不一致。',
}
const explain = (code) =>
  errors[code] ? errors[code] + ' (' + code + ')' : '请求失败，请检查连接并刷新列表。'
const running = (e) => ['pending', 'sending', 'waiting'].includes(e?.status)
const actionNames = { scan: '检查更新', doctor: '节点自检', deploy: '安装采集器' }
const activity = { scan: '扫描', doctor: '自检', deploy: '安装' }
const afterDeploy = '请勾选安装成功的节点，运行「节点自检」。'
const filters = {
  all: () => true,
  error: (n) => ['failed', 'unknown', 'timeout'].includes(n.last?.status),
  stale: (n) => n.stale,
  security: (n) => n.latest?.counts.security_marked > 0,
  unchecked: (n) => !n.latest,
  running: (n) => running(n.last),
  scheduled: (n) => n.scheduled,
  offline: (n) => n.online === false,
}

async function api(path, body) {
  const options = { cache: 'no-store', credentials: 'same-origin', redirect: 'error' }
  if (body) {
    options.method = 'POST'
    options.headers = { 'Content-Type': 'application/json', 'X-PatchKit-CSRF': csrf }
    options.body = JSON.stringify(body)
  }
  const response = await fetch('/api/patchkit/v1' + path, options)
  const data = await response.json()
  if (!response.ok) throw new Error(data.error)
  return data
}

// append() inserts all strings as text, including node names and package IDs.
function el(tag, cls, ...children) {
  const item = document.createElement(tag)
  item.className = cls
  item.append(...children)
  return item
}
const meta = (text) => el('small', 'meta', text)
const cell = (...items) => el('td', '', ...items)
function button(label, handler, cls = '', disabled = false) {
  const b = el('button', cls, label)
  b.disabled = disabled
  b.onclick = handler
  return b
}
function date(value, short = false) {
  if (!value) return '未知'
  const str = new Date(value).toLocaleString('sv-SE', { hour12: false })
  return short ? str.slice(5, 16) : str
}
function security(counts) {
  return counts.unclassified && !counts.security_marked ? '未知' : counts.security_marked
}
function badge(e) {
  if (!e) return el('span', 'meta', '未检查')
  const action = activity[e.action]
  const status = {
    pending: '排队中',
    sending: '下发中',
    waiting: action + '中',
    success: action + '成功',
    failed: action + '失败',
    skipped: '已跳过',
    unknown: '状态未知',
    timeout: '等待超时',
  }
  const color = running(e)
    ? 'blue'
    : e.status === 'success'
      ? 'good'
      : e.status === 'skipped'
        ? 'warn'
        : 'bad'
  const mark = el('span', 'badge ' + color, status[e.status])
  if (e.error) mark.title = explain(e.error)
  return mark
}
function pager(container, current, size, total, unit, change) {
  container.replaceChildren(meta('共 ' + total + ' ' + unit))
  const pages = Math.ceil(total / size)
  if (pages > 1)
    container.append(
      button('上一页', () => change(current - 1), 'push', current === 1),
      meta(current + ' / ' + pages),
      button('下一页', () => change(current + 1), '', current === pages)
    )
}

function updateSelection() {
  const count = selected.size
  $('selection').textContent = posting ? '正在提交…' : count ? '已选 ' + count + ' 台' : '请先勾选节点'
  $('clear').hidden = !count || posting
  for (const id of ['scan', 'doctor', 'schedule', 'deploy']) $(id).disabled = !count || posting || !csrf
  $('all').disabled = !visible.length || posting || !csrf
  const checked = visible.filter((n) => selected.has(n.uuid)).length
  $('all').checked = checked > 0 && checked === visible.length
  $('all').indeterminate = checked > 0 && checked < visible.length
  for (const box of $('rows').querySelectorAll('input')) {
    box.checked = selected.has(box.value)
    box.disabled = posting || !csrf
    box.closest('tr').classList.toggle('selected', box.checked)
  }
}
function nodeRow(n) {
  const box = el('input', '')
  box.type = 'checkbox'
  box.id = 'check-' + n.uuid
  box.value = n.uuid
  box.setAttribute('aria-label', '选择 ' + n.name)
  box.onchange = () => {
    if (box.checked) selected.add(n.uuid)
    else selected.delete(n.uuid)
    updateSelection()
  }
  const open = button('›', () => showNode(n), 'icon arrow')
  open.id = 'open-' + n.uuid
  open.setAttribute('aria-label', '查看 ' + n.name + ' 详情和历史')
  const state = n.online == null ? '连接未知' : n.online ? '在线' : '离线'
  const title = cell(
    el('bdi', 'name', n.name),
    meta([state, n.group, n.scheduled && '定时'].filter(Boolean).join(' · '))
  )
  title.title = n.uuid
  const latest = n.latest,
    counts = latest?.counts
  const last = cell(latest ? date(latest.received_at, true) : '未检查')
  if (latest) last.title = date(latest.received_at)
  if (n.stale) last.append(el('small', 'warn', '已过期'))
  const marked = cell(counts ? security(counts) : '—')
  if (counts?.security_marked) marked.className = 'purple'
  const result = cell(badge(n.last))
  if (n.last?.error) result.append(meta(date(n.last.finished_at, true)))
  const updates = cell(counts?.updates ?? '—')
  if (latest?.truncated) updates.append(el('small', 'warn', '明细截断'))
  const row = el(
    'tr',
    '',
    el('td', 'check', el('label', '', box)),
    title,
    cell((latest?.backend || n.doctor?.backend || '未知').toUpperCase()),
    updates,
    marked,
    cell(latest ? (latest.reboot_required ? '是' : '未知') : '—'),
    last,
    result,
    cell(open)
  )
  row.onclick = (event) => {
    if (!event.target.closest('.check,button')) open.click()
  }
  return row
}
function renderList() {
  for (const btn of document.querySelectorAll('[data-filter]')) {
    const key = btn.dataset.filter
    const total = inventory.filter(filters[key]).length
    const unknown =
      key === 'security' &&
      !total &&
      (!inventory.some((n) => n.latest) || inventory.some((n) => n.latest?.counts.unclassified))
    btn.querySelector('strong').textContent = unknown ? '未知' : total
    btn.disabled = false
    btn.setAttribute('aria-pressed', key === $('status').value)
  }
  const q = $('search').value.trim().toLowerCase()
  const matches = inventory.filter(
    (n) =>
      filters[$('status').value](n) &&
      (!$('group').value || 'g:' + n.group === $('group').value) &&
      (n.name.toLowerCase().includes(q) || n.uuid.includes(q))
  )
  // The default order comes from /nodes: errors, stale, security, others.
  if ($('sort').value === 'updates')
    matches.sort((a, b) => (b.latest?.counts.updates ?? -1) - (a.latest?.counts.updates ?? -1))
  if ($('sort').value === 'name') matches.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  page = Math.min(page, Math.ceil(matches.length / PAGE) || 1)
  visible = matches.slice((page - 1) * PAGE, page * PAGE)
  // A status change can move rows between pages during a background refresh.
  for (const id of selected) if (!visible.some((n) => n.uuid === id)) selected.delete(id)
  const focus = document.activeElement.id
  $('rows').replaceChildren(...visible.map(nodeRow))
  $('empty').hidden = !!visible.length
  $('empty').textContent = inventory.length
    ? '没有符合筛选条件的节点。'
    : '暂无节点，请先在 Komari 中接入 Agent。'
  pager($('pagination'), page, PAGE, matches.length, '台', (p) => {
    page = p
    selected.clear()
    renderList()
    $('listTitle').scrollIntoView()
  })
  updateSelection()
  if (focus && !document.activeElement.id) $(focus)?.focus({ preventScroll: true })
}
function warn(reason) {
  $('warning').hidden = !reason
  $('warning').textContent = reason || ''
}
async function refresh() {
  clearTimeout(timer)
  const id = ++refreshId
  $('refresh').disabled = true
  try {
    const data = await api('/nodes')
    if (id !== refreshId) return
    inventory = data.nodes
    policy = data.policy
    workerDownloadUrl = data.workerDownloadUrl
    csrf = data.csrf
    const group = $('group').value
    const groups = [...new Set(inventory.map((n) => n.group))].sort()
    $('group').replaceChildren(
      new Option('全部分组', ''),
      ...groups.map((g) => new Option(g || '未分组', 'g:' + g))
    )
    if (groups.some((g) => 'g:' + g === group)) $('group').value = group
    renderList()
    if ($('drawer').open && openedNode) {
      const updated = inventory.find((n) => n.uuid === openedNode.uuid)
      if (!updated) $('drawer').close()
      else if (
        updated.last?.run_id !== openedNode.last?.run_id ||
        updated.last?.status !== openedNode.last?.status ||
        updated.stale !== openedNode.stale
      ) {
        showNode(updated)
      }
    }
    $('refreshed').textContent = '列表更新于 ' + date(Date.now()).slice(-8)
    warn()
    if (batch && !batch.done) {
      const current = batch
      const { entries } = await api('/runs/' + current.id)
      if (id !== refreshId || current !== batch) return
      current.entries = entries
      const finished = entries.filter((e) => !running(e)).length
      const ok = entries.filter((e) => e.status === 'success').length
      const skip = entries.filter((e) => e.status === 'skipped').length
      current.done = finished === entries.length
      $('progressText').textContent =
        current.name +
        ' · 已结束 ' +
        finished +
        '/' +
        entries.length +
        '，成功 ' +
        ok +
        '，异常 ' +
        (finished - ok - skip) +
        '，跳过 ' +
        skip +
        (current.action === 'deploy' && current.done && ok ? '。' + afterDeploy : '')
      $('results').hidden = false
      $('results').textContent = current.done ? '查看结果' : '查看进度'
      if ($('drawer').open && $('body').dataset.run === current.id) showBatch()
    }
  } catch (err) {
    if (id !== refreshId) return
    warn(explain(err.message))
    if (!csrf) $('empty').textContent = '无法加载节点，请刷新列表。'
    if (['UNAUTHORIZED', 'FORBIDDEN'].includes(err.message)) {
      csrf = null
      $('drawer').close()
      selected.clear()
      inventory = []
      batch = null
      $('progress').hidden = true
      renderList()
      $('empty').textContent = '无法加载节点，请刷新列表。'
    }
  } finally {
    if (id === refreshId) {
      $('refresh').disabled = false
      const fast = inventory.some(filters.running) || (batch && !batch.done)
      if (!document.hidden) timer = setTimeout(refresh, fast ? 4000 : 60000)
    }
  }
}

async function submit(action, { nodes = [...selected], enabled, confirmed } = {}) {
  if (posting || !nodes.length || (action === 'deploy' && confirmed !== true)) return
  posting = true
  $('submitError').hidden = true
  updateSelection()
  try {
    if (action === 'schedule') {
      await api('/schedule', { nodes, enabled })
      $('drawer').close()
      batch = null
      $('progressText').textContent =
        '已为 ' + nodes.length + ' 台节点' + (enabled ? '启用' : '停用') + '定时扫描'
    } else {
      const { run_id } = action === 'deploy'
        ? await api('/deployments', { nodes, confirmed })
        : await api('/scans', { nodes, action })
      if (action === 'deploy') $('drawer').close()
      batch = { id: run_id, action, name: actionNames[action] }
      $('progressText').textContent = batch.name + '已提交，等待任务进度…'
    }
    selected.clear()
    $('progress').hidden = false
    $('results').hidden = true
    await refresh()
  } catch (err) {
    $('drawer').close()
    const notice = $('submitError')
    notice.replaceChildren(
      explain(err.message),
      button(
        '关闭',
        () => {
          notice.hidden = true
        },
        'link push'
      )
    )
    notice.hidden = false
  } finally {
    posting = false
    updateSelection()
  }
}

function drawer(title, ...children) {
  openedNode = null
  $('title').textContent = title
  $('body').replaceChildren(...children)
  delete $('body').dataset.run
  if (!$('drawer').open) {
    returnFocus = document.activeElement.id
    $('body').scrollTop = 0
    $('drawer').showModal()
  }
}
function showDeployment() {
  // Freeze the exact targets shown here, even if a background refresh reorders the list.
  const targets = inventory.filter((n) => selected.has(n.uuid))
  if (!targets.length || posting || !csrf) return
  const url = workerDownloadUrl
  if (!url) {
    drawer(actionNames.deploy, el('p', 'notice warn', errors.DEPLOY_INVALID_PREFIX))
    return
  }
  const list = el('ul', 'schedule deployTargets')
  for (const n of targets) {
    const state = n.online === false ? '离线，将跳过' : n.online ? '在线' : '连接未知'
    list.append(el('li', '', el('bdi', 'name', n.name), meta(state + ' · ' + n.uuid)))
  }
  const cancel = button('取消', () => $('drawer').close(), 'push')
  const confirm = button('确认安装', () => {
    if (url !== workerDownloadUrl) return showDeployment()
    cancel.disabled = true
    confirm.disabled = true
    confirm.textContent = '正在提交…'
    submit('deploy', { nodes: targets.map((n) => n.uuid), confirmed: true })
  }, 'primary')
  drawer(
    actionNames.deploy,
    el('p', '', 'Komari Agent 将从以下地址下载 Linux amd64 采集器。'),
    el('code', 'notice', url),
    el('p', '', '校验 SHA-256 和版本号后，采集器将安装到以下路径。'),
    el('div', 'notice warn',
      el('code', 'deployPath', '/opt/komari/patchkit/patchkit'),
      'Agent 需要 root 权限。此路径下已有的采集器会被替换。'
    ),
    el('p', '', '此操作仅安装采集器。查询更新还需要节点提供系统 D-Bus 和 PackageKit 服务。安装后请运行「节点自检」。'),
    el('h3', 'deployTitle', '目标节点 · ' + targets.length + ' 台'),
    list,
    el('div', 'line', cancel, confirm)
  )
}
function showSchedule() {
  const nodes = inventory.filter((n) => selected.has(n.uuid))
  const list = el('ul', 'schedule')
  for (const n of nodes)
    list.append(el('li', '', n.name, meta(n.scheduled ? '下次扫描 ' + date(n.next_at) : '未启用')))
  const controls = el('div', 'line')
  function save(enabled) {
    for (const b of controls.children) b.disabled = true
    submit('schedule', { enabled, nodes: nodes.map((n) => n.uuid) })
  }
  controls.append(
    button(
      '停用',
      () => save(false),
      '',
      nodes.every((n) => !n.scheduled)
    ),
    button(
      '启用',
      () => save(true),
      'primary',
      nodes.every((n) => n.scheduled)
    )
  )
  const delay = policy.jitterMinutes ? '，随机延后 0 至 ' + policy.jitterMinutes + ' 分钟' : ''
  drawer(
    '定时扫描',
    el(
      'p',
      '',
      '仅修改以下 ' + nodes.length + ' 台节点。每 ' + policy.intervalHours + ' 小时检查一次' + delay + '。'
    ),
    list,
    controls
  )
}

function events(entries, history) {
  const list = el('div', 'events')
  for (const e of entries) {
    const name = history
      ? (e.source === 'schedule' ? '定时' : '手动') + (e.action === 'deploy' ? actionNames.deploy : activity[e.action])
      : inventory.find((n) => n.uuid === e.uuid)?.name || e.uuid
    const top = el('div', 'line', el('bdi', 'name', name), badge(e))
    if (history && e.snapshot_id) top.append(button('查看快照', () => history(e.snapshot_id), 'link push'))
    const event = el(
      'article',
      '',
      top,
      meta('提交 ' + date(e.created_at) + (e.finished_at ? ' · 结束 ' + date(e.finished_at) : '')),
      meta('批次 ' + e.run_id + (e.task_id ? ' · 任务 ' + e.task_id : ''))
    )
    if (e.error) event.append(el('p', 'bad', explain(e.error)))
    if (e.counts) event.append(el('p', '', totals(e.counts)))
    list.append(event)
  }
  if (!entries.length) list.append('暂无任务记录。')
  return list
}
function showBatch() {
  drawer(batch.name, events(batch.entries))
  $('body').dataset.run = batch.id
}
function totals(counts) {
  return (
    '可更新 ' + counts.updates + ' · 已标记安全 ' + security(counts) + ' · 分类未知 ' + counts.unclassified
  )
}
function capabilities(d) {
  if (!d) return el('p', 'meta', '暂无成功自检记录。请在节点清单中勾选节点并执行自检。')
  const items = el('dl', '')
  const labels = {
    query: '查询更新',
    refresh: '手动刷新',
    detail: '更新详情',
    simulate: '模拟',
    install: '安装',
  }
  for (const [key, label] of Object.entries(labels)) {
    const state = d.capabilities[key]
    items.append(el('dt', '', label), el('dd', '', state === 'unknown' ? '未知' : state ? '支持' : '不支持'))
  }
  return el(
    'div',
    '',
    el(
      'p',
      '',
      d.backend.toUpperCase() + ' · PackageKit ' + d.packagekit_version + ' · 采集器 ' + d.collector_version
    ),
    meta('最近自检成功 ' + date(d.received_at)),
    items
  )
}
function packageTable(rows) {
  const labels = ['软件包 / 架构', '已安装版本', '候选版本', '分类依据', '更新后重启建议']
  const restart = {
    none: '无需重启',
    application: '应用',
    session: '会话',
    system: '系统',
    'security-session': '会话（安全）',
    'security-system': '系统（安全）',
  }
  const body = el('tbody', '')
  for (const p of rows) {
    const repo = p.id.split(';')[3]
    const marked = p.classification === 'security'
    const row = el(
      'tr',
      '',
      cell(el('bdi', 'name', p.name), meta(p.arch + (repo ? ' · ' + repo : ''))),
      cell(...(p.installed.length ? p.installed : ['未知']).map((v) => el('code', '', v))),
      cell(el('code', '', p.candidate)),
      cell(
        el('span', marked ? 'purple' : '', marked ? '安全更新' : '未知'),
        meta(marked ? 'InfoEnum.SECURITY' : '后端未标记')
      ),
      cell(restart[p.restart] || '未知')
    )
    Array.from(row.cells).forEach((c, i) => {
      c.dataset.label = labels[i]
    })
    body.append(row)
  }
  return el('table', 'packages', el('thead', '', el('tr', '', ...labels.map((t) => el('th', '', t)))), body)
}

function showNode(n) {
  const path = '/nodes/' + n.uuid
  const tabs = el('div', 'line tabs')
  const area = el('div', '')
  const status = el(
    'div',
    '',
    meta(n.uuid + (n.scheduled ? ' · 下次扫描 ' + date(n.next_at) : ' · 未启用定时扫描'))
  )
  if (n.last)
    status.append(el('div', 'line last', badge(n.last), meta(date(n.last.finished_at || n.last.created_at))))
  if (n.last?.error) status.append(el('p', 'notice bad', explain(n.last.error)))
  if (n.last?.action === 'deploy' && n.last.status === 'success')
    status.append(el('p', 'notice good', '采集器已安装。请在节点清单中勾选本节点并运行「节点自检」。'))
  drawer(n.name, status, tabs, area)
  openedNode = n
  let request = 0
  async function view(tab, load) {
    const id = ++request
    for (const b of tabs.children) b.setAttribute('aria-pressed', b === tab)
    area.replaceChildren(meta('正在读取…'))
    try {
      const content = await load()
      if (id === request) area.replaceChildren(content)
    } catch (err) {
      if (id === request) area.replaceChildren(el('p', 'bad', explain(err.message)))
    }
  }
  function packages(snapshot = n.latest?.snapshot_id, p = 1, filter = '') {
    view(packagesTab, async () => {
      if (!snapshot) return meta('未检查。请在节点清单中勾选节点并检查更新。')
      const query = new URLSearchParams({ snapshot_id: snapshot, page: p, limit: PACKAGES })
      if (filter) query.set('classification', filter)
      const { snapshot: s, packages: rows, total } = await api(path + '/packages?' + query)
      const label =
        snapshot !== n.latest?.snapshot_id ? '历史快照' : n.stale ? '最近成功快照（已过期）' : '最近成功快照'
      const content = el(
        'div',
        '',
        el('h3', '', label + ' · ' + s.backend.toUpperCase()),
        meta('节点采集 ' + date(s.collected_at) + ' · 服务端接收 ' + date(s.received_at)),
        meta(
          '仓库元数据刷新 ' +
            date(s.metadata_refreshed_at) +
            ' · 当前系统需重启 ' +
            (s.reboot_required ? '是（' + s.reboot_source + '）' : '未知')
        )
      )
      if (s.truncated)
        content.append(
          el('p', 'notice warn', '清单达到回包上限，明细已截断。统计包含全部更新，筛选仅覆盖已返回的包。可在插件设置中提高上限后重新扫描。')
        )
      const select = el('select', 'push')
      select.setAttribute('aria-label', '按安全标记筛选软件包')
      select.append(
        new Option('全部分类', ''),
        new Option('安全更新', 'security'),
        new Option('分类未知', 'unknown')
      )
      select.value = filter
      select.onchange = () => packages(snapshot, 1, select.value)
      content.append(el('div', 'line subtotal', totals(s.counts), select))
      if (!rows.length) {
        const empty = !s.truncated && !s.counts.updates ? '本次未发现更新。' : '已返回的明细中没有匹配项。'
        content.append(el('p', 'meta', empty))
      } else {
        const footer = el('div', 'line footer')
        pager(footer, p, PACKAGES, total, '个包', (next) => {
          packages(snapshot, next, filter)
          $('body').scrollTop = 0
        })
        content.append(packageTable(rows), footer)
      }
      return content
    })
  }
  const packagesTab = button('软件包', () => packages())
  const doctorTab = button('自检能力', () => view(doctorTab, () => capabilities(n.doctor)))
  const historyTab = button('任务历史', () =>
    view(historyTab, async () => events((await api(path + '/history')).entries, packages))
  )
  tabs.append(packagesTab, doctorTab, historyTab)
  if (n.last?.action === 'doctor') doctorTab.click()
  else if (n.last?.action === 'deploy') historyTab.click()
  else packages()
}

function filter() {
  page = 1
  selected.clear()
  renderList()
}
$('refresh').onclick = refresh
$('search').oninput = filter
for (const id of ['status', 'group', 'sort']) $(id).onchange = filter
for (const btn of document.querySelectorAll('[data-filter]'))
  btn.onclick = () => {
    $('status').value = btn.dataset.filter
    filter()
  }
$('all').onchange = () => {
  selected.clear()
  if ($('all').checked) for (const n of visible) selected.add(n.uuid)
  updateSelection()
}
$('clear').onclick = () => {
  selected.clear()
  updateSelection()
}
$('scan').onclick = () => submit('scan')
$('doctor').onclick = () => submit('doctor')
$('deploy').onclick = showDeployment
$('schedule').onclick = showSchedule
$('results').onclick = showBatch
$('dismiss').onclick = () => {
  batch = null
  $('progress').hidden = true
}
$('close').onclick = () => $('drawer').close()
$('drawer').onclose = () => {
  if (returnFocus && !document.activeElement.id) $(returnFocus)?.focus({ preventScroll: true })
}
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else refresh()
})
refresh()
