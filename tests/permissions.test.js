'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const {
  permissionCommand, permissionResult, validPermissions, permissionReport, disabledPermissions,
} = require(path.join(plugin, 'lib/permissions'))

const parse = (result, exit_code = 0) => permissionResult({ result, exit_code })
const enabled = (uid, apt_update, apt_upgrade = apt_update) => ({ uid, remote: 'enabled', apt_update, apt_upgrade })
const unavailable = { uid: null, remote: 'unknown', apt_update: 'unknown', apt_upgrade: 'unknown' }
const prefix = 'PATCHKIT-PERMISSIONS/1 '

test('APT setup emits only selected operations on the versioned policy for a local non-root account', () => {
  const { version } = require(path.join(plugin, 'komari-plugin.json'))
  const generate = require('node:vm').runInNewContext(
    fs.readFileSync(path.join(plugin, 'pages/apt-grants.js'), 'utf8') + '\naptGrantCommand')
  const policy = `/usr/bin/sudo /bin/sh /opt/komari/patchkit/scripts/apt-policy-v${version}.sh `
  const both = { user: 'komari-agent', update: true, upgrade: true, revoke: false }
  assert.equal(generate(both), policy + 'komari-agent grant update upgrade')
  assert.equal(generate({ ...both, upgrade: false }), policy + 'komari-agent grant update')
  assert.equal(generate({ ...both, update: false, revoke: true }), policy + 'komari-agent revoke upgrade')
  assert.equal(generate({ installOnly: true }), policy + 'install-helper')
  const digest = require('node:crypto').createHash('sha256')
    .update(fs.readFileSync(path.join(plugin, 'scripts/patchkit-apt-policy.sh'))).digest('hex')
  const local = generate({ ...both, releaseFile: true })
  assert.ok(!local.includes('\n') && local.includes('./patchkit-apt-policy.sh'))
  assert.ok(local.includes(digest + '  $f" | sha256sum -c - && /usr/bin/sudo /bin/sh "$f" komari-agent grant update upgrade)'))
  assert.ok(generate({ installOnly: true, releaseFile: true }).endsWith('"$f" install-helper)'))
  const standalone = generate({ installOnly: true, standalone: true })
  assert.ok(standalone.startsWith("/usr/bin/sudo /bin/sh -s -- install-helper <<'PATCHKIT_POLICY'\n#!/bin/sh\n"))
  assert.ok(standalone.includes('PatchKit helper installed. No sudoers entry added.'))
  assert.ok(standalone.endsWith('\nPATCHKIT_POLICY'))
  for (const user of ['root', '0', '', '-agent', 'a\nb', 'a b', 'a;id', 'a'.repeat(33)])
    assert.throws(() => generate({ ...both, user }))
  for (const invalid of [{ update: false, upgrade: false }, { revoke: 'false' }, { installOnly: 1 }, { standalone: 1 },
    { releaseFile: 1 }, { releaseFile: true, standalone: true }])
    assert.throws(() => generate({ ...both, ...invalid }))
})

test('APT release command verifies a private copy before passing it to sudo', {
  skip: process.platform !== 'linux',
}, t => {
  const generate = require('node:vm').runInNewContext(
    fs.readFileSync(path.join(plugin, 'pages/apt-grants.js'), 'utf8') + '\naptGrantCommand')
  const cwd = fs.mkdtempSync('/tmp/patchkit-grant-')
  t.after(() => fs.rmSync(cwd, { recursive: true, force: true }))
  const file = 'patchkit-apt-policy.sh'
  fs.copyFileSync(path.join(plugin, 'scripts', file), path.join(cwd, file))
  const command = generate({ installOnly: true, releaseFile: true }).replace('/usr/bin/sudo', 'mock_sudo')
  assert.ok(!command.includes('/usr/bin/sudo'))
  const run = () => spawnSync('/bin/sh', ['-c',
    'mock_sudo() { test "$1" = /bin/sh && test "$3" = install-helper && cmp "$2" ./patchkit-apt-policy.sh && echo verified; }; ' +
    command], { cwd, encoding: 'utf8', timeout: 5000 })
  const ok = run()
  assert.equal(ok.status, 0)
  assert.match(ok.stdout, /verified/)
  fs.appendFileSync(path.join(cwd, file), '# changed')
  const bad = run()
  assert.notEqual(bad.status, 0)
  assert.doesNotMatch(bad.stdout, /verified/)
})

