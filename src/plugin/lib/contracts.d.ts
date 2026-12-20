// HTTP contracts for /api/patchkit/v1. GET inputs combine route parameters
// and query strings. POST inputs are JSON bodies.
export type ScanAction = 'doctor' | 'scan'
export type Action = ScanAction | 'deploy'
export type RunStatus =
  | 'pending' | 'sending' | 'waiting' | 'success' | 'skipped' | 'failed' | 'unknown' | 'timeout'

export interface Policy {
  intervalHours: number
  jitterMinutes: number
  concurrency: number
  staleHours: number
  historyDays: number
  auditDays: number
}

export interface Counts {
  updates: number
  security_marked: number
  unclassified: number
}

export type PackageRow = {
  id: string
  name: string
  arch: string
  candidate: string
  installed: string[]
  restart?: 'none' | 'application' | 'session' | 'system' | 'security-session' | 'security-system' | null
} & (
  | { classification: 'security'; evidence: 'packagekit.info.security' }
  | { classification: 'unknown'; evidence: 'packagekit.info.unmarked' }
)

interface SnapshotSummary {
  snapshot_id: string
  received_at: string
  schema: 1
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
}

export interface InventoryNode {
  uuid: string
  name: string
  group: string
  online: boolean | null
}

export interface NodeSummary extends InventoryNode {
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
    { nodes: NodeSummary[]; csrf: string; policy: Policy }>
  '/scans': Endpoint<'POST', { nodes: string[]; action: ScanAction }, { run_id: string }>
  '/deployments': Endpoint<'POST', { nodes: string[]; confirmed: true }, { run_id: string }>
  '/schedule': Endpoint<'POST', { nodes: string[]; enabled: boolean }, { ok: true }>
  '/runs/:id': Endpoint<'GET', { id: string }, { run_id: string; entries: RunEntry[] }>
  '/nodes/:uuid/history': Endpoint<'GET', { uuid: string }, { entries: RunEntry[] }>
  '/nodes/:uuid/packages': Endpoint<'GET',
    { uuid: string; snapshot_id?: string; classification?: PackageRow['classification']; page?: string; limit?: string },
    { snapshot: ScanSummary; total: number; packages: PackageRow[] }>
}
