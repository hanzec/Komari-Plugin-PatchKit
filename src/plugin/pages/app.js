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
  refreshLogs,
  returnFocus,
  backdropDown = false

const HOST_RADIX_TOKENS = [
  ...Array.from({ length: 12 }, (_, i) => '--accent-' + (i + 1)),
  ...Array.from({ length: 12 }, (_, i) => '--accent-a' + (i + 1)),
  '--accent-contrast',
  '--accent-surface',
  '--accent-indicator',
  ...Array.from({ length: 12 }, (_, i) => '--gray-' + (i + 1)),
  ...Array.from({ length: 12 }, (_, i) => '--gray-a' + (i + 1)),
  '--color-panel-solid',
]

function readStoredAppearance() {
  try {
    const raw = localStorage.getItem('appearance')
    if (!raw) return 'system'
    const parsed = raw.startsWith('"') ? JSON.parse(raw) : raw
    return ['light', 'dark', 'system'].includes(parsed) ? parsed : 'system'
  } catch {
    return 'system'
  }
}

function initHostThemeSync() {
  const root = document.documentElement
  const media = typeof window.matchMedia === 'function'
    ? window.matchMedia('(prefers-color-scheme: dark)')
    : null
  let parentDoc = null
  try {
    if (window.self !== window.top) {
      root.classList.add('in-iframe')
      parentDoc = window.parent?.document || null
    }
  } catch {
    parentDoc = null
  }

  function applyTheme() {
    let isDark = Boolean(media?.matches)
    let themeRoot = null
    if (parentDoc) {
      themeRoot = parentDoc.querySelector('.theme-root, .radix-themes')
      if (parentDoc.documentElement.classList.contains('dark') || themeRoot?.classList.contains('dark')) {
        isDark = true
      } else if (
        themeRoot?.classList.contains('light') ||
        parentDoc.documentElement.classList.contains('light') ||
        themeRoot
      ) {
        isDark = parentDoc.documentElement.classList.contains('dark')
      } else {
        const stored = readStoredAppearance()
        if (stored === 'dark') isDark = true
        else if (stored === 'light') isDark = false
      }
    } else {
      const stored = readStoredAppearance()
      if (stored === 'dark') isDark = true
      else if (stored === 'light') isDark = false
    }

    root.dataset.theme = isDark ? 'dark' : 'light'
    root.style.colorScheme = isDark ? 'dark' : 'light'

    if (themeRoot && parentDoc?.defaultView) {
      const computed = parentDoc.defaultView.getComputedStyle(themeRoot)
      for (const prop of HOST_RADIX_TOKENS) {
        const val = computed.getPropertyValue(prop).trim()
        if (val) root.style.setProperty(prop, val)
        else root.style.removeProperty(prop)
      }
    }
  }

  applyTheme()
  media?.addEventListener?.('change', applyTheme)
  window.addEventListener('storage', (event) => {
    if (!event.key || event.key === 'appearance' || event.key === 'color') applyTheme()
  })

  if (parentDoc && typeof MutationObserver === 'function') {
    let frame = 0
    const schedule = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(applyTheme)
    }
    const observer = new MutationObserver(schedule)
    observer.observe(parentDoc.documentElement, {
      attributes: true,
      attributeFilter: ['class', 'style', 'data-theme'],
    })
    const hostThemeEl = parentDoc.querySelector('.theme-root, .radix-themes')
    if (hostThemeEl) {
      observer.observe(hostThemeEl, {
        attributes: true,
        attributeFilter: ['class', 'style', 'data-accent-color', 'data-gray-color'],
      })
    }
    window.addEventListener('pagehide', () => {
      cancelAnimationFrame(frame)
      observer.disconnect()
    }, { once: true })
  }
}