test('APT setup rejects invalid input before changing files and keeps diagnostics off stdout', {
  skip: process.platform !== 'linux',
}, () => {
  const generate = require('node:vm').runInNewContext(
    fs.readFileSync(path.join(plugin, 'pages/apt-grants.js'), 'utf8') + '\naptGrantCommand')
  const script = generate({ installOnly: true, standalone: true }).split('\n').slice(1, -1).join('\n')
  const result = spawnSync('/bin/sh', ['-s', '--', 'invalid;secret', 'grant', 'update'], {
    input: script + '\n', encoding: 'utf8', timeout: 5000,
  })
  assert.equal(result.status, 1)
  assert.equal(result.stdout, '')
  assert.match(result.stderr, /\[PatchKit\]\[INFO\]\[ADMIN\]/)
  assert.match(result.stderr, process.getuid() === 0 ? /\[ERROR\]\[INVALID_ACCOUNT\]/ : /\[ERROR\]\[ADMIN_REQUIRED\]/)
  assert.doesNotMatch(result.stderr, /secret/)
})

test('permission results retain separate policy decisions and effective UID', () => {
  for (const permissions of [
    enabled(0, 'root'), enabled(0, 'no_apt'), enabled(0, 'not_applicable'),
    enabled(1000, 'no_sudo'), enabled(1000, 'no_apt'), enabled(1000, 'not_applicable'),
    enabled(1000, 'managed'), enabled(1000, 'managed', 'allowed'), enabled(1000, 'denied', 'managed'),
    enabled(1000, 'allowed', 'denied'), enabled(1000, 'unknown', 'allowed'), enabled(4294967294, 'denied'),
  ]) {
    const line = prefix + [permissions.uid, permissions.apt_update, permissions.apt_upgrade].join(' ')
    for (const suffix of ['', '\n', '\r\n'])
      assert.deepEqual(parse(line + suffix), { permissions, error: null })
    assert.equal(validPermissions(permissions), true)
  }
  const disabled = { ...unavailable, remote: 'disabled' }
  assert.deepEqual(disabledPermissions, disabled)
  assert.deepEqual(parse('Remote control is disabled.\n', -1), { permissions: disabled, error: 'REMOTE_DISABLED' })
  assert.equal(validPermissions(disabled), true)
  assert.equal(validPermissions(unavailable), true)
})

test('permission reports distinguish confirmed failures, root warnings and unresolved policy', () => {
  const checked_at = '2026-01-01T00:00:00.000Z'
  for (const [permissions, error, warning] of [
    [disabledPermissions, 'REMOTE_DISABLED', null],
    [unavailable, 'PERMISSION_CHECK_FAILED', null],
    [enabled(0, 'root'), null, 'ROOT_EXECUTION'],
    [enabled(0, 'not_applicable'), null, 'ROOT_EXECUTION'],
    [enabled(0, 'no_apt'), 'APT_MISSING', 'ROOT_EXECUTION'],
    [enabled(1000, 'no_apt'), 'APT_MISSING', null],
    [enabled(1000, 'no_sudo'), 'SUDO_MISSING', null],
    [enabled(1000, 'denied', 'unknown'), 'APT_PERMISSION_DENIED', null],
    [enabled(1000, 'allowed', 'denied'), 'APT_PERMISSION_DENIED', null],
    [enabled(1000, 'unknown', 'allowed'), null, 'APT_PERMISSION_UNKNOWN'],
    [enabled(1000, 'allowed', 'unknown'), null, 'APT_PERMISSION_UNKNOWN'],
    [enabled(1000, 'managed', 'unknown'), null, 'APT_PERMISSION_UNKNOWN'],
    [enabled(1000, 'denied', 'managed'), 'APT_PERMISSION_DENIED', null],
    [enabled(1000, 'managed'), null, null],
    [enabled(1000, 'allowed', 'managed'), null, null],
    [enabled(1000, 'allowed'), null, null],
    [enabled(1000, 'not_applicable'), null, null],
  ]) {
    assert.deepEqual(permissionReport(permissions, checked_at), { ...permissions, checked_at, error, warning })
    assert.equal(validPermissions(permissions), true)
  }
})

