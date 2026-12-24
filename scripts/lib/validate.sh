# Shared input validation for privileged entry points. Keep package and task
# rules aligned with src/collector/status.cpp and src/plugin/lib/maintenance.js.
kit_valid_package() {
    case "$1" in ''|[!a-z0-9]*|*[!a-z0-9.+-]*|*[!a-z0-9+]) return 1 ;; esac
    [ "${#1}" -ge 2 ] && [ "${#1}" -le 255 ]
}

kit_valid_task_id() {
    case "$1" in ''|*[!0-9]*) return 1 ;; esac
    [ "${#1}" -eq 16 ]
}

kit_valid_account() {
    case "$1" in ''|root|[!a-z_]*|*[!a-z0-9_-]*) return 1 ;; esac
    [ "${#1}" -le 32 ]
}
