'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const fs = require('node:fs')
const path = require('node:path')
const plugin = process.env.PATCHKIT_PLUGIN_DIR || path.resolve(__dirname, '../build/plugin')
const { serviceCommand, parseServices } = require(path.join(plugin, 'lib/services'))

test('service diagnostics accept only bounded, internally consistent records', () => {
  assert.deepEqual(parseServices('PATCHKIT-SERVICES/1 none unavailable missing 0\n'), {
    source: null, status: 'unavailable', reason: 'missing', services: [], truncated: false,
  })
  assert.deepEqual(parseServices('PATCHKIT-SERVICES/1 dnf partial permission 1 web@2.service\r\n'), {
    source: 'dnf', status: 'partial', reason: 'permission', services: ['web@2.service'], truncated: true,
  })
  for (const invalid of [
    'none ok none 0', 'dnf partial none 0', 'needrestart failed timeout 0 x.service',
    'dnf5 ok none 1', 'dnf ok none 0 foo.service foo.service', 'dnf5 ok none 0 ../private.service',
    'needrestart ok none 0 <script>.service', 'dnf5 ok none 0 a.service\nextra',
    'dnf ok none 0 ' + Array.from({ length: 65 }, (_, i) => i + '.service').join(' '),
    'dnf ok none 0 ' + 'a'.repeat(248) + '.service',
    'dnf ok none 0 ' + Array.from({ length: 64 }, (_, i) => 'a'.repeat(200) + i + '.service').join(' '),
  ]) assert.equal(parseServices('PATCHKIT-SERVICES/1 ' + invalid), null)
})

test('read-only restart probe reports only bounded service names and preserves the following Worker', {
  skip: process.platform !== 'linux',
}, t => {
  const bin = fs.mkdtempSync('/tmp/patchkit-services-')
  t.after(() => fs.rmSync(bin, { recursive: true, force: true }))
  const install = (name, text) => fs.writeFileSync(path.join(bin, name), '#!/bin/sh\n' + text + '\n', { mode: 0o700 })
  const script = serviceCommand.replace('PATH=/usr/sbin:/usr/bin:/sbin:/bin', 'PATH=' + bin)
  assert.ok(script.includes('PATH=' + bin))
  fs.symlinkSync('/usr/bin/awk', path.join(bin, 'awk'))
  install('id', 'echo "$ID"')
  install('timeout', '[ "$1 $2 $3" = "-k 1 11" ] || exit 2; shift 3; exec "$@"')
  const fake = (tool, args) => install(tool, `
    [ "$*" = "${args}" ] || exit 2
    echo "$DIAGNOSTIC" >&2
    printf '%s' "$DATA"
    exit "$RC"`)
  function run(data = '', rc = 0, uid = 0, diagnostic = 'confidential.service') {
    const child = spawnSync('/bin/sh', ['-s'], {
      env: { PATH: '/original', ID: String(uid), DATA: data, RC: String(rc), DIAGNOSTIC: diagnostic },
      input: script + '\necho "next $PATH" >&2\n',
      encoding: 'utf8', timeout: 5000,
    })
    assert.equal(child.status, 0)
    assert.equal(child.stderr, 'next /original\n')
    assert.match(child.stdout, /^PATCHKIT-SERVICES\/1 [^\r\n]+\n$/)
    assert.ok(Buffer.byteLength(child.stdout) <= 8192)
    assert.ok(parseServices(child.stdout), 'Probe output must be accepted by the plugin')
    return child.stdout.slice('PATCHKIT-SERVICES/1 '.length, -1)
  }
  assert.equal(run(), 'none unavailable missing 0')
  const args = '--cacheonly --quiet needs-restarting --services'
  fake('dnf', args)
  assert.equal(run(), 'dnf ok none 0')
  assert.equal(run('nginx.service\nnginx.service\nsshd.service'), 'dnf ok none 0 nginx.service sshd.service')
  assert.equal(run('nginx.service', 1), 'dnf failed failed 0')
  assert.equal(run('', 1, 0, 'No such command: needs-restarting.'), 'dnf unavailable missing 0')
  assert.equal(run('', 0, 15151), 'dnf partial permission 0')
  for (const bad of ['../usr.service', 'foo.timer', 'x.service;id', 'a\\oops.service', 'a'.repeat(248) + '.service'])
    assert.equal(run(bad), 'dnf failed invalid 0')
  fake('dnf5', args)
  assert.equal(run('daemon@foo\\x2dbar.service\n', 1), 'dnf5 ok none 0 daemon@foo\\x2dbar.service')
  assert.equal(run('', 1), 'dnf5 failed failed 0')
  assert.equal(run('old.service', 124), 'dnf5 failed timeout 0')
  assert.equal(run('old.service', 137), 'dnf5 failed timeout 0')
  const many = Array.from({ length: 65 }, (_, i) => 'daemon@' + i + '.service')
  assert.equal(run(many.join('\n'), 1), 'dnf5 ok none 1 ' + many.slice(0, 64).join(' '))
  const wide = many.map(unit => 'x'.repeat(230) + unit)
  assert.match(run(wide.join('\n'), 1), /^dnf5 ok none 1 /)
  fake('needrestart', '-b -r l -l')
  const header = 'NEEDRESTART-VER: 3.6\nNEEDRESTART-SESS: private-session\n'
  assert.equal(run(header), 'needrestart ok none 0')
  assert.equal(run(header + 'NEEDRESTART-SVC: ssh.service\n', 0, 1000), 'needrestart partial permission 0 ssh.service')
  assert.equal(run(header + 'NEEDRESTART-SVC: /private/secret\n'), 'needrestart failed invalid 0')
  assert.equal(run('unrecognized data'), 'needrestart failed invalid 0')
})
