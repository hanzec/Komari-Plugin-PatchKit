#!/bin/sh
# Sourced by check.sh and embedded in the Agent's read-only and APT tasks.
# Resolve the shared Worker path for the current Agent user.
. "$(dirname "$0")/lib/path.sh"
path_error() {
    printf 'PatchKit 无法使用 %s，请检查路径、属主和权限。\n' "$1" >&2
    exit 126
}
verify_path() {
    kit_path_trusted "$1" 0 "$uid" || path_error "$1"
    attrs=$kit_path_uid:$kit_path_mode
}

uid=$(/usr/bin/id -u) || exit 126
worker=/opt/komari/patchkit-agent
for item in /opt /opt/komari; do
    verify_path "$item"
    [ -d "$item" ] && [ -r "$item" ] && [ -x "$item" ] || path_error "$item"
done
verify_path "$worker"
[ -f "$worker" ] && [ -r "$worker" ] && [ -x "$worker" ] || path_error "$worker"
