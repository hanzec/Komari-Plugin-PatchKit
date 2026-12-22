#!/bin/sh
# Privilege Helper only inspects the host and prepares Agent directories.
# Never open a file inside an Agent-writable directory as administrator.
set -efu
export PATH=/usr/sbin:/usr/bin:/sbin:/bin LC_ALL=C
umask 077

log() { printf '[PatchKit][%s][%s] %s\n' "$1" "$2" "$3" >&2; }
fail() { log ERROR "$1" "$2"; exit 1; }
usage() { fail INVALID_ARGUMENTS '用法为 privilege-helper.sh check [UID] 或 privilege-helper.sh grant UID。'; }

log INFO REQUEST 'Privilege Helper 正在核对操作和 Agent 身份。'
cd / || fail PATH_ACCESS '无法访问根目录。'
actor=$(id -u) || fail IDENTITY_FAILED '无法读取当前 UID，请检查 id 命令。'
action=${1-}
case "$action:$#" in
    check:1) uid=$actor ;;
    check:2|grant:2) uid=$2 ;;
    *) usage ;;
esac
case "$uid" in ''|0?*|*[!0-9]*) fail INVALID_UID '请填写无前导零的十进制 Agent UID。' ;; esac
[ "${#uid}" -le 10 ] && [ "$uid" -lt 4294967295 ] || fail INVALID_UID 'UID 超出 Linux 有效范围。'
if [ "$action" = grant ] && [ "$actor" != 0 ]; then
    fail ADMIN_REQUIRED '请由节点管理员以 root 身份执行 grant。'
fi
[ "$(id -u "$uid" 2>/dev/null)" = "$uid" ] || fail ACCOUNT_UNKNOWN "找不到 UID=$uid 的账号，请确认 Agent 的实际运行身份。"
gid=$(id -g "$uid") || fail ACCOUNT_UNKNOWN "无法确定 UID=$uid 的主组。"
groups=$(id -G "$uid") || fail ACCOUNT_UNKNOWN "无法确定 UID=$uid 的组。"
log INFO ACCOUNT "目标 Agent UID=$uid，主组 GID=$gid。"
if [ "$uid" = 0 ]; then log WARN ROOT_EXECUTION 'Agent 拥有 root 权限，建议以普通账号运行。'; fi

log INFO PLATFORM '检查 Linux 平台和处理器架构。'
[ "$(uname -s):$(uname -m)" = Linux:x86_64 ] || fail UNSUPPORTED '当前版本仅支持 Linux x86-64。'
log INFO TOOLS '检查目录管理和插件部署所需工具。'
for tool in stat mkdir chmod chown; do
    command -v "$tool" >/dev/null || fail MISSING_TOOL "缺少 $tool，无法检查或设置目录权限。"
done
for tool in curl sha256sum mktemp flock timeout sort; do
    command -v "$tool" >/dev/null || log WARN DEPLOY_TOOL_MISSING "未找到 $tool，请在插件部署前补齐。"
done
log INFO DBUS '检查系统 D-Bus 套接字。'
[ -S /run/dbus/system_bus_socket ] || log WARN BUS_UNAVAILABLE '未发现系统 D-Bus 套接字，采集查询可能失败。'
log INFO PACKAGEKIT '检查 PackageKit 服务文件。'
[ -f /usr/share/dbus-1/system-services/org.freedesktop.PackageKit.service ] ||
    log WARN PACKAGEKIT_MISSING '未发现 PackageKit 服务文件，请在扫描前核对服务状态。'

inspect() {
    attrs=$(stat -c '%u:%g:%a' "$1") || fail PATH_STAT "无法读取 $1 的权限，请检查上级目录。"
    owner=${attrs%%:*}
    group_mode=${attrs#*:}
    group=${group_mode%:*}
    mode=${attrs##*:}
    log INFO PATH "$1（UID=$owner，GID=$group，mode=0$mode）"
}

# A parent is always checked before a child. Only the final UID directory
# belongs to the Agent. Existing /opt and /opt/komari are never modified.
directory() {
    log INFO DIRECTORY "检查 $1。"
    [ ! -L "$1" ] || fail PATH_SYMLINK "$1 是符号链接，请核对实际路径。"
    if [ ! -e "$1" ]; then
        [ "$action" = grant ] && [ "$1" != /opt ] ||
            fail PATH_MISSING "$1 不存在或不可访问，请管理员核对路径和目录授权。"
        log INFO CREATE "创建 $1。"
        mkdir -m "$4" "$1" || fail PATH_CREATE "无法创建 $1，请检查上级目录和文件系统。"
        chown "+$2:+$3" "$1" || fail PATH_OWNER "无法将 $1 设为 UID=$2，GID=$3。"
    fi
    [ -d "$1" ] || fail PATH_TYPE "$1 不是目录，请核对路径。"
    inspect "$1"
    [ "$owner" = "$2" ] || fail PATH_OWNER "$1 的属主 UID=$owner，预期 UID=$2。请先核对目录用途。"
    if [ "$2" = 0 ] && [ "$((0$mode & 022))" != 0 ]; then
        fail PATH_WRITABLE "$1 的权限 mode=0$mode 允许组或其他用户写入，请管理员核实后收紧权限。"
    fi
    if [ "$1" = /opt ] || [ "$1" = /opt/komari ]; then
        if [ "$uid" != 0 ]; then
            case " $groups " in *" $group "*) bit=010 ;; *) bit=001 ;; esac
            [ "$((0$mode & bit))" != 0 ] || fail PATH_ACCESS "请管理员核对 UID=$uid 对 $1 的穿越权限。"
        fi
        return
    fi
    if [ "$attrs" != "$2:$3:$4" ] && [ "$action" = grant ]; then
        log INFO PERMISSIONS "将 $1 设为 GID=$3，mode=0$4。"
        chown "+$2:+$3" "$1" || fail PATH_OWNER "无法设置 $1 的属组。"
        chmod "00$4" "$1" || fail PATH_MODE "无法设置 $1 的权限。"
        inspect "$1"
    fi
    [ "$attrs" = "$2:$3:$4" ] || fail PATH_MODE "$1 应归 $2:$3 所有，权限应为 0$4。"
}

base=/opt/komari/patchkit
directory /opt 0 0 755
directory /opt/komari 0 0 755
directory "$base" 0 0 755
if [ "$uid" != 0 ]; then
    directory "$base/agents" 0 0 755
    directory "$base/agents/$uid" "$uid" "$gid" 700
fi
log INFO COMPLETE '目录权限已核对。请回到 PatchKit 插件页面发起采集器安装或升级。'
printf 'PatchKit Privilege Helper %s OK (UID=%s)\n' "$action" "$uid"
