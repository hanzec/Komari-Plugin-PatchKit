'use strict'

const $ = (id) => document.getElementById(id)
const selected = new Set()
const PAGE = 50,
  PACKAGES = 25
let inventory = [],
  visible = [],
  page = 1,
  csrf,
  posting = false,
  loaded = false
let policy, workerDownloadUrl, workerTargetVersion, workerUpgradeAvailable
let batch,
  timer,
  refreshId = 0,
  openedNode,
  returnFocus,
  backdropDown = false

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
  DEPLOY_FAILED: '采集器部署失败，请检查节点架构、目标目录、磁盘空间及是否有其他部署正在运行。',
  WORKER_UNKNOWN: '无法确认采集器版本，请先检测版本并核对安装路径和执行权限。',
  WORKER_CURRENT: '采集器已是目标版本，无需升级。',
  WORKER_NEWER: '采集器版本高于目标版本，已跳过降级。',
  WORKER_CHANGED: '节点上的采集器版本与预期不符或无法读取，请重新检测版本后再操作。',
  UPGRADE_ROLLED_BACK: '升级或自检未完成，已回滚到原版本。请先运行「节点自检」排查原因。',
  UPGRADE_ROLLBACK_FAILED: '自动回滚失败或有未处理的备份。请在节点上核对采集器和备份文件 .patchkit.previous。',
  AUTO_UPGRADE_DISABLED: '已停用自动升级，跳过排队任务。',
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
const actionNames = { scan: '检查更新', doctor: '节点自检', deploy: '安装采集器', version: '检测版本', upgrade: '升级采集器' }
const activity = { scan: '扫描', doctor: '自检', deploy: '安装', version: '版本检测', upgrade: '升级' }
const afterDeploy = '请勾选安装成功的节点，运行「节点自检」。'
const autoUpgradeScope = '仅定时扫描成功的节点会自动升级旧版采集器。'
const filters = {
  all: () => true,
  error: (n) => ['failed', 'unknown', 'timeout'].includes(n.last?.status),
  stale: (n) => n.stale,
  security: (n) => n.latest?.counts.security_marked > 0,
  unchecked: (n) => !n.latest,
  running: (n) => running(n.last),
  scheduled: (n) => n.scheduled,
  offline: (n) => n.online === false,
  outdated: (n) => n.worker?.status === 'outdated',
  unknownWorker: (n) => !n.worker || n.worker.status === 'unknown',
}
const installable = (n) => filters.unknownWorker(n) || n.worker.status === 'current'

function workerVersion(worker) {
  if (worker?.version) return 'v' + worker.version
  return worker?.checked_at ? '版本未知' : '未检测'
}
function workerBadge(worker) {
  if (worker?.status === 'current') return el('span', 'miniTag good', '已匹配')
  if (worker?.status === 'outdated') return el('span', 'miniTag warn', '待升级')
  if (worker?.status === 'newer') return el('span', 'miniTag blue', '高于目标')
  return el('span', 'meta', workerVersion(worker))
}
function renderWorkerBar() {
  const count = inventory.filter(filters.outdated).length
  $('outdated').textContent = '待升级 ' + count
  $('outdated').disabled = !csrf
  $('outdated').setAttribute('aria-pressed', $('status').value === 'outdated')
  $('workerTarget').textContent = '目标版本 ' + (workerTargetVersion ? 'v' + workerTargetVersion : '—')
  $('autoUpgrade').textContent = policy?.autoUpgradeWorker ? '自动升级已开启' : '自动升级已关闭'
  const hint = $('workerHint')
  if (!workerUpgradeAvailable)
    hint.textContent = workerDownloadUrl ? errors.DEPLOY_UNAVAILABLE : errors.DEPLOY_INVALID_PREFIX
  else hint.textContent = policy?.autoUpgradeWorker ? autoUpgradeScope : ''
  hint.hidden = !csrf || !hint.textContent
}

