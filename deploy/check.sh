#!/bin/sh
# Run as the Agent's service user. No changes to packages, D-Bus or policies.
set -eu
binary=/opt/komari-patchkit/patchkit
file=$binary
if [ ! -x "$binary" ]; then
    file=$binary.pyz
    if [ ! -f "$file" ] || [ ! -x /usr/bin/python3 ]; then
        echo '缺少可执行的 patchkit 或兼容版 patchkit.pyz 和 /usr/bin/python3' >&2
        exit 1
    fi
fi
for item in /opt /opt/komari-patchkit "$file"; do
    if [ -L "$item" ] || [ ! -e "$item" ] || [ "$(stat -c %u "$item")" != 0 ] ||
       [ "$((0$(stat -c %a "$item") & 022))" != 0 ]; then
        echo "请检查路径是否存在、由 root 所有、非符号链接且组和其他用户不可写 $item" >&2
        exit 1
    fi
done
if [ ! -f "$file" ] || [ ! -r "$file" ]; then
    echo 'Agent 无法读取采集器' >&2
    exit 1
fi
if [ "$file" = "$binary" ]; then
    exec "$binary" doctor
fi
exec /usr/bin/python3 -I "$file" doctor
