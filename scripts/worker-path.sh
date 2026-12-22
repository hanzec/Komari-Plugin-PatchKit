#!/bin/sh
# Sourced by check.sh and embedded in the Agent's read-only and APT tasks.
# Resolve by effective UID on the node. Never use an Agent-owned binary as root.
path_error() {
    printf 'PatchKit 无法使用 %s，请检查路径、属主和权限。\n' "$1" >&2
    exit 126
}
verify_path() {
    [ ! -L "$1" ] || path_error "$1"
    attrs=$(/usr/bin/stat -c '%u:%a' "$1") || path_error "$1"
    [ "${attrs%:*}" = "$2" ] && [ "$((0${attrs#*:} & 022))" = 0 ] || path_error "$1"
}

uid=$(/usr/bin/id -u) || exit 126
base=/opt/komari/patchkit
for item in /opt /opt/komari "$base"; do verify_path "$item" 0; done
worker=$base/patchkit
owner=0
if [ "$uid" != 0 ] && { [ -L "$base/agents" ] || [ -e "$base/agents" ]; }; then
    verify_path "$base/agents" 0
    [ -d "$base/agents" ] && [ -x "$base/agents" ] || path_error "$base/agents"
    private=$base/agents/$uid
    if [ -L "$private" ] || [ -e "$private" ]; then
        verify_path "$private" "$uid"
        [ -d "$private" ] && [ "$attrs" = "$uid:700" ] || path_error "$private"
        # A grant can precede deployment. Only a missing file permits fallback.
        if [ -L "$private/patchkit" ] || [ -e "$private/patchkit" ]; then
            worker=$private/patchkit
            owner=$uid
        fi
    fi
fi
verify_path "$worker" "$owner"
[ -f "$worker" ] && [ -r "$worker" ] && [ -x "$worker" ] || path_error "$worker"
