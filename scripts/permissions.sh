#!/bin/sh
# Read-only. Ask sudo to list policy without running APT or the helper.
export PATH=/usr/bin:/bin:/usr/sbin:/sbin LC_ALL=C
log() {
    printf '[PatchKit][%s][%s] %s\n' "$1" "$2" "$3" >&2
}
executable() { [ -f "$1" ] && [ -x "$1" ]; }
policy() {
    # A match does not guarantee passwordless execution. Never echo sudo output.
    log INFO POLICY "检查 $1 $2 的 sudo 规则。"
    if listed=$(timeout -k 1 2 /usr/bin/sudo -n -k -l -u root -- "$1" "$2" </dev/null 2>&1); then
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
log INFO IDENTITY '检查当前执行账号。请使用 Komari Agent 的实际运行账号检测。'
uid=$(id -u 2>/dev/null) || uid=
case "$uid" in
    ''|*[!0-9]*) log ERROR IDENTITY_FAILED '无法确定有效 UID，请检查 id 命令。'; exit 1 ;;
    0) log WARN ROOT_EXECUTION '当前账号为 root，权限过高。' ;;
esac
log INFO BACKEND "当前 UID 为 $uid，正在检查包管理器。"
status=0
if ! executable /usr/bin/apt; then
    if executable /usr/bin/dnf || executable /usr/bin/dnf5; then
        update=not_applicable
        log INFO NOT_APPLICABLE '检测到 DNF，无需配置 APT 权限。'
    else
        update=no_apt
        log ERROR APT_MISSING '没有可执行的 /usr/bin/apt，请核对发行版。'
        status=1
    fi
    upgrade=$update
elif [ "$uid" = 0 ]; then
    update=root
    upgrade=root
elif ! executable /usr/bin/sudo; then
    update=no_sudo
    upgrade=no_sudo
    log ERROR SUDO_MISSING '未找到 /usr/bin/sudo，无法检查维护授权。只读盘点无需 sudo。'
    status=1
else
    helper=/opt/komari/patchkit/apt-maintenance
    log INFO HELPER "检查维护助手 $helper。"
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
    for action in update upgrade; do
        result=$update
        if [ "$action" = upgrade ]; then result=$upgrade; fi
        case "$result" in
            denied) log ERROR APT_PERMISSION_DENIED "$action 已被拒绝，请管理员检查对应的助手授权。"; status=1 ;;
            unknown) log WARN APT_PERMISSION_UNKNOWN "$action 无法确认，请检查 sudo 列表查询是否需要密码或超时。" ;;
            managed) log INFO MANAGED "$action 已匹配维护助手授权。" ;;
            allowed) log WARN DIRECT_APT "$action 仅匹配原生 apt 规则，不能替代维护助手授权。" ;;
        esac
    done
fi
printf 'PATCHKIT-PERMISSIONS/1 %s %s %s\n' "$uid" "$update" "$upgrade"
# The Agent reports policy denials as data, separate from transport failures.
if [ "${1-}" = --agent ]; then exit 0; fi
exit "$status"
