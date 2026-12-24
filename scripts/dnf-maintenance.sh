#!/bin/sh
# Root-owned DNF entry point. Only the three public commands are in sudoers.
set -efu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 022
cd /
. "$(dirname "$0")/lib/path.sh"
. "$(dirname "$0")/lib/validate.sh"
fail() { printf 'PatchKit: %s\n' "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] && [ "$#" = 1 ] || fail 'Expected a privileged maintenance command'
valid_name() {
    kit_valid_package "$1"
}
action=$1
pkg=
case "$1" in
    update) ;;
    upgrade) ;;
    upgrade-package)
        IFS= read -r pkg || fail 'Missing package name'
        valid_name "$pkg" || fail 'Invalid package name' ;;
    *) fail 'Unknown maintenance command' ;;
esac

# The CLI closes its private pipe after the optional task ID. Direct calls
# receive exactly the same validation. The ID is never used as a pathname.
if IFS= read -r task; then
    kit_valid_task_id "$task" || fail 'Invalid task ID'
else
    IFS= read -r task < /proc/sys/kernel/random/uuid
fi
# Data and status live next to the root-installed hooks; the directory and
# snapshot are root-owned and never writable by group or other users.
base=/opt/komari/patchkit
dir=$base/run
mkdir -p -m 0755 "$dir"
for path in "$base" "$dir"; do
    kit_path_stat "$path" || fail 'Untrusted status directory'
    [ "$kit_path_uid:$kit_path_mode" = 0:755 ] || fail 'Untrusted status directory'
done
umask 077
exec 9>"$dir/lock"
flock -n 9 || fail 'Maintenance already running'
work=$(mktemp -d "$dir/.task.XXXXXXXX")
umask 022

# Only one snapshot survives. Keep the latest 32 normalized events in
# memory, never DNF's raw output, repository URLs or package descriptions.
started=$(date +%s)
updated=$started
rc=-1
events=
count=0
newline='
'
publish() {
    stamp=$(date +%s)
    if [ "$stamp" -gt "$updated" ]; then updated=$stamp; fi
    if [ "$count" -ge 32 ]; then events=${events#*"$newline"}; else count=$((count+1)); fi
    events="$events$updated $1 $2 $3$newline"
    printf '%s %s %s %s %s %s\n%s' "$task" "$action" "${pkg:--}" "$started" "$rc" "$$" "$events" > "$work/next"
    mv -fT "$work/next" "$dir/status"
}
finish() {
    rc=$?
    trap - EXIT
    percent=-1
    if [ "$rc" -eq 0 ]; then percent=100; fi
    publish finished "$percent" -
    rm -f -- "$work/output"
    rmdir "$work"
    exit "$rc"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP
publish starting -1 -
if [ -x /usr/bin/dnf5 ]; then
    dnf=/usr/bin/dnf5
elif [ -x /usr/bin/dnf ]; then
    dnf=/usr/bin/dnf
else
    fail 'Missing dnf5 or dnf'
fi
if [ -n "$pkg" ]; then
    [ -x /usr/bin/rpm ] || fail 'Missing rpm'
    /usr/bin/rpm -q -- "$pkg" >/dev/null 2>&1 || fail 'Package is not installed'
fi
if [ "$action" = update ]; then
    publish downloading -1 -
else
    publish installing -1 "${pkg:--}"
fi
# Keep package-manager output out of the terminal and the status snapshot.
# The temporary file lives under the private work directory and is removed
# by the exit trap; the exit status is preserved.
case "$action" in
    update) "$dnf" --refresh makecache > "$work/output" 2>&1 </dev/null ;;
    upgrade) "$dnf" -y upgrade > "$work/output" 2>&1 </dev/null ;;
    upgrade-package) "$dnf" -y upgrade "$pkg" > "$work/output" 2>&1 </dev/null ;;
esac
