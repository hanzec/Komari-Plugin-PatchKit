import type { Action, InventoryNode, MaintenanceLogs, MaintenanceRequest, NodeSummary, PackageRow, Policy, RunEntry, ScanSummary } from './contracts'

export interface HostRequest {
  url: string
  query?: Record<string, string | undefined>
  headers: Record<string, string | undefined>
  context?: { principal?: unknown }
  body?: string
}

interface HostResponse {
  setHeader(name: string, value: string): void
  statusCode: number
  end(body: string): void
}

export interface KomariServer {
  route(method: 'GET' | 'POST', path: string, handler: (req: HostRequest, res: HostResponse) => Promise<void>): void
  cron(schedule: string, handler: () => Promise<void>): void
  getConfig(): Promise<Partial<Policy> & { origin?: string; workerDownloadPrefix?: string }>
  call(method: string, params: Record<string, unknown>): Promise<unknown>
}

export type Inventory = Map<string, InventoryNode>

interface StoredScan {
  id: string
  uuid: string
  received: number
  payload: Omit<ScanSummary, 'snapshot_id' | 'received_at'> & { packages: PackageRow[] }
}

// The JS engine owns persisted state and sends only sanitized node summaries to the API.
export interface Service {
  ready(): Promise<{ policy: Policy; origin?: string; workerDownloadUrl: string | null
    workerTargetVersion: string; workerUpgradeAvailable: boolean }>
  describe(node: InventoryNode): NodeSummary
  enqueue(ids: string[], action: Exclude<Action, 'maintenance'>, user: string, source: 'manual', nodes: Inventory): string
  enqueue(ids: string[], action: 'maintenance', user: string, source: 'manual', nodes: Inventory, request: MaintenanceRequest): string
  logs(uuid: string, runId: string): MaintenanceLogs
  workerSetup(uuid: string, runId: string): { run_id: string; command: string; local_command: string; agent_uid: number }
  enqueue(ids: string[], action: 'scan' | 'upgrade', user: string, source: 'schedule', nodes: Inventory): string
  setSchedule(ids: string[], enabled: boolean, user: string): void
  run(id: string): RunEntry[]
  history(uuid: string): RunEntry[]
  packages(uuid: string, snapshot?: string): StoredScan
  tick(): Promise<void>
  stop(): void
}

// Komari evaluates script.js as a global script. Only required files are CommonJS modules.
declare global {
  const __storageDir__: string
  const console: { error(message: string): void }
  function require(id: 'server'): KomariServer
  function require(id: './lib/api'): typeof import('./api')
  function require(id: './lib/engine'): {
    engine(server: KomariServer, root: string, clock?: () => number): Service
  }
}
