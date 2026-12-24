// HTTP contracts for /api/patchkit/v1. GET inputs combine route parameters
// and query strings. POST inputs are JSON bodies.
export type ScanAction = 'doctor' | 'scan'
export type QueryAction = ScanAction | 'version' | 'permissions'
export type Action = QueryAction | 'deploy' | 'upgrade' | 'maintenance'
export type MaintenanceRequest =
  | { operation: 'status' | 'update' | 'upgrade'; confirmed: true }
  | { operation: 'upgrade-package'; confirmed: true; package: string }
export interface MaintenancePhase {
  stage: 'starting' | 'downloading' | 'installing' | 'configuring' | 'finished'
  progress: number | null
  current_package: string | null
}
export interface MaintenanceLogs {
  run_id: string
  events: (MaintenancePhase & { at: number })[]
  truncated: boolean
}
export type MaintenanceStatus = { status: 'idle' } | MaintenancePhase & {
  task_id: string
  action: 'update' | 'upgrade' | 'upgrade-package'
  package: string | null
  status: 'running' | 'success' | 'failed'
  started_at: number
  updated_at: number
  exit_code: number | null
}
export type RunStatus =
  | 'pending' | 'sending' | 'waiting' | 'success' | 'skipped' | 'failed' | 'unknown' | 'timeout'

export interface Policy {
  autoUpgradeWorker: boolean
  intervalHours: number
  jitterMinutes: number
  concurrency: number
  maxOutputKiB: number
  staleHours: number
  historyDays: number
  auditDays: number
}

export interface Counts {
  updates: number
  security_marked: number
  unclassified: number
}

export type RestartHint = 'none' | 'application' | 'session' | 'system' | 'security-session' | 'security-system' | null

export type ClassificationEvidence =
  | 'packagekit.info.security'
  | 'packagekit.info.important'
  | 'packagekit.info.critical'
  | 'packagekit.info.bugfix'
  | 'packagekit.info.enhancement'
  | 'packagekit.info.normal'
  | 'packagekit.info.low'
  | 'packagekit.info.unknown'
  | 'packagekit.info.unmarked'

// PATCHKIT/2 on the wire. PackageRow below is the expanded HTTP and storage form.
export interface CompactPackage {
  id: string
  installed: string[]
  security: boolean
  restart: RestartHint
  evidence?: ClassificationEvidence
}

export type PackageRow = {
  id: string
  name: string
  arch: string
  candidate: string
  installed: string[]
  restart?: RestartHint
} & (
  | { classification: 'security'; evidence: 'packagekit.info.security' }
  | { classification: 'unknown'; evidence: Exclude<ClassificationEvidence, 'packagekit.info.security'> }
)

interface SnapshotSummary {
  snapshot_id: string
  received_at: string
  schema: 1 | 2
  collector_version: string
  backend: 'apt' | 'aptcc' | 'dnf' | 'dnf5'
  collected_at: string
  status: 'ok'
  error: null
}

export interface ScanSummary extends SnapshotSummary {
  action: 'scan'
  counts: Counts
  metadata_refreshed_at: string | null
  reboot_required: true | null
  reboot_source?: '/run/reboot-required' | null
  truncated: boolean
}

export interface DoctorSummary extends SnapshotSummary {
  action: 'doctor'
  packagekit_version: string
  capabilities: {
    query: true
    detail: boolean | 'unknown'
    refresh: 'unknown'
    simulate: 'unknown'
    install: 'unknown'
  }
}

export type CompactScan = Omit<ScanSummary, 'snapshot_id' | 'received_at' | 'schema'> & {
  schema: 2
  packages: CompactPackage[]
}

export type AptPermission = 'managed' | 'allowed' | 'denied' | 'unknown' | 'root' | 'no_sudo' | 'no_apt' | 'not_applicable'

export interface PermissionReport {
  checked_at: string
  remote: 'enabled' | 'disabled' | 'unknown'
  uid: number | null
  apt_update: AptPermission
  apt_upgrade: AptPermission
  error: 'REMOTE_DISABLED' | 'PERMISSION_CHECK_FAILED' | 'APT_MISSING' | 'SUDO_MISSING' | 'APT_PERMISSION_DENIED' | null
  warning: 'ROOT_EXECUTION' | 'APT_PERMISSION_UNKNOWN' | null
}

export interface ServiceRestartReport {
  status: 'ok' | 'partial' | 'unavailable' | 'failed'
  source: 'needrestart' | 'dnf' | 'dnf5' | null
  reason: 'permission' | 'missing' | 'timeout' | 'invalid' | 'failed' | null
  checked_at: string
  services: string[]
  truncated: boolean
}

export interface RunEntry {
  uuid: string
  run_id: string
  source: 'manual' | 'schedule' | 'auto'
  action: Action
  status: RunStatus
  error: string | null
  task_id: string | null
  created_at: string
  started_at: string | null
  finished_at: string | null
  counts: Counts | null
  snapshot_id: string | null
  worker_from: string | null
  worker_target: string | null
  worker_version: string | null
  /** Legacy records from the removed directory-authorization flow. */
  setup_required?: true
  agent_uid?: number
  deployment_step?: string
  deployment_log?: string[]
  restart_services: ServiceRestartReport | null
  permissions: PermissionReport | null
  operation?: MaintenanceRequest['operation']
  package?: string | null
  maintenance?: MaintenanceStatus | null
}

export interface InventoryNode {
  uuid: string
  name: string
  group: string
  online: boolean | null
}

export interface NodeSummary extends InventoryNode {
  restart_services: ServiceRestartReport | null
  permissions: PermissionReport | null
  worker: {
    version: string | null
    status: 'unknown' | 'outdated' | 'current' | 'newer'
    checked_at: string | null
    auto_blocked: boolean
  }
  latest: ScanSummary | null
  doctor: DoctorSummary | null
  scheduled: boolean
  next_at: string | null
  stale: boolean
  last: RunEntry | null
}

export interface ApiError {
  error: string
}

interface Endpoint<Method extends 'GET' | 'POST', Request, Response> {
  method: Method
  request: Request
  response: Response
}

export interface Endpoints {
  '/nodes': Endpoint<'GET',
    { group?: string; status?: string },
    { nodes: NodeSummary[]; csrf: string; policy: Policy; workerDownloadUrl: string | null
      workerTargetVersion: string; workerUpgradeAvailable: boolean }>
  '/scans': Endpoint<'POST', { nodes: string[]; action: QueryAction }, { run_id: string }>
  '/deployments': Endpoint<'POST', { nodes: string[]; confirmed: true }, { run_id: string }>
  '/upgrades': Endpoint<'POST', { nodes: string[]; confirmed: true }, { run_id: string }>
  '/maintenance': Endpoint<'POST', { nodes: string[]; maintenance: MaintenanceRequest }, { run_id: string }>
  '/nodes/:uuid/logs': Endpoint<'GET', { uuid: string; run_id: string }, MaintenanceLogs>
  '/schedule': Endpoint<'POST', { nodes: string[]; enabled: boolean }, { ok: true }>
  '/runs/:id': Endpoint<'GET', { id: string }, { run_id: string; entries: RunEntry[] }>
  '/nodes/:uuid/history': Endpoint<'GET', { uuid: string }, { entries: RunEntry[] }>
  '/nodes/:uuid/packages': Endpoint<'GET',
    { uuid: string; snapshot_id?: string; classification?: PackageRow['classification']; page?: string; limit?: string },
    { snapshot: ScanSummary; total: number; packages: PackageRow[] }>
}