test('permission parser rejects unexpected output, statuses and impossible combinations', () => {
  const line = prefix + '1000 allowed denied'
  for (const result of [
    parse(line, 1), parse(line, '0'), parse('Remote control is disabled.'), parse('Remote control is disabled.\nextra', -1),
    parse(line + '\n\n'), parse(line + '\n' + line), parse('x'.repeat(129)), parse('sudo: private diagnostics'),
    parse('PATCHKIT-PERMISSIONS/2 1 allowed denied'), parse(null), permissionResult(null),
    ...['0 allowed allowed', '0 no_sudo no_sudo', '1 root root', '1 allowed no_sudo', '1 no_apt not_applicable',
      '0 managed managed', '1000 managed root', '1000 managed not_applicable', '1000 no_sudo managed',
      '1000 invalid unknown', '01 allowed allowed', '-1 denied denied', '4294967295 allowed denied',
    ].map(fields => parse(prefix + fields)),
  ]) assert.deepEqual(result, { permissions: unavailable, error: 'INVALID_RESULT' })
  for (const value of [
    null, [], {}, { ...unavailable, extra: true }, { ...unavailable, uid: 0 },
    { ...unavailable, remote: 'disabled', apt_upgrade: 'allowed' }, { ...unavailable, remote: 'enabled' },
    enabled('0', 'root'), enabled(1.5, 'unknown'), enabled(-1, 'denied'), enabled(1, 'allowed', ['allowed']),
  ]) assert.equal(validPermissions(value), false)
})

