'use strict'

const deployment = require('./deployment')
const { workerStatus } = require('./worker')

// The Agent runs the command as root and Komari records it in task history.
// Accept an HTTPS directory, never shell syntax, credentials or query strings.
function workerPrefix(value) {
  if (value === undefined) return deployment.defaultPrefix
  if (typeof value !== 'string' || value.length > 2048 || /[\x00-\x1f\x7f]/.test(value)) return null
  const raw = value.trim()
  if (!raw) return deployment.defaultPrefix
  const match = /^https:\/\/(\[[\da-f:]+\]|[a-z0-9.-]+)(?::(\d{1,5}))?(\/[a-z0-9._~+:/-]*)?$/i.exec(raw)
  if (!match || (match[2] && (+match[2] < 1 || +match[2] > 65535))) return null
  if (match[1][0] !== '[' && !match[1].split('.').every(
    label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label)
  )) return null
  if (match[3] && match[3].split('/').some(part => part === '.' || part === '..')) return null
  try {
    const url = new URL(raw)
    if (!url.hostname || url.protocol !== 'https:') return null
    return url.href.replace(/\/+$/, '')
  } catch (_) {
    return null
  }
}

function validStoredPrefix(prefix) {
  return prefix === undefined || (typeof prefix === 'string' && workerPrefix(prefix) === prefix)
}

function workerCommand(prefix, from) {
  let command = deployment.command
  if (from !== undefined) {
    if (workerStatus(from) !== 'outdated') throw new Error('WORKER_CHANGED')
    command = deployment.upgradeCommand.replace('__PATCHKIT_FROM_VERSION__', from)
  }
  // Pre-upgrade tasks used the exact build-time command.
  if (prefix === undefined) return command
  if (!validStoredPrefix(prefix)) throw new Error('DEPLOY_INVALID_PREFIX')
  return command.replace(deployment.defaultPrefix, prefix)
}

// The release script is independently pinned. Never pipe a network response
// into an administrator shell, including when the operator selects a mirror.
function setupCommands(prefix, from) {
  if (!prefix || !validStoredPrefix(prefix) || !/^[a-f0-9]{64}$/.test(deployment.setupDigest))
    throw new Error('DEPLOY_UNAVAILABLE')
  if (from !== undefined && workerStatus(from) !== 'outdated') throw new Error('WORKER_CHANGED')
  const file = 'patchkit-worker-setup.sh'
  const mirror = prefix !== deployment.defaultPrefix
  const args = from ? ' --from ' + from : ''
  const url = (mirror ? '$p' : prefix) + '/v' + deployment.version + '/' + file
  const check = target => 'echo "' + deployment.setupDigest + '  ' + target + '" | sha256sum -c -'
  // A subshell limits the lifetime of both the temporary file and the trap.
  const command = '(' + (mirror ? "p='" + prefix + "'; " : '') +
    'f=$(mktemp) && trap \'rm -f "$f"\' EXIT && curl -qfSL --proto =https --max-time 90 "' +
    url + '" -o "$f" && ' + check('$f') + ' && /bin/sh "$f"' + args + (mirror ? ' --prefix "$p"' : '') + ')'
  const local_command = check(file) + ' && /bin/sh ./' + file + args + (mirror ? " --prefix '" + prefix + "'" : '')
  return { command, local_command }
}

module.exports = { workerPrefix, validStoredPrefix, workerCommand, setupCommands }
