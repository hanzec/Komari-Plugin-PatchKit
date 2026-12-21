// HTTP contracts for /api/patchkit/v1. GET inputs combine route parameters
// and query strings. POST inputs are JSON bodies.
export type ScanAction = 'doctor' | 'scan'
export type Action = ScanAction | 'version' | 'deploy' | 'upgrade'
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

// PATCHKIT/2 on the wire. PackageRow below is the expanded HTTP and storage form.
export interface CompactPackage {
  id: string
  installed: string[]
  security: boolean
  restart: RestartHint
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
  | { classification: 'unknown'; evidence: 'packagekit.info.unmarked' }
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

export interface RunEntry {
  uuid: string
  run_id: string
  source: 'manual' | 'schedule'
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
}

export interface InventoryNode {
  uuid: string
  name: string
  group: string
  online: boolean | null
}

export interface NodeSummary extends InventoryNode {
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
  '/scans': Endpoint<'POST', { nodes: string[]; action: ScanAction | 'version' }, { run_id: string }>
  '/deployments': Endpoint<'POST', { nodes: string[]; confirmed: true }, { run_id: string }>
  '/upgrades': Endpoint<'POST', { nodes: string[]; confirmed: true }, { run_id: string }>
  '/schedule': Endpoint<'POST', { nodes: string[]; enabled: boolean }, { ok: true }>
  '/runs/:id': Endpoint<'GET', { id: string }, { run_id: string; entries: RunEntry[] }>
  '/nodes/:uuid/history': Endpoint<'GET', { uuid: string }, { entries: RunEntry[] }>
  '/nodes/:uuid/packages': Endpoint<'GET',
    { uuid: string; snapshot_id?: string; classification?: PackageRow['classification']; page?: string; limit?: string },
    { snapshot: ScanSummary; total: number; packages: PackageRow[] }>
}
