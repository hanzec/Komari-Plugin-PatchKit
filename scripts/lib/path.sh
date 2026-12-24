# Shared read-only path metadata guard. Never follow a final symlink and never
# open file content. CMake inlines this fragment into generated scripts.
# Return codes: 0 ok, 2 symlink, 3 stat failed, 4 owner mismatch, 5 writable.
kit_path_stat() {
    kit_path_attrs=
    kit_path_uid=
    kit_path_gid=
    kit_path_mode=
    kit_path_error=
    [ ! -L "$1" ] || return 2
    if kit_path_attrs=$(/usr/bin/stat -c '%u:%g:%a' "$1" 2>&1); then
        :
    else
        kit_path_error=$kit_path_attrs
        kit_path_attrs=
        return 3
    fi
    kit_path_uid=${kit_path_attrs%%:*}
    kit_path_rest=${kit_path_attrs#*:}
    kit_path_gid=${kit_path_rest%%:*}
    kit_path_mode=${kit_path_rest##*:}
    return 0
}

# Accept one or more allowed owner UIDs; every caller requires no group or
# other write access on the final component.
kit_path_trusted() {
    kit_path_path=$1
    shift
    kit_path_stat "$kit_path_path" || return $?
    kit_path_allowed=
    for kit_path_owner in "$@"; do
        [ "$kit_path_uid" != "$kit_path_owner" ] || kit_path_allowed=yes
    done
    [ -n "$kit_path_allowed" ] || return 4
    [ "$((0$kit_path_mode & 022))" = 0 ] || return 5
    return 0
}