test('POSIX probe distinguishes helper and direct apt policies without executing either command', {
  skip: process.platform !== 'linux',
}, t => {
  const bin = fs.mkdtempSync('/tmp/patchkit-permissions-')
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  const install = (name, body) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n', { mode: 0o700 })
  const relocate = source => source.replace('PATH=/usr/bin:/bin:/usr/sbin:/sbin', 'PATH=' + bin)
    .replaceAll('/usr/bin/', bin + '/')
    .replace('/opt/komari/patchkit/apt-maintenance', bin + '/apt-maintenance')
  const script = relocate(permissionCommand)
  const standalone = relocate(fs.readFileSync(path.join(plugin, 'scripts/patchkit-permissions.sh'), 'utf8'))
  assert.ok(script.includes('PATH=' + bin))
  const log = path.join(bin, 'log')
  const policyTags = {
    managed: '[INFO][MANAGED]', allowed: '[WARN][DIRECT_APT]',
    denied: '[ERROR][APT_PERMISSION_DENIED]', unknown: '[WARN][APT_PERMISSION_UNKNOWN]',
  }
  const probe = (expected, calls = '', env = {}) => {
    fs.writeFileSync(log, '')
    const options = {
      env: { PATH: '/original', LC_ALL: 'C', BIN: bin, LOG: log, ID: String(expected.uid), ...env },
      encoding: 'utf8', timeout: 5000,
    }
    const child = spawnSync('/bin/sh', ['-s'], {
      ...options,
      input: script + '\nprintf "worker %s\\n" "$PATH" >&2\n',
    })
    assert.equal(child.status, 0)
    assert.equal(child.stderr, 'worker /original\n')
    assert.deepEqual(parse(child.stdout), { permissions: expected, error: null })
    assert.equal(fs.readFileSync(log, 'utf8').replaceAll(bin + '/', ''), calls)

    fs.writeFileSync(log, '')
    const local = spawnSync('/bin/sh', ['-s'], { ...options, input: standalone })
    const report = permissionReport(expected, null)
    assert.equal(local.status, report.error ? 1 : 0)
    assert.equal(local.stdout, child.stdout)
    assert.match(local.stderr, /^\[PatchKit\]\[INFO\]\[IDENTITY\]/)
    assert.match(local.stderr, /\[INFO\]\[BACKEND\]/)
    if (report.error) assert.ok(local.stderr.includes('[ERROR][' + report.error + ']'))
    if (report.warning) assert.ok(local.stderr.includes('[WARN][' + report.warning + ']'))
    for (const action of ['update', 'upgrade']) {
      const tag = policyTags[expected['apt_' + action]]
      if (tag) assert.ok(local.stderr.includes(tag + ' ' + action + ' '), local.stderr)
    }
    assert.doesNotMatch(local.stderr, /private sudoers details|sudo: a password is required/)
    assert.equal(fs.readFileSync(log, 'utf8').replaceAll(bin + '/', ''), calls)
  }
  const neverRun = 'echo unexpected-execution >> "$LOG"; exit 99'
  install('id', '[ "$*" = "-u" ] || exit 2; echo "$ID"')
  probe(enabled(1000, 'no_apt'))
  install('dnf', neverRun)
  probe(enabled(0, 'not_applicable'))
  probe(enabled(1000, 'not_applicable'))
  install('apt', neverRun)
  probe(enabled(1000, 'no_sudo'))
  install('timeout', '[ "$1 $2 $3" = "-k 1 2" ] || exit 2; shift 3; exec "$@"')
  install('sudo', `
    echo "$7 $8" >> "$LOG"
    [ "$#" = 8 ] && [ "$*" = "-n -k -l -u root -- $7 $8" ] || exit 2
    if read -r unexpected; then exit 2; fi
    case "$7 $8" in
      "$BIN/apt update") state=$UPDATE ;;
      "$BIN/apt upgrade") state=$UPGRADE ;;
      "$BIN/apt-maintenance update") state=$HELPER_UPDATE ;;
      "$BIN/apt-maintenance upgrade") state=$HELPER_UPGRADE ;;
      "$BIN/apt-maintenance upgrade-package") state=$HELPER_SINGLE ;;
      *) exit 2 ;;
    esac
    case "$state" in
      allowed) echo "$7 $8" ;;
      denied) exit 1 ;;
      password) echo 'sudo: a password is required' >&2; exit 1 ;;
      timeout) exit 124 ;;
      malformed) echo 'private sudoers details' ;;
      direct) echo "$BIN/apt $8" ;;
      *) exit 2 ;;
    esac`)
  probe(enabled(0, 'root'))
  const calls = 'apt update\napt upgrade\n'
  probe(enabled(1000, 'allowed', 'denied'), calls, { UPDATE: 'allowed', UPGRADE: 'denied' })
  probe(enabled(1000, 'unknown', 'allowed'), calls, { UPDATE: 'password', UPGRADE: 'allowed' })
  probe(enabled(1000, 'unknown'), calls, { UPDATE: 'timeout', UPGRADE: 'malformed' })
  probe(enabled(1000, 'unknown'), calls)

  install('apt-maintenance', neverRun)
  probe(enabled(0, 'root'))
  const helperCalls = 'apt-maintenance update\napt-maintenance upgrade\napt-maintenance upgrade-package\n'
  const managed = { HELPER_UPDATE: 'allowed', HELPER_UPGRADE: 'allowed', HELPER_SINGLE: 'allowed' }
  probe(enabled(1000, 'managed'), helperCalls, managed)
  probe(enabled(1000, 'allowed', 'managed'), helperCalls + 'apt update\n', {
    ...managed, HELPER_UPDATE: 'direct', UPDATE: 'allowed',
  })
  probe(enabled(1000, 'managed', 'allowed'), helperCalls + 'apt upgrade\n', {
    ...managed, HELPER_SINGLE: 'denied', UPGRADE: 'allowed',
  })
  probe(enabled(1000, 'managed', 'denied'), helperCalls + 'apt upgrade\n', {
    ...managed, HELPER_UPGRADE: 'denied', UPGRADE: 'denied',
  })
  probe(enabled(1000, 'allowed'), helperCalls + calls, {
    HELPER_UPDATE: 'denied', HELPER_UPGRADE: 'allowed', HELPER_SINGLE: 'timeout',
    UPDATE: 'allowed', UPGRADE: 'allowed',
  })
  fs.chmodSync(path.join(bin, 'apt-maintenance'), 0o600)
  probe(enabled(1000, 'allowed'), calls, { ...managed, UPDATE: 'allowed', UPGRADE: 'allowed' })
})
