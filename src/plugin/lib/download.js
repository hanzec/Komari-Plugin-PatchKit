'use strict'

const deployment = require('./deployment')
const { workerStatus, validAgentUid } = require('./worker')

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

// Privilege Helper never downloads or deploys the Worker. Verify a private
// copy, including when the source file is in an Agent-writable directory.
function setupCommands(prefix, uid, grant = false) {
  if (typeof grant !== 'boolean' || (grant && uid === 0) || !validAgentUid(uid) || !prefix || !validStoredPrefix(prefix) || !/^[a-f0-9]{64}$/.test(deployment.privilegeDigest))
    throw new Error('DEPLOY_UNAVAILABLE')
  const file = 'privilege-helper.sh'
  const url = prefix + '/v' + deployment.version + '/' + file
  const action = grant ? 'grant' : 'check'
  const verified = source => '(f=$(mktemp /tmp/patchkit.XXXXXXXX) && trap \'rm -f "$f"\' EXIT && ' +
    source + ' && echo "' + deployment.privilegeDigest + '  $f" | sha256sum -c - && /bin/sh "$f" ' + action + ' ' + uid + ')'
  return {
    agent_uid: uid,
    command: verified('curl -qfSL --proto =https --max-time 90 "' + url + '" -o "$f"'),
    local_command: verified('cat ./' + file + ' > "$f"'),
  }
}

module.exports = { workerPrefix, validStoredPrefix, workerCommand, setupCommands }
