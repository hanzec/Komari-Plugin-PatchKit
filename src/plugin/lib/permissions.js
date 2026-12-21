'use strict'

// This also runs before the worker on the same shell. Keep its environment,
// stdin and diagnostics isolated, and never invoke apt or the helper.
// A command-specific sudo -l match is a policy decision, not proof of NOPASSWD.
// A silent exit 1 indicates denial. Password prompts and other errors are ambiguous.
// At most five sequential lookups (2 s + 1 s to stop each) precede a 90 s doctor.
const permissionCommand = `(
  exec </dev/null 2>/dev/null
  export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
  uid=$(id -u) || exit 1
  case "$uid" in ''|*[!0-9]*) exit 1 ;; esac
  executable() { [ -f "$1" ] && [ -x "$1" ]; }
  policy() {
    if listed=$(timeout -k 1 2 /usr/bin/sudo -n -k -l -u root -- "$1" "$2" 2>&1); then
      if [ "$listed" = "$1 $2" ]; then
        printf allowed
        return
      fi
    elif [ "$?" = 1 ] && [ -z "$listed" ]; then
      printf denied
      return
    fi
    printf unknown
  }
  if ! executable /usr/bin/apt; then
    if executable /usr/bin/dnf || executable /usr/bin/dnf5; then
      state=not_applicable
    else
      state=no_apt
    fi
  elif [ "$uid" = 0 ]; then
    state=root
  elif ! executable /usr/bin/sudo; then
    state=no_sudo
  else
    helper=/opt/komari/patchkit/apt-maintenance
    update=
    upgrade=
    if executable "$helper"; then
      if [ "$(policy "$helper" update)" = allowed ]; then update=managed; fi
      all=$(policy "$helper" upgrade)
      single=$(policy "$helper" upgrade-package)
      if [ "$all" = allowed ] && [ "$single" = allowed ]; then upgrade=managed; fi
    fi
    [ -n "$update" ] || update=$(policy /usr/bin/apt update)
    [ -n "$upgrade" ] || upgrade=$(policy /usr/bin/apt upgrade)
    printf 'PATCHKIT-PERMISSIONS/1 %s %s %s\\n' "$uid" "$update" "$upgrade"
    exit 0
  fi
  printf 'PATCHKIT-PERMISSIONS/1 %s %s %s\\n' "$uid" "$state" "$state"
)`

const unknownPermissions = Object.freeze({
  uid: null, remote: 'unknown', apt_update: 'unknown', apt_upgrade: 'unknown',
})
const disabledPermissions = Object.freeze({ ...unknownPermissions, remote: 'disabled' })

function validPermissions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length !== 4)
    return false
  const { remote, uid, apt_update, apt_upgrade } = value
  if (remote === 'disabled' || remote === 'unknown')
    return uid === null && apt_update === 'unknown' && apt_upgrade === 'unknown'
  if (remote !== 'enabled' || !Number.isInteger(uid) || uid < 0 || uid >= 4294967295) return false
  if (apt_update === apt_upgrade && (apt_update === 'not_applicable' || apt_update === 'no_apt')) return true
  if (uid === 0) return apt_update === 'root' && apt_upgrade === 'root'
  if (apt_update === 'no_sudo') return apt_upgrade === 'no_sudo'
  const policy = ['managed', 'allowed', 'denied', 'unknown']
  return policy.includes(apt_update) && policy.includes(apt_upgrade)
}

function permissionResult(row) {
  const output = row && typeof row.result === 'string' && row.result.length <= 128
    ? row.result.replace(/\r?\n$/, '') : ''
  if (row && row.exit_code === 0) {
    const match = /^PATCHKIT-PERMISSIONS\/1 (0|[1-9]\d{0,9}) ([a-z_]+) ([a-z_]+)$/.exec(output)
    if (match) {
      const permissions = {
        uid: Number(match[1]), remote: 'enabled', apt_update: match[2], apt_upgrade: match[3],
      }
      if (validPermissions(permissions)) return { permissions, error: null }
    }
  }
  if (row && row.exit_code === -1 && output === 'Remote control is disabled.')
    return { permissions: disabledPermissions, error: 'REMOTE_DISABLED' }
  return { permissions: unknownPermissions, error: 'INVALID_RESULT' }
}

function permissionReport(permissions, checked_at) {
  const { uid, remote, apt_update, apt_upgrade } = permissions
  let error = null
  if (remote === 'disabled') error = 'REMOTE_DISABLED'
  else if (remote === 'unknown') error = 'PERMISSION_CHECK_FAILED'
  else if (apt_update === 'no_apt') error = 'APT_MISSING'
  else if (apt_update === 'no_sudo') error = 'SUDO_MISSING'
  else if (apt_update === 'denied' || apt_upgrade === 'denied') error = 'APT_PERMISSION_DENIED'
  let warning = null
  if (uid === 0) warning = 'ROOT_EXECUTION'
  else if (!error && (apt_update === 'unknown' || apt_upgrade === 'unknown')) warning = 'APT_PERMISSION_UNKNOWN'
  return { ...permissions, checked_at, error, warning }
}

module.exports = { permissionCommand, permissionResult, validPermissions, permissionReport, disabledPermissions }