initHostThemeSync()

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
  REMOTE_DISABLED: 'Agent 已禁用远程执行。重新启用后可重新发起任务。',
  APT_PERMISSION_DENIED: 'Agent 缺少一项或多项软件包维护操作的 sudo 授权。',
  SUDO_MISSING: '节点缺少 sudo，无法以 root 执行软件包维护命令。请先安装 sudo。',
  APT_MISSING: '未找到支持的软件包管理器（apt/dnf），无法执行软件包维护。',
  APT_FAILED: '软件包维护失败。请在执行日志中核对失败阶段，再检查节点的软件源、依赖和包管理器锁。',
  APT_HELPER_UNAVAILABLE: '无法运行软件包维护助手。请确认 root 已执行维护部署命令，并检查 sudo 与助手安装。',
  APT_STATUS_CHANGED: '节点当前任务与跟踪目标不符，已停止跟踪。请查询状态并核对维护任务 ID。',
  APT_UNSUPPORTED: '此节点没有可用的软件包管理器（apt/dnf），无法执行软件包维护。请核对节点系统和执行权限。',
  APT_REQUEST_EXPIRED: '维护请求已过期，未启动。请检查节点时钟和连接，再重新核对操作。',
  PERMISSION_REQUIRED: '当前 Agent 账号缺少软件包维护所需的 sudo 授权。请由节点管理员以 root 执行以下命令安装维护助手与 sudo 规则，完成后重试。',
  WORKER_MISMATCH: '采集器与插件版本不匹配，请先检测版本并部署配套采集器。',
  PERMISSION_CHECK_FAILED: '未能确认 Agent 执行权限，请检查节点环境后重试。',
  DEPLOY_UNAVAILABLE: '当前插件缺少配套采集器的构建信息，请使用 GitHub Release 中的插件包。',
  DEPLOY_UNSUPPORTED: '仅支持在 Linux amd64 节点上安装采集器。',
  DEPLOY_PERMISSION: '安装目录权限检查失败。请确认 Agent 账号对 /opt/komari 具有写入权限，且路径不是符号链接。',
  DEPLOY_INVALID_PREFIX: '下载地址无效。请在插件设置中填写有效的 HTTPS 下载目录，或清空「Worker 二进制下载地址前缀」以恢复默认值。',
  DEPLOY_DOWNLOAD: '文件下载失败。请确认节点已安装 curl，下载源提供对应版本的 patchkit-linux-amd64。',
  DEPLOY_CHECKSUM: '文件未通过 SHA-256 校验，已停止部署。请核对下载源和版本。',
  DEPLOY_FAILED: '采集器部署失败，请检查节点架构、/opt/komari 目录权限、磁盘空间及是否有其他部署正在运行。',
  WORKER_UNKNOWN: '无法确认采集器版本，请先检测版本并核对安装路径和执行权限。',
  WORKER_CURRENT: '采集器已是目标版本，无需安装或升级。',
  WORKER_NEWER: '采集器版本高于目标版本，已跳过降级。',
  WORKER_CHANGED: '节点上的采集器版本与预期不符或无法读取，请重新检测版本后再操作。',
  UPGRADE_ROLLED_BACK: '旧版本升级任务已回滚到原版本。请先运行「节点自检」排查原因。',
  UPGRADE_ROLLBACK_FAILED: '旧版本升级任务回滚失败或有未处理的备份。请在节点上核对采集器和备份文件 .patchkit.previous。',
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
const deploymentSteps = {
  PLATFORM: '检测运行环境', DIRECTORY: '检查安装目录', LOCK: '锁定目录', CURRENT: '核对原版本',
  HELPER_DOWNLOAD: '下载旧版权限助手', HELPER_CHECKSUM: '校验旧版权限助手',
  DOWNLOAD: '下载采集器', CHECKSUM: '校验采集器', VERSION: '验证采集器版本',
  POLICY: '准备 APT 授权脚本', BACKUP: '备份原版本', INSTALL: '写入文件',
  DOCTOR: '升级后自检', CLEANUP: '清理临时文件',
}
function explainEntry(e) {
  const step = deploymentSteps[e.deployment_step]
  return (typeof step === 'string' ? '失败步骤「' + step + '」(' + e.deployment_step + ')。' : '') + explain(e.error)
}
const rootDeployCommand = '/usr/bin/sudo /opt/komari/patchkit-agent deploy'
function callout(tone, text, iconName = tone === 'good' ? 'checkCircle' : tone === 'blue' ? 'info' : 'alert') {
  return el('div', 'notice ' + tone, el('span', 'noticeIcon', svgIcon(iconName)), el('span', '', text))
}
function rootDeployGuide(e) {
  if (!['PERMISSION_REQUIRED', 'SUDO_MISSING'].includes(e?.error)) return null
  const missingSudo = e.error === 'SUDO_MISSING'
  const copyBtn = iconButton('复制命令', 'copy', async () => {
    try {
      await navigator.clipboard.writeText(rootDeployCommand)
      copyBtn.lastChild.textContent = '已复制'
      setTimeout(() => {
        if (copyBtn.isConnected) copyBtn.lastChild.textContent = '复制命令'
      }, 1800)
    } catch {
      // Clipboard API may be unavailable in insecure HTTP contexts; command remains selectable.
    }
  }, 'soft copyCmdBtn')
  return el('div', 'notice warn rootDeployGuide',
    el('div', 'rootDeployHead',
      el('span', '', missingSudo
        ? '请先安装 sudo，再由节点管理员以 root 在目标节点执行以下命令安装维护助手与 sudo 规则：'
        : '请由节点管理员以 root 在目标节点执行以下命令安装维护助手与 sudo 规则，完成后重试：'),
      copyBtn
    ),
    el('pre', 'rootDeployCommand', el('code', '', rootDeployCommand)))
}
function errorBlock(e, panel = false) {
  const tone = remoteDisabled(e) ? 'neutral' : 'bad'
  const notice = panel
    ? callout(tone, explainEntry(e), 'alert')
    : el('div', 'eventError ' + tone, explainEntry(e))
  return [notice, deploymentLog(e), rootDeployGuide(e)].filter(Boolean)
}
function deploymentLog(e) {
  const lines = e?.deployment_log
  if (!Array.isArray(lines) || !lines.length) return null
  const details = el(
    'details',
    'deployLog',
    el('summary', '', '部署日志 · ' + lines.length + ' 行'),
    el('pre', 'deployLogText', lines.join('\n'))
  )
  details.open = true
  return details
}
const running = (e) => ['pending', 'sending', 'waiting'].includes(e?.status)
const actionLabels = {
  scan: ['检查更新', '扫描'], doctor: ['节点自检', '自检'], permissions: ['检测权限', '权限检测'],
  deploy: ['安装采集器', '安装'], version: ['检测版本', '版本检测'], upgrade: ['升级采集器', '升级'],
  maintenance: ['软件包维护', '软件包维护'],
}
const actionNames = Object.fromEntries(Object.entries(actionLabels).map(([key, value]) => [key, value[0]]))
const activity = Object.fromEntries(Object.entries(actionLabels).map(([key, value]) => [key, value[1]]))
const aptNames = {
  status: '查询维护状态', update: '刷新软件包索引', upgrade: '升级全部已安装软件包',
  'upgrade-package': '升级指定软件包',
}
const aptStages = { starting: '准备中', downloading: '下载', installing: '安装', configuring: '配置', finished: '已结束' }
const afterDeploy = '定时扫描默认开启；扫描失败时会自动运行一次节点自检排查原因。'
const autoUpgradeScope = '定时扫描返回的采集器版本低于当前服务端目标时，会自动升级旧版采集器。'
const remoteDisabled = (e) => e?.error === 'REMOTE_DISABLED' || e?.permissions?.remote === 'disabled'
const validAgentUid = uid => Number.isInteger(uid) && uid >= 0 && uid < 4294967295
const workerPath = '/opt/komari/patchkit-agent'
const maintenanceBackends = ['apt', 'aptcc', 'dnf', 'dnf5']
const filters = {
  all: () => true,
  error: (n) => !remoteDisabled(n.last) && ['failed', 'unknown', 'timeout'].includes(n.last?.status),
  remoteDisabled: (n) => remoteDisabled(n) || remoteDisabled(n.last),
  stale: (n) => n.stale,
  security: (n) => n.latest?.counts.security_marked > 0,
  restartServices: (n) => n.restart_services?.services.length > 0,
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

// Static SVG icon geometry (never interpolate dynamic data into SVG markup).
const ICONS = {
  info: [['circle', { cx: '12', cy: '12', r: '9.5' }], ['path', { d: 'M12 11v6M12 7v.2' }]],
  alert: [['path', { d: 'M10 4a2.3 2.3 0 0 1 4 0l8 14a2 2 0 0 1-2 3H4a2 2 0 0 1-2-3ZM12 9v5M12 17v.2' }]],
  checkCircle: [['circle', { cx: '12', cy: '12', r: '9.5' }], ['path', { d: 'm8.5 12 2.4 2.4 4.8-4.8' }]],
  chevronRight: [['path', { d: 'm9 6 6 6-6 6' }]],
  clock: [['circle', { cx: '12', cy: '12', r: '9.5' }], ['path', { d: 'M12 7v5l3 2' }]],
  calendar: [['rect', { x: '3', y: '5', width: '18', height: '16', rx: '2' }], ['path', { d: 'M7 3v4M17 3v4M3 10h18' }]],
  shield: [['path', { d: 'M12 2 3.5 5v6q0 7 8.5 11 8.5-4 8.5-11V5ZM12 7v5M12 16v.1' }]],
  spinner: [['path', { d: 'M21 12a9 9 0 1 1-6.2-8.56' }]],
  restart: [['path', { d: 'M21 4v6h-6M21 10a9 9 0 1 0 2 5.6' }]],
  version: [['circle', { cx: '10', cy: '10', r: '7' }], ['path', { d: 'm15 15 6 6M7 10l2 2 4-4' }]],
  install: [['path', { d: 'M12 3v12M7 10l5 5 5-5M3 15v4a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-4' }]],
  upgrade: [['path', { d: 'm5 10 7-7 7 7M12 3v13M4 20h16' }]],
  scan: [['path', { d: 'M3 8V5a2 2 0 0 1 2-2h3M16 3h3a2 2 0 0 1 2 2v3M21 16v3a2 2 0 0 1-2 2h-3M8 21H5a2 2 0 0 1-2-2v-3M2 12h20' }]],
  doctor: [['path', { d: 'M4 5h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2ZM5 12h3l2-4 4 8 2-4h3' }]],
  copy: [['rect', { x: '9', y: '9', width: '13', height: '13', rx: '2' }], ['path', { d: 'M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1' }]],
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
  const controller = new AbortController()
  options.signal = controller.signal
  const timeout = setTimeout(() => controller.abort(), 15000)
  try {
    const response = await fetch('/api/patchkit/v1' + path, options)
    const data = await response.json()
    if (!response.ok) throw new Error(data.error)
    return data
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('RPC_UNAVAILABLE')
    throw err
  } finally {
    clearTimeout(timeout)
  }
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
function iconButton(label, icon, handler, cls = '', disabled = false) {
  const b = button(label, handler, cls, disabled)
  b.prepend(svgIcon(icon))
  return b
}
function nodeById(uuid) {
  return inventory.find((node) => node.uuid === uuid)
}
function reopenNode(uuid, tab) {
  const latest = nodeById(uuid)
  if (latest) showNode(latest, tab)
  else $('drawer').close()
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
  if (!e || remoteDisabled(e)) return 'neutral'
  if (running(e)) return 'blue'
  if (e.status === 'success') return 'good'
  if (e.status === 'skipped') return 'warn'
  return 'bad'
}
function badge(e) {
  if (!e) return el('span', 'badge neutral', '未检查')
  if (remoteDisabled(e)) return el('span', 'badge neutral', '远程执行已禁用')
  const action = e.action === 'maintenance' ? aptNames[e.operation] || activity.maintenance : activity[e.action]
  const status = {
    pending: '排队中',
    sending: '下发中',
    waiting: action + '中',
    success: action + '成功',
    failed: action + '失败',
    skipped: e.error === 'OFFLINE' ? '离线跳过' : '已跳过',
    unknown: '状态未知',
    timeout: '等待超时',
  }
  const color = statusTone(e)
  const mark = el('span', 'badge ' + color + (running(e) ? ' is-running' : ''), status[e.status])
  if (e.error) mark.title = explainEntry(e)
  return mark
}
function onlineText(online) {
  return online == null ? '连接未知' : online ? '在线' : '离线'
}
function onlineClass(online) {
  return online == null ? 'unknown' : online ? 'online' : 'offline'
}
function hasMaintenanceTarget(node) {
  if (!node) return false
  const known = [node.latest?.backend, node.doctor?.backend].filter(Boolean)
  if (known.length && !known.some((backend) => maintenanceBackends.includes(backend))) return false
  const p = node.permissions
  // Old probes returned not_applicable for DNF nodes; DNF is now supported.
  // Only an explicit "no supported manager" result disables maintenance.
  return p?.error !== 'APT_MISSING' && p?.apt_update !== 'no_apt'
}
const deploymentSucceeded = (e) => e?.status === 'success' && (e.action === 'deploy' || e.action === 'upgrade')
function matchingWorker(node, entry) {
  return workerTargetVersion && (node.worker?.version === workerTargetVersion ||
    (entry?.status === 'success' && entry.worker_version === workerTargetVersion))
}
function pager(container, current, size, total, unit, change) {
  const pages = Math.ceil(total / size)
  const start = total ? (current - 1) * size + 1 : 0
  const end = Math.min(current * size, total)
  container.replaceChildren(
    meta(pages > 1 ? '显示 ' + start + '–' + end + ' · 共 ' + total + ' ' + unit : '共 ' + total + ' ' + unit)
  )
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
  bar.classList.remove('blue', 'good', 'warn', 'bad', 'neutral')
  bar.classList.add(tone)
  $('progressIcon').replaceChildren(svgIcon(iconName, spin ? 'spin' : ''))
  $('progressText').textContent = text
  const track = $('progressBar')
  if (segments && segments.total > 0) {
    const { total, good = 0, bad = 0, warn = 0, neutral = 0 } = segments
    const pending = Math.max(0, total - good - bad - warn - neutral)
    const pieces = [
      ['seg-good', good],
      ['seg-bad', bad],
      ['seg-warn', warn],
      ['seg-neutral', neutral],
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
  const showBar = count > 0 || posting
  $('toolbar').hidden = !showBar
  const badgeEl = $('selectionBadge')
  const sepEl = $('selectionSep')
  if (badgeEl) {
    badgeEl.textContent = String(count)
    badgeEl.hidden = posting || !count
  }
  if (sepEl) sepEl.hidden = posting || !count
  $('selection').textContent = posting ? '正在提交…' : '个节点已选中'
  $('selectionState')?.setAttribute(
    'aria-label',
    posting ? '正在提交' : count ? '已选 ' + count + ' 个节点' : ''
  )
  $('clear').hidden = posting || !count
  for (const id of ['scan', 'doctor', 'schedule']) $(id).disabled = !count || posting || !csrf
  const chosen = visible.filter((n) => selected.has(n.uuid))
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
  if (filters.restartServices(n))
    metaTags.push(el('span', 'miniTag warn', svgIcon('restart'), '待重启服务 ' + serviceCount(n.restart_services)))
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
  if (running(n.last) && n.last.maintenance?.status === 'running')
    result.append(meta(aptStage(n.last.maintenance)))
  if (n.last?.error) {
    const probeError = n.last.error === n.last.permissions?.error
    if (errors[n.last.error] && !remoteDisabled(n.last) && !probeError)
      result.append(el('span', 'errHint', n.last.error))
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
        ? el('span', 'miniTag warn', svgIcon('restart'), '需要')
        : el('span', 'numMuted', '未知')
  )
  const worker = el('td', 'workerCell')
  if (n.worker?.version) worker.append(workerVersion(n.worker))
  worker.append(workerBadge(n.worker))
  if (n.worker?.checked_at) worker.title = '最近确认 ' + date(n.worker.checked_at)
  if (n.worker?.auto_blocked)
    worker.append(el('span', 'miniTag bad', '自动升级暂停'))

  const row = el(
    'tr',
    filters.remoteDisabled(n) ? 'remoteDisabled' : '',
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
  // Keep the default priority order from /nodes.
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
      else if (JSON.stringify(updated) !== JSON.stringify(openedNode)) {
        showNode(updated, $('body').querySelector('.tabs [aria-selected=true]')?.dataset.view)
      } else {
        openedNode = updated
      }
    }
    if ($('drawer').open && refreshLogs) refreshLogs()
    setLiveState('live', '列表更新于 ' + date(Date.now()).slice(-8))
    warn()
    if (batch && !batch.done) {
      const current = batch
      const { entries } = await api('/runs/' + current.id)
      if (id !== refreshId || current !== batch) return
      current.entries = entries
      const finished = entries.filter((e) => !running(e)).length
      const successful = entries.filter((e) => e.status === 'success')
      const ok = successful.length
      const disabled = entries.filter(remoteDisabled).length
      const skip = entries.filter((e) => e.status === 'skipped' && !remoteDisabled(e)).length
      const bad = finished - ok - skip - disabled
      current.done = finished === entries.length
      const apt = entries[0]?.maintenance
      const summaryText = !current.done && apt?.status === 'running' ?
        current.name + ' · ' + aptStage(apt) + (apt.current_package ? ' · ' + apt.current_package : '') :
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
        (disabled ? '，远程禁用 ' + disabled : '') +
        (current.action === 'deploy' && current.done && ok ? '。' + afterDeploy : '')
      const tone = !current.done ? 'blue' : bad ? 'bad' : skip ? 'warn' : disabled ? 'neutral' : 'good'
      const iconName = !current.done ? 'spinner' : tone === 'good' ? 'checkCircle' : tone === 'blue' ? 'info' : 'alert'
      setProgressBanner(tone, iconName, summaryText, {
        spin: !current.done,
        segments: !current.done && current.action === 'maintenance' ? null :
          { total: entries.length, good: ok, bad, warn: skip, neutral: disabled },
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
      if (!document.hidden) timer = setTimeout(refresh, fast ? 2000 : 5000)
    }
  }
}

async function submit(action, { nodes = [...selected], enabled, confirmed, maintenance } = {}) {
  const deployment = action === 'deploy' || action === 'upgrade'
  if (posting || !nodes.length || (deployment && confirmed !== true)) return
  if (action === 'maintenance' && (nodes.length !== 1 || maintenance?.confirmed !== true)) return
  if (maintenance) drawer(aptNames[maintenance.operation], [meta('正在提交…')])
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
      const { run_id } = action === 'maintenance'
        ? await api('/maintenance', { nodes, maintenance })
        : deployment
          ? await api(action === 'upgrade' ? '/upgrades' : '/deployments', { nodes, confirmed })
          : await api('/scans', { nodes, action })
      if (deployment) $('drawer').close()
      batch = { id: run_id, action, name: maintenance ? aptNames[maintenance.operation] : actionNames[action] }
      if (maintenance && $('drawer').open) {
        drawer(batch.name, [meta('已提交，等待任务进度…')], { subtitle: '批次 ' + run_id })
        $('body').dataset.run = run_id
      }
      setProgressBanner('blue', 'spinner', batch.name + '已提交，等待任务进度…', {
        spin: true,
        segments: { total: nodes.length },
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

function drawer(title, children, { subtitle = '', footer = null, focusId = '' } = {}) {
  openedNode = null
  refreshLogs = null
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
    returnFocus = focusId || document.activeElement?.id
    $('body').scrollTop = 0
    $('drawer').showModal()
  }
}
function showDeployment(action, chosen = inventory.filter((n) => selected.has(n.uuid)), returnNodeUuid = '') {
  const upgrading = action === 'upgrade'
  const targets = chosen.filter(upgrading ? filters.outdated : installable)
  if (!targets.length || posting || !csrf || !workerUpgradeAvailable) return
  // A background refresh can reorder nodes or load a new plugin configuration.
  const url = workerDownloadUrl
  const targetVersion = workerTargetVersion
  const token = csrf
  function unchanged(n) {
    const latest = nodeById(n.uuid)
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
  const cancel = button('取消', () => {
    if (returnNodeUuid) reopenNode(returnNodeUuid)
    else $('drawer').close()
  })
  const confirm = button(
    upgrading ? '确认升级' : '确认安装',
    () => {
      if (!workerUpgradeAvailable || url !== workerDownloadUrl || targetVersion !== workerTargetVersion ||
          csrf !== token || !targets.every(unchanged)) {
        drawer(actionNames[action], [
          callout('warn', '节点信息或插件配置已变化。请关闭窗口，重新选择节点并核对下载地址和版本。'),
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
      el('p', 'deployLead', '确认后，插件将通过 Agent 下载 Linux amd64 采集器 v' + targetVersion + ' 到 ' + workerPath + '；节点已是目标版本时直接跳过下载。'),
      el('div', 'urlBox', el('code', '', url)),
      el('p', 'deployLead', '短下载命令会校验文件的 SHA-256 和采集器版本，仅在校验通过后原子替换；下载或校验失败不会改动现有文件。'),
      el('dl', 'deployUsage deployLead',
        el('dt', '', '安装路径'), el('dd', '', el('code', '', workerPath))),
      callout(
        'warn',
        upgrading
          ? '只升级旧版本。升级仅校验并原子替换采集器；升级后自动纳入定时扫描，扫描失败时会自动运行一次节点自检排查原因。'
          : '仅安装采集器；节点已是目标版本时会直接跳过下载。已有旧版本时，请先检测版本并使用「升级采集器」。'
      ),
      el('p', 'meta deployLead', upgrading
        ? '升级不会修改 Komari Agent 或系统软件包。'
        : '查询更新需要节点提供系统 D-Bus 和 PackageKit 服务。安装后自动加入定时扫描，扫描失败时会自动运行一次节点自检排查原因。'),
      ...(skipped ? [callout('blue', '已排除 ' + skipped + ' 台' +
        (upgrading ? '未标记为待升级的节点。' : '已知版本与目标不同的节点。'))] : []),
      el('h3', 'deployTitle', '目标节点 · ' + targets.length + ' 台'),
      list,
    ],
    { footer: [cancel, confirm] }
  )
  $('body').scrollTop = 0
}
function showSchedule(nodes = inventory.filter((n) => selected.has(n.uuid)), returnNodeUuid = '') {
  if (!nodes.length || posting || !csrf || !policy) return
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
  const cancelBtn = button('取消', () => {
    if (returnNodeUuid) reopenNode(returnNodeUuid)
    else $('drawer').close()
  })
  const disableBtn = button('停用', () => save(false), '', nodes.every((n) => !n.scheduled))
  const enableBtn = button('启用', () => save(true), 'primary', nodes.every((n) => n.scheduled))
  function save(enabled) {
    if (token !== csrf || autoUpgrade !== policy.autoUpgradeWorker)
      return showSchedule(nodes.map((n) => nodeById(n.uuid)).filter(Boolean), returnNodeUuid)
    cancelBtn.disabled = true
    disableBtn.disabled = true
    enableBtn.disabled = true
    submit('schedule', { enabled, nodes: nodes.map((n) => n.uuid) })
  }
  const delay = policy.jitterMinutes ? '，随机延后 0 至 ' + policy.jitterMinutes + ' 分钟' : ''
  drawer(
    '定时扫描',
    [
      el('p', 'deployLead', '定时扫描默认开启：已确认采集器版本的节点会自动加入，无需手动启用。仅修改以下 ' + nodes.length + ' 台节点。每 ' + policy.intervalHours + ' 小时检查一次' + delay + '。停用后保持关闭，可在此重新启用。'),
      ...(autoUpgrade ? [callout('warn', '已开启采集器自动升级。' + autoUpgradeScope)] : []),
      list,
    ],
    { footer: [cancelBtn, disableBtn, enableBtn] }
  )
}

function aptIssue(n, readOnly = false) {
  if (!n) return errors.NODE_REMOVED
  if (filters.remoteDisabled(n)) return errors.REMOTE_DISABLED
  if (!readOnly && !hasMaintenanceTarget(n)) return errors.APT_UNSUPPORTED
  if (n.online !== true) return '请等待节点上线，再查询或维护。'
  if (n.worker?.status !== 'current' || !matchingWorker(n)) return errors.WORKER_MISMATCH
  if (running(n.last)) return '节点已有任务。任务结束后可再次查询或维护。'
  return ''
}

function aptStage(snapshot) {
  const stage = aptStages[snapshot.stage] || '阶段未知'
  return stage + (snapshot.progress == null ? '' : ' · ' + snapshot.progress + '%')
}

function aptProgress(e, withLog = true) {
  const m = e.maintenance
  if (!m) return running(e) ? meta('等待 Agent 回传首次进度…') : meta('未收到维护状态。')
  if (m.status === 'idle') return meta('节点当前未报告软件包维护任务。')
  const heading = el('div', 'line',
    el('strong', '', aptNames[m.action]),
    ...(m.package ? [el('code', '', m.package)] : []),
    el('span', 'miniTag ' + ({ running: 'blue', failed: 'bad', success: 'good' })[m.status],
      m.status === 'running' ? aptStage(m) : m.status === 'success' ? '维护成功' : '维护失败')
  )
  const box = el('div', 'aptProgress', heading)
  if (withLog) heading.append(button('查看日志', () => showAptLogs(e), 'link push'))
  if (m.status === 'running') {
    if (m.progress != null) {
      const bar = el('progress', '')
      bar.max = 100
      bar.value = m.progress
      bar.setAttribute('aria-label', '软件包维护当前阶段进度')
      box.append(bar)
    }
    if (m.current_package) box.append(el('div', 'line', '当前软件包', el('code', '', m.current_package)))
    if (!running(e)) box.append(el('span', 'warn', '跟踪已结束。此处为最后一次收到的状态，请重新查询。'))
  }
  const timing = '开始 ' + date(m.started_at * 1000) + ' · 最近进度 ' + date(m.updated_at * 1000)
  box.append(meta(timing + (m.exit_code == null ? '' : ' · 退出码 ' + m.exit_code)),
    meta('维护任务 ' + m.task_id))
  return box
}

function maintenanceDetails(e) {
  return [aptProgress(e, false), ...(e.error ? errorBlock(e, true) : [])]
}

function showAptLogs(e) {
  const { run_id, uuid } = e
  const node = nodeById(uuid)
  const details = el('div', '', ...maintenanceDetails(e))
  const messages = el('div', 'aptLog', meta('正在读取服务端日志…'))
  const feedback = el('p', 'meta')
  const refreshButton = button('刷新日志', load)
  const back = button('返回任务历史', () => {
    reopenNode(uuid, 'history')
  })
  drawer('软件包维护日志', [
    el('div', 'line', el('bdi', 'name', node?.name || uuid), meta('批次 ' + run_id)),
    details, el('div', 'subtotal', '服务端事件', refreshButton), feedback, messages,
  ], { subtitle: uuid, footer: [back] })
  $('body').scrollTop = 0
  async function load() {
    if (refreshButton.disabled || !messages.isConnected) return
    refreshButton.disabled = true
    try {
      if (running(e)) {
        const { entries } = await api('/runs/' + run_id)
        const entry = entries.find((item) => item.uuid === uuid && item.run_id === run_id)
        if (!entry) throw new Error('NOT_FOUND')
        e = entry
        details.replaceChildren(...maintenanceDetails(e))
      }
      const { events, truncated } = await api('/nodes/' + uuid + '/logs?run_id=' + run_id)
      feedback.textContent = truncated ? '日志已截断，仅展示已保留的事件。' : ''
      messages.replaceChildren(...events.map((event) => el('div', 'aptLogLine',
        el('time', 'meta', date(event.at * 1000)), el('span', '', aptStage(event)),
        el('code', '', event.current_package || '')
      )))
      if (!events.length) messages.append(meta('暂无执行事件。'))
      if (!running(e) && refreshLogs === load) refreshLogs = null
    } catch (err) {
      feedback.textContent = explain(err.message)
    } finally {
      refreshButton.disabled = false
    }
  }
  if (running(e)) refreshLogs = load
  load()
}

function reviewApt(n, operation, packageName) {
  const token = csrf
  const target = workerTargetVersion
  const refreshing = operation === 'update'
  const command = packageName
    ? '/opt/komari/patchkit-agent update ' + packageName
    : '/opt/komari/patchkit-agent ' + operation
  const cancel = button('取消', () => {
    reopenNode(n.uuid, 'maintenance')
  })
  const confirm = button(refreshing ? '确认刷新索引' : '确认升级软件包', () => {
    const latest = nodeById(n.uuid)
    if (aptIssue(latest) || latest.name !== n.name || latest.last?.run_id !== n.last?.run_id ||
        !csrf || csrf !== token || target !== workerTargetVersion) {
      drawer('请重新核对', [callout('warn', '节点信息或插件配置已变化。请关闭窗口，重新核对目标和操作。')])
      return
    }
    const maintenance = { operation, confirmed: true }
    if (packageName) maintenance.package = packageName
    submit('maintenance', { nodes: [n.uuid], maintenance })
  }, 'primary')
  drawer('确认软件包维护', [
    el('h3', 'deployLead', aptNames[operation]),
    el('div', 'urlBox', el('bdi', 'name', n.name), meta(n.uuid)),
    el('div', 'urlBox', el('code', '', command)),
    callout('warn', refreshing
      ? '将连接软件源并刷新此节点的软件包索引，不会升级软件包。'
      : (packageName ? '仅升级指定的已安装软件包。' : '将按当前软件包索引升级所有符合条件的已安装软件包。') +
        '确认后将提交任务，节点执行时不会再次询问。软件包维护脚本可能重启服务或中断连接。'),
    ...(!refreshing ? [el('p', 'deployLead', '不会降级、重装、新增或删除软件包。' +
      (packageName ? '需要连带升级其他包时会停止。' : '部分软件包可能因依赖限制而保留。') +
      '请确认已安排维护窗口，并准备好恢复方案。')] : []),
    meta('仅对上方这一台节点执行。请求须在 3 分钟内启动，关闭页面不会取消已下发的任务。'),
  ], { footer: [cancel, confirm] })
  $('body').scrollTop = 0
}

function aptPanel(n) {
  const reason = aptIssue(n)
  const query = button('查询状态', () => {
    if (!aptIssue(nodeById(n.uuid), true))
      submit('maintenance', { nodes: [n.uuid], maintenance: { operation: 'status', confirmed: true } })
  }, '', !!aptIssue(n, true))
  const panel = el('div', 'aptPanel',
    el('div', 'line', el('h3', '', '节点维护状态'), el('span', 'push', query)))
  if (n.last?.action === 'maintenance') {
    panel.append(aptProgress(n.last))
    if (n.last.error) panel.append(...errorBlock(n.last, true))
  }
  if (reason) {
    panel.append(meta(reason))
    return panel
  }
  const operation = el('select', '',
    ...['update', 'upgrade-package', 'upgrade'].map((key) => new Option(aptNames[key], key)))
  operation.setAttribute('aria-label', '软件包维护操作')
  const pkg = el('input', 'packageInput')
  pkg.type = 'text'
  pkg.placeholder = '已安装包名，例如 nginx'
  pkg.setAttribute('aria-label', '指定软件包名')
  pkg.autocomplete = 'off'
  pkg.autocapitalize = 'off'
  pkg.spellcheck = false
  const failure = el('span', 'bad', '请填写单个有效包名，不支持选项、版本和架构后缀。')
  failure.setAttribute('role', 'alert')
  const review = button('核对操作', () => {
    validate()
    if (!review.disabled) reviewApt(n, operation.value, pkg.hidden ? null : pkg.value)
  }, 'push')
  function validate() {
    pkg.hidden = operation.value !== 'upgrade-package'
    review.disabled = !pkg.hidden && !/^[a-z0-9][a-z0-9.+-]{0,253}[a-z0-9+]$/.test(pkg.value)
    failure.hidden = !review.disabled || !pkg.value
    pkg.setAttribute('aria-invalid', String(!failure.hidden))
  }
  operation.onchange = pkg.oninput = validate
  validate()
  panel.append(
    meta('通过 Agent 读取维护状态。若有进行中的维护，服务端会继续跟踪，最长 1 小时。'),
    el('h3', 'aptHeading', '执行软件包维护'),
    el('div', 'line aptControls', operation, pkg, review),
    failure,
    callout('warn', '升级会修改系统软件包，可能影响服务。下一步请核对节点和操作。')
  )
  return panel
}

function versionDetails(e) {
  const details = el('div', 'eventCounts')
  if (validAgentUid(e.agent_uid)) details.append(el('span', 'miniTag', 'Agent UID ' + e.agent_uid))
  if (e.worker_from) details.append(el('span', 'miniTag', '原版本 v' + e.worker_from))
  if (e.worker_target) details.append(el('span', 'miniTag blue', '目标 v' + e.worker_target))
  if (e.worker_version) details.append(el('span', 'miniTag', '实际 v' + e.worker_version))
  if (e.action === 'upgrade') {
    if (e.status === 'success') details.append(el('span', 'miniTag good', '升级成功'))
    if (e.error === 'UPGRADE_ROLLED_BACK') details.append(el('span', 'miniTag warn', '已回滚'))
    if (e.error === 'UPGRADE_ROLLBACK_FAILED') details.append(el('span', 'miniTag bad', '回滚失败'))
  }
  return details
}
function serviceCount(report) {
  return (report.truncated || report.status === 'partial' ? '至少 ' : '') + report.services.length + ' 项'
}

function restartServices(report, historical = false) {
  const hint = '在节点清单中勾选节点，点「检查更新」刷新服务清单。'
  if (!report) return meta('待重启服务尚未检测。' + hint)
  const { services, status, source, reason, truncated } = report
  const tool = { needrestart: 'needrestart', dnf: 'dnf needs-restarting', dnf5: 'dnf5 needs-restarting' }[source]
  const problem = {
    permission: 'Agent 权限受限，可能无法查看其他账号的进程。',
    missing: '未找到可用的检测工具。请检查节点是否提供 needrestart 或 DNF 的 needs-restarting 插件。',
    timeout: '服务检测超时，请稍后重新检查更新。',
    invalid: '无法识别服务检测结果，请检查节点上的检测工具版本。',
    failed: '服务检测失败，请在节点上核对检测工具和进程访问权限。',
  }[reason]
  const label = services.length ? serviceCount(report)
    : status === 'ok' && !truncated ? '未发现'
    : status === 'unavailable' ? '无法检测' : status === 'failed' ? '检测失败' : '结果不完整'
  const detail = el('details', 'restartServices',
    el('summary', '', '待重启服务', el('span', 'miniTag ' + (services.length ? 'warn' : ''), label)),
    meta('检测时间 ' + date(report.checked_at) + (tool ? ' · ' + tool : ''))
  )
  detail.open = !historical && (services.length > 0 || status !== 'ok' || truncated)
  if (problem || status !== 'ok')
    detail.append(el('p', 'serviceNote', problem || '本次检测范围有限，服务清单可能不完整。'))
  if (services.length) {
    const list = el('ul', 'serviceList')
    for (const name of services) list.append(el('li', '', el('code', '', name)))
    detail.append(list)
  }
  if (truncated) detail.append(el('p', 'serviceNote', '服务清单已截断，请在节点上核对完整结果。'))
  if (!historical) detail.append(meta(hint))
  return detail
}
function events(entries, history) {
  const list = el('div', 'events')
  for (const e of entries) {
    const source = e.source === 'manual' ? '手动' : e.source === 'auto' ? '自动检查' : e.action === 'upgrade' ? '自动' : '定时'
    const name = history
      ? source + (aptNames[e.operation] || actionNames[e.action])
      : nodeById(e.uuid)?.name || e.uuid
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
    if (deploymentSucceeded(e)) event.append(meta('采集器路径 ' + workerPath))
    if (e.error && e.error !== e.permissions?.error) event.append(...errorBlock(e))
    if (e.action === 'maintenance') {
      if (!e.maintenance && e.package) event.append(el('code', '', e.package))
      event.append(aptProgress(e))
    }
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
    if (e.restart_services) event.append(restartServices(e.restart_services, true))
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
  const list = events(batch.entries)
  drawer(batch.name, [list], {
    subtitle: '批次 ' + batch.id,
  })
  $('body').dataset.run = batch.id
}
function capabilities(d) {
  if (!d) return el('p', 'meta', '暂无成功自检记录。扫描失败后会自动运行一次节点自检排查原因，也可手动执行自检。')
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
function classificationBasis(evidence) {
  if (evidence === 'packagekit.info.unmarked') return '后端未标记'
  const prefix = 'packagekit.info.'
  const value = typeof evidence === 'string' && evidence.startsWith(prefix)
    ? evidence.slice(prefix.length) : 'unknown'
  return 'PackageKit InfoEnum: ' + value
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
        ...(marked ? [el('span', 'miniTag purple', svgIcon('shield'), '安全更新')] : []),
        meta(classificationBasis(p.evidence))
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

function showNode(n, preferred) {
  const path = '/nodes/' + n.uuid
  const tabs = el('div', 'line tabs')
  tabs.setAttribute('role', 'tablist')
  tabs.setAttribute('aria-label', '节点详情视图')
  const area = el('div', '')
  area.id = 'nodeTabPanel'
  area.setAttribute('role', 'tabpanel')
  const locked = posting || !csrf
  const scanButton = iconButton(
    '检查更新', 'scan', () => submit('scan', { nodes: [n.uuid] }), 'primary', locked
  )
  const doctorButton = iconButton(
    '节点自检', 'doctor', () => submit('doctor', { nodes: [n.uuid] }), 'soft graySoft', locked
  )
  const versionButton = iconButton(
    '检测版本', 'version', () => submit('version', { nodes: [n.uuid] }), 'soft graySoft', locked
  )
  versionButton.title = '读取本节点的采集器版本'
  const installButton = iconButton(
    '安装采集器', 'install', () => showDeployment('deploy', [n], n.uuid), 'deployBtn',
    locked || !workerUpgradeAvailable || !installable(n)
  )
  installButton.title = !workerUpgradeAvailable
    ? (workerDownloadUrl ? errors.DEPLOY_UNAVAILABLE : errors.DEPLOY_INVALID_PREFIX)
    : installable(n)
      ? '确认后由 Agent 自动下载并安装本节点的采集器，支持同版本重装'
      : '仅首次安装或同版本重装可用；待升级节点请使用升级采集器，高于目标版本不降级'
  installButton.setAttribute('aria-haspopup', 'dialog')
  installButton.setAttribute('aria-controls', 'drawer')
  const upgradeButton = iconButton(
    '升级采集器', 'upgrade', () => showDeployment('upgrade', [n], n.uuid), 'deployBtn',
    locked || !workerUpgradeAvailable || !filters.outdated(n)
  )
  upgradeButton.title = !workerUpgradeAvailable
    ? (workerDownloadUrl ? errors.DEPLOY_UNAVAILABLE : errors.DEPLOY_INVALID_PREFIX)
    : filters.outdated(n)
      ? '只升级待升级节点。版本未知时请先检测版本。'
      : '仅待升级节点可升级；版本未知时请先检测版本'
  upgradeButton.setAttribute('aria-haspopup', 'dialog')
  upgradeButton.setAttribute('aria-controls', 'drawer')
  const workerActions = el(
    'div',
    'line nodeWorkerActions',
    scanButton,
    doctorButton,
    el('span', 'vSep'),
    versionButton,
    installButton,
    upgradeButton
  )
  const scheduleBtn = iconButton(
    '定时扫描', 'calendar', () => showSchedule([n], n.uuid), 'link nodeScheduleBtn', locked || !policy
  )
  const status = el(
    'div',
    'nodeSummary',
    el(
      'div',
      'line nodeSummaryTop',
      el('div', 'meta nodeMetaLine', n.uuid + (n.scheduled ? ' · 下次扫描 ' + date(n.next_at) : ' · 未加入定时扫描')),
      scheduleBtn
    ),
    el(
      'div',
      'line',
      el('strong', '', '采集器' + (n.worker?.version ? ' ' + workerVersion(n.worker) : '')),
      workerBadge(n.worker),
      meta('目标 v' + workerTargetVersion),
      ...(n.worker?.checked_at ? [meta('最近检测 ' + date(n.worker.checked_at))] : [])
    )
  )
  if (!workerUpgradeAvailable && !workerDownloadUrl) {
    status.append(callout('warn', errors.DEPLOY_INVALID_PREFIX))
  }
  if (n.worker?.auto_blocked) {
    status.append(callout('warn', '此节点已暂停自动升级。请查看升级记录并重新检测版本，确认仍为旧版后可手动升级。'))
  }
  if (n.last) {
    status.append(el('div', 'line', badge(n.last), meta(date(n.last.finished_at || n.last.created_at))))
  }
  if (n.last?.error && n.last.error !== n.permissions?.error) {
    status.append(...errorBlock(n.last, true))
  }
  status.append(restartServices(n.restart_services))
  if (n.last?.action === 'deploy' && n.last.status === 'success') {
    status.append(callout('good', '采集器已安装并自动加入定时扫描；扫描失败时会自动运行一次节点自检排查原因。'))
  }
  drawer(n.name, [status, workerActions, tabs, area], {
    subtitle: [onlineText(n.online), n.group].filter(Boolean).join(' · '),
    focusId: 'open-' + n.uuid,
  })
  openedNode = n
  let request = 0
  async function view(tab, load) {
    const id = ++request
    for (const b of tabs.children) {
      const active = b === tab
      b.setAttribute('aria-selected', active ? 'true' : 'false')
      b.tabIndex = active ? 0 : -1
    }
    area.setAttribute('aria-labelledby', tab.id)
    area.replaceChildren(meta('正在读取…'))
    try {
      const content = await load()
      if (id === request) area.replaceChildren(content)
    } catch (err) {
      if (id === request) area.replaceChildren(callout('bad', explain(err.message)))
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
            el('span', 'statLabel', '整机需重启'),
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
          callout('warn', '清单达到回包上限，明细已截断。统计包含全部更新，筛选仅覆盖已返回的包。可在插件设置中提高上限后重新扫描。')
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
  function makeTab(name, text, handler, count = null) {
    const t = button(text, handler)
    t.id = 'tab-' + name
    t.dataset.view = name
    t.setAttribute('role', 'tab')
    t.setAttribute('aria-selected', 'false')
    t.setAttribute('aria-controls', 'nodeTabPanel')
    t.tabIndex = -1
    if (count !== null) t.append(el('span', 'tabCount', count))
    return t
  }
  tabs.onkeydown = (event) => {
    const items = Array.from(tabs.children)
    const idx = items.indexOf(document.activeElement)
    if (idx === -1) return
    let next = -1
    if (event.key === 'ArrowRight') next = (idx + 1) % items.length
    else if (event.key === 'ArrowLeft') next = (idx - 1 + items.length) % items.length
    else if (event.key === 'Home') next = 0
    else if (event.key === 'End') next = items.length - 1
    if (next !== -1) {
      event.preventDefault()
      items[next].focus()
      items[next].click()
    }
  }
  const currentTabCount = n.latest ? n.latest.counts.updates : null
  const packagesTab = makeTab('packages', '软件包', () => packages(), currentTabCount)
  const doctorTab = makeTab('doctor', '自检能力', () => view(doctorTab, () => capabilities(n.doctor)))
  const aptTab = makeTab('maintenance', '软件包维护', () => view(aptTab, () => aptPanel(n)))
  const historyTab = makeTab('history', '任务历史', () => view(historyTab, async () => {
    const { entries } = await api(path + '/history')
    const upgrades = entries.filter((e) => e.action === 'upgrade')
    const maintenance = entries.filter((e) => e.action === 'maintenance')
    if (!upgrades.length && !maintenance.length) return events(entries, packages)
    const filter = el('select', '', new Option('全部任务', 'all'))
    if (maintenance.length) filter.append(new Option('软件包维护（' + maintenance.length + '）', 'maintenance'))
    if (upgrades.length) filter.append(new Option('只看采集器升级（' + upgrades.length + '）', 'upgrade'))
    filter.setAttribute('aria-label', '筛选任务历史')
    const timeline = el('div', '', events(entries, packages))
    filter.onchange = () => timeline.replaceChildren(events(
      filter.value === 'all' ? entries : filter.value === 'maintenance' ? maintenance : upgrades, packages))
    return el('div', '', el('div', 'subtotal', '共 ' + entries.length + ' 条记录', filter), timeline)
  }))
  tabs.append(packagesTab, doctorTab, aptTab, historyTab)
  const previous = Array.from(tabs.children).find((tab) => tab.dataset.view === preferred)
  if (previous) previous.click()
  else if (n.last?.action === 'maintenance') aptTab.click()
  else if (n.last?.action === 'doctor') doctorTab.click()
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
$('schedule').onclick = () => showSchedule()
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
  refreshLogs = null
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
window.addEventListener('focus', () => {
  if (!document.hidden) refresh()
})
window.addEventListener('online', () => {
  if (!document.hidden) refresh()
})
refresh()