// Static SVG icon geometry (never interpolate dynamic data into SVG markup).
const ICONS = {
  alert: [['path', { d: 'M10 4a2.3 2.3 0 0 1 4 0l8 14a2 2 0 0 1-2 3H4a2 2 0 0 1-2-3ZM12 9v5M12 17v.2' }]],
  checkCircle: [['circle', { cx: '12', cy: '12', r: '9.5' }], ['path', { d: 'm8.5 12 2.4 2.4 4.8-4.8' }]],
  chevronRight: [['path', { d: 'm9 6 6 6-6 6' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '9.5' }], ['path', { d: 'M12 7v5l3 2' }]],
  calendar: [['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }], ['path', { d: 'M7 3v4M17 3v4M3 10h18' }]],
  shield: [['path', { d: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5ZM12 7v5M12 16v.1' }]],
  spinner: [['path', { d: 'M21 12a9 9 0 1 1-6.2-8.56' }]],
  restart: [['path', { d: 'M21 4v6h-6M21 10a9 9 0 1 0 2 5.6' }]],
}

function svgIcon(name, cls = '') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('aria-hidden', 'true')
  if (cls) svg.setAttribute('class', cls)
  for (const [tag, attrs] of ICONS[name] || []) {
    const node = document.createElementNS(ns, tag)
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v)
    svg.append(node)
  }
  return svg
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
  if (cls) item.className = cls
  item.append(...children)
  return item
}
const meta = (text) => el('small', 'meta', text)
const cell = (...items) => el('td', '', ...items)
function button(label, handler, cls = '', disabled = false) {
  const b = el('button', cls, label)
  b.type = 'button'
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
function backendTag(name) {
  const raw = (name || '').toLowerCase()
  const label = raw ? raw.toUpperCase() : '未知'
  const tag = el('span', 'backendTag', label)
  tag.dataset.family = raw.startsWith('apt') ? 'apt' : raw.startsWith('dnf') ? 'dnf' : 'unknown'
  return tag
}
function statusTone(e) {
  if (!e) return 'neutral'
  if (running(e)) return 'blue'
  if (e.status === 'success') return 'good'
  if (e.status === 'skipped') return 'warn'
  return 'bad'
}
function badge(e) {
  if (!e) return el('span', 'badge neutral', '未检查')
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
  const color = statusTone(e)
  const mark = el('span', 'badge ' + color + (running(e) ? ' is-running' : ''), status[e.status])
  if (e.error) mark.title = explain(e.error)
  return mark
}
function onlineText(online) {
  return online == null ? '连接未知' : online ? '在线' : '离线'
}
function onlineClass(online) {
  return online == null ? 'unknown' : online ? 'online' : 'offline'
}
function pager(container, current, size, total, unit, change) {
  container.replaceChildren(meta('共 ' + total + ' ' + unit))
  const pages = Math.ceil(total / size)
  if (pages > 1)
    container.append(
      button('上一页', () => change(current - 1), 'push', current === 1),
      el('span', 'pageIndicator', current + ' / ' + pages),
      button('下一页', () => change(current + 1), '', current === pages)
    )
}
function setLiveState(mode, text) {
  const wrap = $('refreshed')
  wrap.classList.remove('is-live', 'is-syncing', 'is-error')
  if (mode) wrap.classList.add('is-' + mode)
  $('refreshedText').textContent = text
}
function setProgressBanner(tone, iconName, text, { spin = false, segments = null } = {}) {
  const bar = $('progress')
  bar.classList.remove('blue', 'good', 'warn', 'bad')
  bar.classList.add(tone)
  $('progressIcon').replaceChildren(svgIcon(iconName, spin ? 'spin' : ''))
  $('progressText').textContent = text
  const track = $('progressBar')
  if (segments && segments.total > 0) {
    const { total, ok, bad, skip } = segments
    const pending = Math.max(0, total - ok - bad - skip)
    const pieces = [
      ['seg-good', ok],
      ['seg-bad', bad],
      ['seg-warn', skip],
      ['seg-run', pending],
    ].filter(([, count]) => count > 0)
    track.replaceChildren(
      ...pieces.map(([cls, count]) => {
        const seg = el('span', cls)
        seg.style.width = ((count / total) * 100).toFixed(2) + '%'
        return seg
      })
    )
    track.hidden = false
  } else {
    track.hidden = true
    track.replaceChildren()
  }
  bar.hidden = false
}

function updateSelection() {
  const count = selected.size
  $('toolbar').classList.toggle('has-selection', count > 0 && !posting)
  $('selection').textContent = posting ? '正在提交…' : count ? '已选 ' + count + ' 台' : '请先勾选节点'
  $('clear').hidden = !count || posting
  for (const id of ['scan', 'doctor', 'schedule', 'version']) $(id).disabled = !count || posting || !csrf
  const chosen = visible.filter((n) => selected.has(n.uuid))
  const unavailable = posting || !csrf || !workerUpgradeAvailable
  $('deploy').disabled = unavailable || !chosen.some(installable)
  $('upgrade').disabled = unavailable || !chosen.some(filters.outdated)
  $('all').disabled = !visible.length || posting || !csrf
  const checked = chosen.length
  $('all').checked = checked > 0 && checked === visible.length
  $('all').indeterminate = checked > 0 && checked < visible.length
  for (const box of $('rows').querySelectorAll('input')) {
    box.checked = selected.has(box.value)
    box.disabled = posting || !csrf
    box.closest('tr').classList.toggle('selected', box.checked)
  }
}
function updateSortHeaders() {
  const sort = $('sort').value
  for (const btn of document.querySelectorAll('.sortBtn')) {
    const th = btn.closest('th')
    if (btn.dataset.sort === 'name') th.setAttribute('aria-sort', sort === 'name' ? 'ascending' : 'none')
    else if (btn.dataset.sort === 'updates') th.setAttribute('aria-sort', sort === 'updates' ? 'descending' : 'none')
    else th.setAttribute('aria-sort', 'none')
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
  const open = el('button', 'icon arrow', svgIcon('chevronRight'))
  open.type = 'button'
  open.id = 'open-' + n.uuid
  open.setAttribute('aria-label', '查看 ' + n.name + ' 详情和历史')
  open.onclick = () => showNode(n)

  const stateLabel = onlineText(n.online)
  const metaTags = [el('span', 'meta', stateLabel)]
  if (n.group) metaTags.push(el('span', 'miniTag', n.group))
  if (n.scheduled) metaTags.push(el('span', 'miniTag blue', svgIcon('clock'), '定时'))
  const title = cell(
    el('div', 'nodeNameLine', el('span', 'statusDot ' + onlineClass(n.online)), el('bdi', 'name', n.name)),
    el('div', 'nodeMeta', ...metaTags)
  )
  title.title = n.uuid

  const latest = n.latest,
    counts = latest?.counts
  const last = el('td', 'timeCell', latest ? date(latest.received_at, true) : el('span', 'meta', '未检查'))
  if (latest) last.title = date(latest.received_at)
  if (n.stale) last.append(el('span', 'miniTag warn', '已过期'))

  let markedContent
  if (!counts) markedContent = el('span', 'numMuted', '—')
  else if (counts.security_marked > 0) markedContent = el('span', 'secPill', svgIcon('shield'), counts.security_marked)
  else if (counts.unclassified) markedContent = el('span', 'numMuted', '未知')
  else markedContent = el('span', 'numZero', '0')
  const marked = el('td', 'num', markedContent)

  const result = cell(badge(n.last))
  if (n.last?.error) {
    if (errors[n.last.error]) result.append(el('span', 'errHint', n.last.error))
    result.append(meta(date(n.last.finished_at, true)))
  }

  let updatesContent
  if (!counts) updatesContent = el('span', 'numMuted', '—')
  else if (counts.updates === 0) updatesContent = el('span', 'numZero', '0')
  else updatesContent = el('span', 'numStrong', counts.updates)
  const updates = el('td', 'num', updatesContent)
  if (latest?.truncated) updates.append(el('div', '', el('span', 'miniTag warn', '明细截断')))

  const rebootCell = cell(
    !latest
      ? el('span', 'numMuted', '—')
      : latest.reboot_required
        ? el('span', 'miniTag warn', svgIcon('restart'), '是')
        : el('span', 'numMuted', '未知')
  )
  const worker = el('td', 'workerCell')
  if (n.worker?.version) worker.append(workerVersion(n.worker))
  worker.append(workerBadge(n.worker))
  if (n.worker?.checked_at) worker.title = '最近确认 ' + date(n.worker.checked_at)
  if (n.worker?.auto_blocked) worker.append(el('span', 'miniTag bad', '自动升级暂停'))

  const row = el(
    'tr',
    '',
    el('td', 'check', el('label', '', box)),
    title,
    cell(backendTag(latest?.backend || n.doctor?.backend)),
    updates,
    marked,
    rebootCell,
    last,
    result,
    worker,
    cell(open)
  )
  row.onclick = (event) => {
    if (!event.target.closest('.check,button')) open.click()
  }
  return row
}
function renderEmptyState(filtered, failedLoad) {
  const empty = $('empty')
  if (failedLoad) {
    empty.replaceChildren(el('span', 'meta', '无法加载节点，请刷新列表。'))
    return
  }
  if (filtered) {
    empty.replaceChildren(
      el('span', 'meta', '没有符合筛选条件的节点。'),
      button('重置筛选', resetFilters, 'link')
    )
    return
  }
  empty.replaceChildren(el('span', 'meta', '暂无节点，请先在 Komari 中接入 Agent。'))
}
function renderList() {
  renderWorkerBar()
  const onlineCount = inventory.filter((n) => n.online === true).length
  const secPackages = inventory.reduce((sum, n) => sum + (n.latest?.counts.security_marked || 0), 0)
  for (const btn of document.querySelectorAll('[data-filter]')) {
    const key = btn.dataset.filter
    const total = inventory.filter(filters[key]).length
    const unknown =
      key === 'security' &&
      !total &&
      (!inventory.some((n) => n.latest) || inventory.some((n) => n.latest?.counts.unclassified))
    btn.querySelector('.metricValue').textContent = unknown ? '未知' : total
    btn.classList.toggle('has-value', !unknown && total > 0)
    const sub = btn.querySelector('.metricSub')
    let subText = ''
    if (key === 'all' && inventory.length) subText = onlineCount + ' 台在线'
    else if (key === 'stale' && policy) subText = '超过 ' + policy.staleHours + ' 小时'
    else if (key === 'security' && secPackages) subText = secPackages + ' 个包'
    sub.textContent = subText
    sub.hidden = !subText
    btn.disabled = false
    btn.setAttribute('aria-pressed', key === $('status').value)
  }

  const q = $('search').value.trim().toLowerCase()
  const statusVal = $('status').value
  const groupVal = $('group').value
  const hasFilters = Boolean(q || groupVal || statusVal !== 'all')
  $('searchWrap').classList.toggle('is-active', Boolean(q))
  $('group').classList.toggle('is-active', Boolean(groupVal))
  $('status').classList.toggle('is-active', statusVal !== 'all')
  $('resetFilters').hidden = !hasFilters

  const matches = inventory.filter(
    (n) =>
      filters[statusVal](n) &&
      (!groupVal || 'g:' + n.group === groupVal) &&
      (n.name.toLowerCase().includes(q) || n.uuid.includes(q))
  )
  // The default order comes from /nodes: errors, stale, security, others.
  if ($('sort').value === 'updates')
    matches.sort((a, b) => (b.latest?.counts.updates ?? -1) - (a.latest?.counts.updates ?? -1))
  if ($('sort').value === 'name') matches.sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))
  updateSortHeaders()

  page = Math.min(page, Math.ceil(matches.length / PAGE) || 1)
  visible = matches.slice((page - 1) * PAGE, page * PAGE)
  // A status change can move rows between pages during a background refresh.
  for (const id of selected) if (!visible.some((n) => n.uuid === id)) selected.delete(id)
  const focus = document.activeElement?.id
  $('rows').replaceChildren(...visible.map(nodeRow))
  $('empty').hidden = !!visible.length
  if (!visible.length) renderEmptyState(inventory.length > 0, !csrf && !inventory.length)
  pager($('pagination'), page, PAGE, matches.length, '台', (p) => {
    page = p
    selected.clear()
    renderList()
    $('listTitle').scrollIntoView()
  })
  updateSelection()
  if (focus && !document.activeElement?.id) $(focus)?.focus({ preventScroll: true })
}
function warn(reason) {
  const box = $('warning')
  box.hidden = !reason
  if (reason) box.replaceChildren(el('span', 'noticeIcon', svgIcon('alert')), el('span', '', reason))
  else box.replaceChildren()
}
async function refresh() {
  clearTimeout(timer)
  const id = ++refreshId
  $('refresh').disabled = true
  $('refresh').classList.add('is-loading')
  setLiveState('syncing', loaded ? '刷新中…' : '读取中…')
  try {
    const data = await api('/nodes')
    if (id !== refreshId) return
    loaded = true
    inventory = data.nodes
    policy = data.policy
    workerDownloadUrl = data.workerDownloadUrl
    workerTargetVersion = data.workerTargetVersion
    workerUpgradeAvailable = data.workerUpgradeAvailable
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
        updated.worker?.checked_at !== openedNode.worker?.checked_at ||
        updated.worker?.status !== openedNode.worker?.status ||
        updated.worker?.auto_blocked !== openedNode.worker?.auto_blocked ||
        updated.stale !== openedNode.stale
      ) {
        showNode(updated)
      }
    }
    setLiveState('live', '列表更新于 ' + date(Date.now()).slice(-8))
    warn()
    if (batch && !batch.done) {
      const current = batch
      const { entries } = await api('/runs/' + current.id)
      if (id !== refreshId || current !== batch) return
      current.entries = entries
      const finished = entries.filter((e) => !running(e)).length
      const ok = entries.filter((e) => e.status === 'success').length
      const skip = entries.filter((e) => e.status === 'skipped').length
      const bad = finished - ok - skip
      current.done = finished === entries.length
      const summaryText =
        current.name +
        ' · 已结束 ' +
        finished +
        '/' +
        entries.length +
        '，成功 ' +
        ok +
        '，异常 ' +
        bad +
        '，跳过 ' +
        skip +
        (current.action === 'deploy' && current.done && ok ? '。' + afterDeploy : '')
      const tone = !current.done ? 'blue' : bad > 0 ? 'bad' : skip > 0 ? 'warn' : 'good'
      const iconName = !current.done ? 'spinner' : bad > 0 ? 'alert' : 'checkCircle'
      setProgressBanner(tone, iconName, summaryText, {
        spin: !current.done,
        segments: { total: entries.length, ok, bad, skip },
      })
      $('results').hidden = false
      $('results').textContent = current.done ? '查看结果' : '查看进度'
      if ($('drawer').open && $('body').dataset.run === current.id) showBatch()
    }
  } catch (err) {
    if (id !== refreshId) return
    warn(explain(err.message))
    setLiveState('error', '刷新失败')
    if (!csrf) {
      $('rows').replaceChildren()
      $('empty').hidden = false
      renderEmptyState(false, true)
    }
    if (['UNAUTHORIZED', 'FORBIDDEN'].includes(err.message)) {
      csrf = null
      $('drawer').close()
      selected.clear()
      inventory = []
      batch = null
      $('progress').hidden = true
      renderList()
      $('empty').hidden = false
      renderEmptyState(false, true)
    }
  } finally {
    if (id === refreshId) {
      $('refresh').disabled = false
      $('refresh').classList.remove('is-loading')
      const fast = inventory.some(filters.running) || (batch && !batch.done)
      if (!document.hidden) timer = setTimeout(refresh, fast ? 4000 : 60000)
    }
  }
}

async function submit(action, { nodes = [...selected], enabled, confirmed } = {}) {
  const deployment = action === 'deploy' || action === 'upgrade'
  if (posting || !nodes.length || (deployment && confirmed !== true)) return
  posting = true
  $('submitError').hidden = true
  updateSelection()
  try {
    if (action === 'schedule') {
      await api('/schedule', { nodes, enabled })
      $('drawer').close()
      batch = null
      setProgressBanner(
        'good',
        'calendar',
        '已为 ' + nodes.length + ' 台节点' + (enabled ? '启用' : '停用') + '定时扫描'
      )
    } else {
      const { run_id } = deployment
        ? await api(action === 'upgrade' ? '/upgrades' : '/deployments', { nodes, confirmed })
        : await api('/scans', { nodes, action })
      if (deployment) $('drawer').close()
      batch = { id: run_id, action, name: actionNames[action] }
      setProgressBanner('blue', 'spinner', batch.name + '已提交，等待任务进度…', {
        spin: true,
        segments: { total: nodes.length, ok: 0, bad: 0, skip: 0 },
      })
    }
    selected.clear()
    $('results').hidden = true
    await refresh()
  } catch (err) {
    $('drawer').close()
    const notice = $('submitError')
    notice.replaceChildren(
      el('span', 'noticeIcon', svgIcon('alert')),
      el('span', '', explain(err.message)),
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

function drawer(title, children, { subtitle = '', footer = null } = {}) {
  openedNode = null
  $('title').textContent = title
  const sub = $('drawerSub')
  sub.textContent = subtitle
  sub.hidden = !subtitle
  $('body').replaceChildren(...children)
  const foot = $('drawerFoot')
  if (footer && footer.length) {
    foot.replaceChildren(...footer)
    foot.hidden = false
  } else {
    foot.replaceChildren()
    foot.hidden = true
  }
  delete $('body').dataset.run
  if (!$('drawer').open) {
    returnFocus = document.activeElement?.id
    $('body').scrollTop = 0
    $('drawer').showModal()
  }
}
function showDeployment(action) {
  const upgrading = action === 'upgrade'
  const chosen = inventory.filter((n) => selected.has(n.uuid))
  const targets = chosen.filter(upgrading ? filters.outdated : installable)
  if (!targets.length || posting || !csrf || !workerUpgradeAvailable) return
  // A background refresh can reorder nodes or load a new plugin configuration.
  const url = workerDownloadUrl
  const targetVersion = workerTargetVersion
  const token = csrf
  function unchanged(n) {
    const latest = inventory.find((item) => item.uuid === n.uuid)
    return latest && latest.name === n.name && latest.online === n.online &&
      latest.worker?.version === n.worker?.version && latest.worker?.status === n.worker?.status
  }
  const list = el('ul', 'schedule')
  for (const n of targets) {
    const state = n.online === false ? '当前离线，提交时复核' : n.online ? '在线' : '连接未知'
    const pillCls = n.online === false ? 'miniTag warn' : n.online ? 'miniTag good' : 'miniTag'
    const versions = workerVersion(n.worker) + ' → v' + targetVersion
    list.append(
      el(
        'li',
        '',
        el('div', 'scheduleItemMain', el('bdi', 'name', n.name), meta(n.uuid), el('code', '', versions)),
        el('span', pillCls, state)
      )
    )
  }
  const cancel = button('取消', () => $('drawer').close())
  const confirm = button(
    upgrading ? '确认升级' : '确认安装',
    () => {
      if (!workerUpgradeAvailable || url !== workerDownloadUrl || targetVersion !== workerTargetVersion ||
          csrf !== token || !targets.every(unchanged)) {
        drawer(actionNames[action], [
          el('p', 'notice warn', '节点信息或插件配置已变化。请关闭窗口，重新选择节点并核对下载地址和版本。'),
        ], { footer: [button('关闭', () => $('drawer').close())] })
        return
      }
      cancel.disabled = true
      confirm.disabled = true
      confirm.textContent = '正在提交…'
      submit(action, { nodes: targets.map((n) => n.uuid), confirmed: true })
    },
    'primary'
  )
  const skipped = chosen.length - targets.length
  drawer(
    actionNames[action],
    [
      el('p', 'deployLead', 'Komari Agent 将从以下地址下载 Linux amd64 采集器 v' + targetVersion + '。'),
      el('div', 'urlBox', el('code', '', url)),
      el('p', 'deployLead', '校验 SHA-256 和版本号后，Agent 会以 root 权限将采集器写入以下路径。'),
      el(
        'div',
        'notice warn',
        el('span', 'noticeIcon', svgIcon('alert')),
        el(
          'div',
          '',
          el('code', 'deployPath', '/opt/komari/patchkit/patchkit'),
          el('div', '', upgrading
            ? '只升级旧版本。升级后立即执行自检，若自检失败，将尝试回滚到原版本。'
            : '仅首次安装或重装同版本采集器。已有旧版本时，请先检测版本并使用「升级采集器」。')
        )
      ),
      el('p', 'meta deployLead', upgrading
        ? '自检需要节点的系统 D-Bus 和 PackageKit 服务。升级不会修改 Komari Agent 或系统软件包。'
        : '查询更新需要节点提供系统 D-Bus 和 PackageKit 服务。安装后请运行「节点自检」。'),
      ...(skipped ? [el('p', 'notice blue', '已排除 ' + skipped + ' 台' +
        (upgrading ? '未标记为待升级的节点。' : '已知版本与目标不同的节点。'))] : []),
      el('h3', 'deployTitle', '目标节点 · ' + targets.length + ' 台'),
      list,
    ],
    { footer: [cancel, confirm] }
  )
}
function showSchedule() {
  const nodes = inventory.filter((n) => selected.has(n.uuid))
  const token = csrf
  const autoUpgrade = policy.autoUpgradeWorker
  const list = el('ul', 'schedule')
  for (const n of nodes) {
    list.append(
      el(
        'li',
        '',
        el('div', 'scheduleItemMain', el('bdi', 'name', n.name), meta(n.scheduled ? '下次扫描 ' + date(n.next_at) : '未启用'))
      )
    )
  }
  const disableBtn = button('停用', () => save(false), '', nodes.every((n) => !n.scheduled))
  const enableBtn = button('启用', () => save(true), 'primary', nodes.every((n) => n.scheduled))
  function save(enabled) {
    if (token !== csrf || autoUpgrade !== policy.autoUpgradeWorker) return showSchedule()
    disableBtn.disabled = true
    enableBtn.disabled = true
    submit('schedule', { enabled, nodes: nodes.map((n) => n.uuid) })
  }
  const delay = policy.jitterMinutes ? '，随机延后 0 至 ' + policy.jitterMinutes + ' 分钟' : ''
  drawer(
    '定时扫描',
    [
      el('p', 'deployLead', '仅修改以下 ' + nodes.length + ' 台节点。每 ' + policy.intervalHours + ' 小时检查一次' + delay + '。'),
      ...(autoUpgrade ? [el('p', 'notice warn', '已开启采集器自动升级。' + autoUpgradeScope)] : []),
      list,
    ],
    { footer: [disableBtn, enableBtn] }
  )
}

function versionDetails(e) {
  const details = el('div', 'eventCounts')
  if (e.worker_from) details.append(el('span', 'miniTag', '原版本 v' + e.worker_from))
  if (e.worker_target) details.append(el('span', 'miniTag blue', '目标 v' + e.worker_target))
  if (e.worker_version) details.append(el('span', 'miniTag', '实际 v' + e.worker_version))
  if (e.action === 'upgrade') {
    if (e.status === 'success') details.append(el('span', 'miniTag good', '升级后自检通过'))
    if (e.error === 'UPGRADE_ROLLED_BACK') details.append(el('span', 'miniTag warn', '已回滚'))
    if (e.error === 'UPGRADE_ROLLBACK_FAILED') details.append(el('span', 'miniTag bad', '回滚失败'))
  }
  return details
}
function events(entries, history) {
  const list = el('div', 'events')
  for (const e of entries) {
    const source = e.source === 'manual' ? '手动' : e.action === 'upgrade' ? '自动' : '定时'
    const name = history
      ? source + actionNames[e.action]
      : inventory.find((n) => n.uuid === e.uuid)?.name || e.uuid
    const top = el('div', 'line', el('bdi', 'name', name), badge(e))
    if (history && e.snapshot_id) top.append(button('查看快照', () => history(e.snapshot_id), 'link push'))
    const event = el(
      'article',
      'eventCard ' + statusTone(e),
      top,
      el(
        'div',
        'eventMeta',
        meta('提交 ' + date(e.created_at) + (e.finished_at ? ' · 结束 ' + date(e.finished_at) : '')),
        el('small', 'meta', '批次 ', el('code', '', e.run_id), ...(e.task_id ? [' · 任务 ', el('code', '', e.task_id)] : []))
      )
    )
    if (e.action === 'upgrade' || e.worker_version || e.worker_target) event.append(versionDetails(e))
    if (e.error) event.append(el('div', 'eventError', explain(e.error)))
    if (e.counts) {
      event.append(
        el(
          'div',
          'eventCounts',
          el('span', 'miniTag', '可更新 ' + e.counts.updates),
          el('span', e.counts.security_marked > 0 ? 'miniTag purple' : 'miniTag', '安全标记 ' + security(e.counts)),
          el('span', 'miniTag', '分类未知 ' + e.counts.unclassified)
        )
      )
    }
    list.append(event)
  }
  if (!entries.length) {
    list.append(
      el(
        'div',
        'meta',
        '暂无任务记录。'
      )
    )
  }
  return list
}
function showBatch() {
  drawer(batch.name, [events(batch.entries)], {
    subtitle: '批次 ' + batch.id,
  })
  $('body').dataset.run = batch.id
}
function capabilities(d) {
  if (!d) return el('p', 'meta', '暂无成功自检记录。请在节点清单中勾选节点并执行自检。')
  const grid = el('div', 'capGrid')
  const labels = {
    query: '查询更新',
    refresh: '手动刷新',
    detail: '更新详情',
    simulate: '模拟',
    install: '安装',
  }
  for (const [key, label] of Object.entries(labels)) {
    const state = d.capabilities[key]
    const pill =
      state === 'unknown'
        ? el('span', 'badge neutral', '未知')
        : state
          ? el('span', 'badge good', '支持')
          : el('span', 'badge bad', '不支持')
    grid.append(el('div', 'capCard', el('span', 'capName', label), pill))
  }
  return el(
    'div',
    '',
    el(
      'div',
      'docHead',
      el(
        'div',
        'line',
        backendTag(d.backend),
        el('span', 'name', 'PackageKit ' + d.packagekit_version),
        el('span', 'miniTag', '采集器 ' + d.collector_version)
      ),
      meta('最近自检成功 ' + date(d.received_at))
    ),
    grid
  )
}
function restartBadge(value) {
  const map = {
    none: ['meta', '无需重启'],
    application: ['miniTag blue', '应用'],
    session: ['miniTag warn', '会话'],
    system: ['miniTag warn', '系统'],
    'security-session': ['miniTag bad', '会话（安全）'],
    'security-system': ['miniTag bad', '系统（安全）'],
  }
  const entry = map[value]
  if (!entry) return el('span', 'meta', '未知')
  return el('span', entry[0], entry[1])
}
function packageTable(rows) {
  const labels = ['软件包 / 架构', '已安装版本', '候选版本', '分类依据', '更新后重启建议']
  const body = el('tbody', '')
  for (const p of rows) {
    const repo = p.id.split(';')[3]
    const marked = p.classification === 'security'
    const verChip = (v, cls) => {
      const c = el('code', cls, v)
      c.title = v
      return c
    }
    const row = el(
      'tr',
      '',
      cell(el('bdi', 'name', p.name), meta(p.arch + (repo ? ' · ' + repo : ''))),
      cell(...(p.installed.length ? p.installed : ['未知']).map((v) => verChip(v, 'verChip'))),
      cell(verChip(p.candidate, 'verChip candidate')),
      cell(
        marked
          ? el('span', 'miniTag purple', svgIcon('shield'), '安全更新')
          : el('span', 'miniTag', '未知'),
        meta(marked ? 'InfoEnum.SECURITY' : '后端未标记')
      ),
      cell(restartBadge(p.restart))
    )
    Array.from(row.cells).forEach((c, i) => {
      c.dataset.label = labels[i]
    })
    body.append(row)
  }
  return el(
    'div',
    'pkgWrap',
    el('table', 'packages', el('thead', '', el('tr', '', ...labels.map((t) => el('th', '', t)))), body)
  )
}

function showNode(n) {
  const path = '/nodes/' + n.uuid
  const tabs = el('div', 'line tabs')
  tabs.setAttribute('role', 'tablist')
  const area = el('div', '')
  const status = el(
    'div',
    'nodeSummary',
    el('div', 'meta nodeMetaLine', n.uuid + (n.scheduled ? ' · 下次扫描 ' + date(n.next_at) : ' · 未启用定时扫描')),
    el(
      'div',
      'line',
      el('strong', '', '采集器' + (n.worker?.version ? ' ' + workerVersion(n.worker) : '')),
      workerBadge(n.worker),
      meta('目标 v' + workerTargetVersion),
      ...(n.worker?.checked_at ? [meta('最近检测 ' + date(n.worker.checked_at))] : [])
    )
  )
  if (n.worker?.auto_blocked) {
    status.append(el('p', 'notice warn', '此节点已暂停自动升级。请查看升级记录并重新检测版本，确认仍为旧版后可手动升级。'))
  }
  if (n.last) {
    status.append(el('div', 'line', badge(n.last), meta(date(n.last.finished_at || n.last.created_at))))
  }
  if (n.last?.error) {
    status.append(el('div', 'notice bad', el('span', 'noticeIcon', svgIcon('alert')), el('span', '', explain(n.last.error))))
  }
  if (n.last?.action === 'deploy' && n.last.status === 'success') {
    status.append(
      el(
        'div',
        'notice good',
        el('span', 'noticeIcon', svgIcon('checkCircle')),
        el('span', '', '采集器已安装。请在节点清单中勾选本节点并运行「节点自检」。')
      )
    )
  }
  drawer(n.name, [status, tabs, area], {
    subtitle: [onlineText(n.online), n.group].filter(Boolean).join(' · '),
  })
  openedNode = n
  let request = 0
  async function view(tab, load) {
    const id = ++request
    for (const b of tabs.children) b.setAttribute('aria-selected', b === tab ? 'true' : 'false')
    area.replaceChildren(meta('正在读取…'))
    try {
      const content = await load()
      if (id === request) area.replaceChildren(content)
    } catch (err) {
      if (id === request) area.replaceChildren(el('div', 'notice bad', el('span', 'noticeIcon', svgIcon('alert')), el('span', '', explain(err.message))))
    }
  }
  function packages(snapshot = n.latest?.snapshot_id, p = 1, filter = '') {
    view(packagesTab, async () => {
      if (!snapshot) return el('p', 'meta', '未检查。请在节点清单中勾选节点并检查更新。')
      const query = new URLSearchParams({ snapshot_id: snapshot, page: p, limit: PACKAGES })
      if (filter) query.set('classification', filter)
      const { snapshot: s, packages: rows, total } = await api(path + '/packages?' + query)
      const label =
        snapshot !== n.latest?.snapshot_id ? '历史快照' : n.stale ? '最近成功快照（已过期）' : '最近成功快照'
      const content = el(
        'div',
        '',
        el('div', 'snapHead', el('div', 'line', el('h3', '', label), backendTag(s.backend))),
        el(
          'div',
          'snapStats',
          el('div', 'statBox' + (s.counts.updates === 0 ? ' good' : ''), el('span', 'statLabel', '可更新'), el('strong', '', s.counts.updates)),
          el('div', 'statBox' + (s.counts.security_marked > 0 ? ' purple' : ''), el('span', 'statLabel', '已标记安全'), el('strong', '', security(s.counts))),
          el('div', 'statBox', el('span', 'statLabel', '分类未知'), el('strong', '', s.counts.unclassified)),
          el(
            'div',
            'statBox' + (s.reboot_required ? ' warn' : ''),
            el('span', 'statLabel', '当前需重启'),
            el('strong', '', s.reboot_required ? '是' : '未知')
          )
        ),
        el(
          'div',
          'metaGrid',
          el('span', '', '节点采集', el('strong', '', date(s.collected_at))),
          el('span', '', '服务端接收', el('strong', '', date(s.received_at))),
          el('span', '', '仓库元数据', el('strong', '', date(s.metadata_refreshed_at))),
          ...(s.reboot_required && s.reboot_source
            ? [el('span', '', '重启来源', el('strong', '', s.reboot_source))]
            : [])
        )
      )
      if (s.truncated) {
        content.append(
          el(
            'div',
            'notice warn',
            el('span', 'noticeIcon', svgIcon('alert')),
            el('span', '', '清单达到回包上限，明细已截断。统计包含全部更新，筛选仅覆盖已返回的包。可在插件设置中提高上限后重新扫描。')
          )
        )
      }
      const select = el('select', '')
      select.setAttribute('aria-label', '按安全标记筛选软件包')
      select.append(
        new Option('全部分类', ''),
        new Option('安全更新', 'security'),
        new Option('分类未知', 'unknown')
      )
      select.value = filter
      select.classList.toggle('is-active', Boolean(filter))
      select.onchange = () => packages(snapshot, 1, select.value)
      content.append(el('div', 'subtotal', el('span', '', '软件包明细'), select))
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
  function makeTab(text, handler, count = null) {
    const t = button(text, handler)
    t.setAttribute('role', 'tab')
    t.setAttribute('aria-selected', 'false')
    if (count !== null) t.append(el('span', 'tabCount', count))
    return t
  }
  const currentTabCount = n.latest ? n.latest.counts.updates : null
  const packagesTab = makeTab('软件包', () => packages(), currentTabCount)
  const doctorTab = makeTab('自检能力', () => view(doctorTab, () => capabilities(n.doctor)))
  const historyTab = makeTab('任务历史', () => view(historyTab, async () => {
    const { entries } = await api(path + '/history')
    const upgrades = entries.filter((e) => e.action === 'upgrade')
    if (!upgrades.length) return events(entries, packages)
    const toggle = el('input', '')
    toggle.type = 'checkbox'
    const timeline = el('div', '', events(entries, packages))
    toggle.onchange = () => timeline.replaceChildren(events(toggle.checked ? upgrades : entries, packages))
    return el('div', '',
      el('div', 'subtotal', '共 ' + entries.length + ' 条记录',
        el('label', 'line', toggle, '只看采集器升级（' + upgrades.length + '）')),
      timeline
    )
  }))
  tabs.append(packagesTab, doctorTab, historyTab)
  if (n.last?.action === 'doctor') doctorTab.click()
  else if (['deploy', 'upgrade', 'version'].includes(n.last?.action)) historyTab.click()
  else packages()
}

function filter() {
  page = 1
  selected.clear()
  renderList()
}
function resetFilters() {
  $('search').value = ''
  $('group').value = ''
  $('status').value = 'all'
  filter()
}

$('refresh').onclick = refresh
$('search').oninput = filter
$('search').onkeydown = (event) => {
  if (event.key === 'Escape' && $('search').value) {
    event.preventDefault()
    $('search').value = ''
    filter()
  }
}
$('resetFilters').onclick = resetFilters
for (const id of ['status', 'group', 'sort']) $(id).onchange = filter
function toggleFilter(key) {
  $('status').value = $('status').value === key ? 'all' : key
  filter()
}
for (const btn of document.querySelectorAll('[data-filter]')) btn.onclick = () => toggleFilter(btn.dataset.filter)
$('outdated').onclick = () => toggleFilter('outdated')
for (const btn of document.querySelectorAll('.sortBtn'))
  btn.onclick = () => {
    const target = btn.dataset.sort
    $('sort').value = $('sort').value === target ? 'priority' : target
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
$('version').onclick = () => submit('version')
$('deploy').onclick = () => showDeployment('deploy')
$('upgrade').onclick = () => showDeployment('upgrade')
$('schedule').onclick = showSchedule
$('results').onclick = showBatch
$('dismiss').onclick = () => {
  batch = null
  $('progress').hidden = true
}
$('close').onclick = () => $('drawer').close()
$('drawer').onpointerdown = (event) => {
  backdropDown = event.target === $('drawer')
}
$('drawer').onclick = (event) => {
  if (backdropDown && event.target === $('drawer')) $('drawer').close()
  backdropDown = false
}
$('drawer').onclose = () => {
  if (returnFocus && !document.activeElement?.id) $(returnFocus)?.focus({ preventScroll: true })
}
document.addEventListener('keydown', (event) => {
  if (
    event.key === '/' &&
    !event.ctrlKey &&
    !event.metaKey &&
    !event.altKey &&
    !$('drawer').open
  ) {
    const active = document.activeElement
    if (
      active &&
      (['INPUT', 'TEXTAREA', 'SELECT'].includes(active.tagName) || active.isContentEditable)
    )
      return
    event.preventDefault()
    $('search').focus()
  }
})
document.addEventListener('visibilitychange', () => {
  if (document.hidden) clearTimeout(timer)
  else refresh()
})
refresh()
