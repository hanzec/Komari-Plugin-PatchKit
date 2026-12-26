'use strict'

// Single source of runtime constants shared by the plugin modules. Keep this
// module dependency-free so every component can require it without cycles.

// Collector versions accepted for each wire schema. The PATCHKIT/1 and
// PATCHKIT/2 marker and the envelope schema still have to agree.
const COLLECTOR_VERSIONS = Object.freeze({
  1: Object.freeze(['0.1.0', '0.1.1', '0.1.2']),
  2: Object.freeze(['0.1.2', '0.1.3', '0.1.4', '0.1.5', '0.1.6', '0.1.7', '0.1.8', '0.1.9', '0.1.10', '0.1.11', '0.1.12', '0.1.13', '0.1.14']),
})

// PackageKit backends reported by a successful scan or doctor probe.
const BACKENDS = Object.freeze(['apt', 'aptcc', 'dnf', 'dnf5'])

// Restart hints a schema 2 scan may carry for each update.
const RESTART_HINTS = Object.freeze([
  null, 'none', 'application', 'session', 'system', 'security-session', 'security-system',
])

// PackageKit InfoEnum values reported as the classification basis for an
// update. The legacy unmarked value remains for old compact frames that omit
// evidence and for stored snapshots written before evidence was reported.
const CLASSIFICATION_EVIDENCE = Object.freeze([
  'packagekit.info.security',
  'packagekit.info.important',
  'packagekit.info.critical',
  'packagekit.info.bugfix',
  'packagekit.info.enhancement',
  'packagekit.info.normal',
  'packagekit.info.low',
  'packagekit.info.unknown',
  'packagekit.info.unmarked',
])

// Error codes the collector protocol may return.
const ERROR_CODES = Object.freeze([
  'GI_MISSING',
  'TYPELIB_MISSING',
  'BUS_UNAVAILABLE',
  'SERVICE_UNAVAILABLE',
  'BACKEND_UNSUPPORTED',
  'QUERY_UNSUPPORTED',
  'NOT_AUTHORIZED',
  'TRANSACTION_FAILED',
  'PACKAGE_INVALID',
  'TIMEOUT',
  'INTERNAL_ERROR',
  'INVALID_ACTION',
])

// Deployment steps reported with a failed Agent deployment or upgrade. The
// legacy HELPER_*/BACKUP/DOCTOR/CLEANUP values remain accepted so old history
// and in-flight tasks stay readable; new tasks only report ACTIVE steps.
const DEPLOYMENT_STEPS = Object.freeze([
  'PLATFORM', 'DIRECTORY', 'LOCK', 'CURRENT', 'HELPER_DOWNLOAD', 'HELPER_CHECKSUM',
  'DOWNLOAD', 'CHECKSUM', 'VERSION', 'POLICY', 'BACKUP', 'INSTALL', 'DOCTOR', 'CLEANUP',
])

// Steps the current short download bootstrap can report. Older verify/deploy
// steps remain in DEPLOYMENT_STEPS so stored runs and their UI labels survive.
const ACTIVE_DEPLOYMENT_STEPS = Object.freeze([
  'DOWNLOAD', 'CHECKSUM', 'VERSION', 'INSTALL',
])

// Root-only command that installs the apt/dnf maintenance hooks and sudoers
// rules. Shown only after a maintenance action reports missing permission.
const ROOT_DEPLOY_COMMAND = '/usr/bin/sudo /opt/komari/patchkit-agent deploy'

// Bounded output budget for a scan or doctor probe.
const MIN_OUTPUT_KIB = 64
const MAX_OUTPUT_KIB = 8192
const DEFAULT_OUTPUT_KIB = 4096

// Bounded PATCHKIT-LOG/1 diagnostics attached to failed deployments.
const LOG_PREFIX = 'PATCHKIT-LOG/1 '
const MAX_LOG_LINES = 12
const MAX_LOG_LINE = 240
const MAX_RESULT = 16384

// Maintenance progress uses a bounded rolling event log.
const MAINTENANCE_MAX_EVENTS = 1024
const MAINTENANCE_MAX_RESULT = 32768
const MAINTENANCE_MAX_SAMPLE_EVENTS = 32

// Komari reports a task it refuses to run with exit code -1 and this text.
const REMOTE_DISABLED_TEXT = 'Remote control is disabled.'

// Hex SHA-256 digests appear in run records and deployment commands.
const SHA256_PATTERN = /^[a-f0-9]{64}$/

module.exports = Object.freeze({
  COLLECTOR_VERSIONS,
  BACKENDS,
  RESTART_HINTS,
  CLASSIFICATION_EVIDENCE,
  ERROR_CODES,
  DEPLOYMENT_STEPS,
  ACTIVE_DEPLOYMENT_STEPS,
  ROOT_DEPLOY_COMMAND,
  MIN_OUTPUT_KIB,
  MAX_OUTPUT_KIB,
  DEFAULT_OUTPUT_KIB,
  LOG_PREFIX,
  MAX_LOG_LINES,
  MAX_LOG_LINE,
  MAX_RESULT,
  MAINTENANCE_MAX_EVENTS,
  MAINTENANCE_MAX_RESULT,
  MAINTENANCE_MAX_SAMPLE_EVENTS,
  REMOTE_DISABLED_TEXT,
  SHA256_PATTERN,
})
