#!/bin/sh
# Run as the Agent's service user. No changes to packages, D-Bus or policies.
set -eu
file=/opt/komari/patchkit/patchkit
for item in /opt /opt/komari /opt/komari/patchkit "$file"; do
    if [ -L "$item" ] || [ ! -e "$item" ] || [ "$(stat -c %u "$item")" != 0 ] ||
       [ "$((0$(stat -c %a "$item") & 022))" != 0 ]; then
        echo "请检查路径是否存在、由 root 所有、非符号链接且组和其他用户不可写 $item" >&2
        exit 1
    fi
done
if [ ! -f "$file" ] || [ ! -r "$file" ] || [ ! -x "$file" ]; then
    echo 'Agent 无法读取或执行采集器' >&2
    exit 1
fi
exec "$file" doctor
