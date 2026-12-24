#!/bin/sh
# Root-owned APT entry point. Only the three public commands are in sudoers.
set -efu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 022
cd /
. "$(dirname "$0")/lib/path.sh"
. "$(dirname "$0")/lib/validate.sh"
fail() { printf 'PatchKit: %s\n' "$1" >&2; exit 1; }
[ "$(id -u)" = 0 ] && [ "$#" = 1 ] || fail 'Expected a privileged maintenance command'
installed() {
    dpkg-query -W -f='${db:Status-Status} ${Version}\n' -- "$1"
}
valid_name() {
    kit_valid_package "$1"
}
action=$1
pkg=
case "$1" in
    verify)
        # APT sends the actual .deb paths to this hook before calling dpkg.
        # Enforce the policy even for dependencies and high-priority pins.
        while IFS= read -r deb; do
            name=$(dpkg-deb -f "$deb" Package)
            arch=$(dpkg-deb -f "$deb" Architecture)
            version=$(dpkg-deb -f "$deb" Version)
            [ -z "$PATCHKIT_TARGET" ] || [ "$name" = "$PATCHKIT_TARGET" ] ||
                fail 'Single-package upgrade would change another package'
            old=$(installed "$name:$arch") || fail 'New packages are not allowed'
            case "$old" in 'installed '*) ;; *) fail 'Package is not installed' ;; esac
            dpkg --compare-versions "$version" gt "${old#installed }" ||
                fail 'Downgrades and reinstalls are not allowed'
        done
        exit 0 ;;
    update) set -- update --error-on=any ;;
    upgrade) set -- upgrade ;;
    upgrade-package)
        IFS= read -r pkg || fail 'Missing package name'
        valid_name "$pkg" || fail 'Invalid package name'
        set -- install --only-upgrade "$pkg" ;;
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
# memory, never APT's raw descriptions, URIs, stdout or stderr.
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
    rm -f -- "$work/apt" "$work/output"
    rmdir "$work"
    exit "$rc"
}
trap finish EXIT
trap 'exit 143' TERM
trap 'exit 130' INT
trap 'exit 129' HUP
publish starting -1 -
if [ -n "$pkg" ]; then
    state=$(installed "$pkg") || fail 'Package is not installed'
    case "$state" in 'installed '*) ;; *) fail 'Package is not installed' ;; esac
fi
if [ "$1" != update ]; then
    set -- "$@" -y --no-remove --no-install-recommends \
        -o APT::Get::allow-downgrades=false -o APT::Get::force-yes=false \
        -o APT::Get::allow-change-held-packages=false -o APT::Get::AllowUnauthenticated=false \
        -o DPkg::Options::=--refuse-downgrade \
        -o 'DPkg::Pre-Install-Pkgs::=/opt/komari/patchkit/apt-maintenance verify'
fi
# Status-Fd is a separate machine-readable channel. Only the helper sees
# the private FIFO. Keep raw apt output out of the terminal and the status
# snapshot; preserve the actual exit status of apt-get via wait.
mkfifo -m 0600 "$work/apt"
/usr/bin/setsid -f -w /usr/bin/env -i PATH="$PATH" HOME=/root LC_ALL=C \
    DEBIAN_FRONTEND=noninteractive PATCHKIT_TARGET="$pkg" \
    /usr/bin/apt-get -o APT::Status-Fd=3 "$@" </dev/null >"$work/output" 2>&1 3>"$work/apt" &
apt_pid=$!
previous=
while IFS=: read -r kind name value description; do
    case "$kind" in
        dlstatus) stage=downloading; name=- ;;
        pmstatus)
            case "$description" in Configuring*|'Setting up '*) stage=configuring ;; *) stage=installing ;; esac
            if [ "$name" = dpkg-exec ] || ! valid_name "$name"; then name=-; fi ;;
        *) continue ;;
    esac
    percent=${value%%.*}
    case "$percent" in [0-9]|[1-9][0-9]|100) ;; *) percent=-1 ;; esac
    [ "$previous" != "$stage $percent $name" ] || continue
    previous="$stage $percent $name"
    publish "$stage" "$percent" "$name"
done < "$work/apt"
wait "$apt_pid"
