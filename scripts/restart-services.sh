#!/bin/sh
# Optional read-only probe, isolated from the Worker in its own subshell.
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
missing() {
    printf 'PATCHKIT-SERVICES/1 none unavailable missing 0\n'
    exit 0
}
for tool in timeout awk id; do command -v "$tool" >/dev/null || missing; done
if command -v needrestart >/dev/null; then
    source=needrestart
    set -- needrestart -b -r l -l
elif command -v dnf5 >/dev/null; then
    source=dnf5
    set -- dnf5 --cacheonly --quiet needs-restarting --services
elif command -v dnf >/dev/null; then
    source=dnf
    set -- dnf --cacheonly --quiet needs-restarting --services
else
    missing
fi
uid=$(id -u) || missing
# Stream only the allowlisted unit names. Carry the exit status through the
# pipe so a timeout can never look like a successful empty list.
result=$({
    rc=0
    # DNF itself may be installed without the needs-restarting plugin.
    # Keep diagnostics separate from the stream of service names.
    exec 3>&1
    diagnostic=$(timeout -k 1 11 "$@" </dev/null 2>&1 >&3) || rc=$?
    case "$source:$rc:$diagnostic" in
        dnf:1:*"No such command: needs-restarting"*|dnf5:1:*'Unknown argument "needs-restarting"'*) rc=127 ;;
    esac
    printf '\n:exit %s\n' "$rc"
} | awk -v tool="$source" -v uid="$uid" '
    BEGIN {
        prefix = "PATCHKIT-SERVICES/1 " tool " "
        state = uid == "0" ? "ok none" : "partial permission"
        limit = 8192 - length(prefix state " 0\n")
    }
    /^:exit [0-9]+$/ { rc = $2; ended++; next }
    /^$/ { next }
    tool == "needrestart" {
        if (/^NEEDRESTART-VER: /) version = 1
        if (!sub(/^NEEDRESTART-SVC: /, "")) next
    }
    {
        if (length($0) > 255 || $0 !~ /^([a-zA-Z0-9_.:@-]|\\x[0-9a-fA-F][0-9a-fA-F])+\.service$/) {
            invalid = 1
            next
        }
        if ($0 in seen) next
        if (count >= 64 || length(units) + 1 + length($0) > limit) {
            truncated = 1
            next
        }
        seen[$0] = 1
        units = units " " $0
        count++
    }
    END {
        if (ended != 1 || rc == 124 || rc == 137) print prefix "failed timeout 0"
        else if (rc == 127) print prefix "unavailable missing 0"
        else if (rc != 0 && !(tool == "dnf5" && rc == 1 && count)) print prefix "failed failed 0"
        else if (invalid || (tool == "needrestart" && !version && !count)) print prefix "failed invalid 0"
        else print prefix state " " (truncated + 0) units
    }') || result="PATCHKIT-SERVICES/1 $source failed failed 0"
printf '%s\n' "$result"
