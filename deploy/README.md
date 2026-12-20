# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

## 1. 确认依赖

Linux x86-64 单文件版内置 CPython 与 PyGObject，直接执行。节点需提供系统 D-Bus、PackageKit 服务、包管理后端、GI 运行库和 PackageKitGlib 1.0 类型库。PyInstaller 启动时会解包到临时目录，Agent 需能在该目录加载共享库。临时目录禁止执行时可改用兼容包。兼容包另需 `/usr/bin/python3` 和系统 Python 的 gi 绑定。

以下命令同时覆盖两种部署方式。已有依赖时无需安装，缺少时由管理员评估后按发行版补齐。插件和采集器均不会执行这些安装命令。

Debian 12 / Ubuntu 24.04 对应的包名为

```sh
apt-get install packagekit python3-gi gir1.2-packagekitglib-1.0 dbus
```

Rocky Linux 9 / AlmaLinux 9 / RHEL 9 需核对当前仓库提供的包名及策略。

```sh
dnf install PackageKit PackageKit-glib python3-gobject-base
```

按后端能力判断，`yum` 和 `dnf` 同时存在也只有一条节点记录。传统 YUM 3 缺少可用绑定或后端时保持不支持。DNF5 需单独验证。请勿给 Agent 添加免密 sudo、改写 Polkit 策略或关闭已有的远控限制。

## 2. 校验并部署

### PyInstaller 单文件版

将同一 Release 的 `patchkit-linux-amd64` 和可信 `SHA256SUMS` 复制到 Linux x86-64 节点，在文件所在目录执行

```sh
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
```

确认校验通过。校验清单本身需要可信来源。备份旧文件，由 root 确认目标目录不是符号链接，所有上级目录均不可被普通账号写入，然后在同一目录内替换文件。

```sh
install -d -o root -g root -m 0755 /opt/komari-patchkit
install -o root -g root -m 0755 patchkit-linux-amd64 /opt/komari-patchkit/patchkit.new
mv -f /opt/komari-patchkit/patchkit.new /opt/komari-patchkit/patchkit
```

### 可选的 Python 兼容版

节点上没有可执行的 `/opt/komari-patchkit/patchkit` 时，插件才使用 `patchkit.pyz`。二进制已启动但失败时不会自动重试另一种方式。选择兼容包时请先备份并移走不再使用的二进制。由 root 在可信目录执行

```sh
set -e
grep '  patchkit\.pyz$' SHA256SUMS | sha256sum -c -
install -d -o root -g root -m 0755 /opt/komari-patchkit
install -o root -g root -m 0644 patchkit.pyz /opt/komari-patchkit/patchkit.pyz.new
mv -f /opt/komari-patchkit/patchkit.pyz.new /opt/komari-patchkit/patchkit.pyz
```

### 自检

切换为实际 Agent 用户，使用与 Agent 相同的系统环境执行。仓库中的检查脚本只验证常规 Unix 所有者、模式位、符号链接和可读性，再运行 doctor。额外的 ACL、SELinux 或服务沙箱限制需在实际服务中核验。

```sh
sh deploy/check.sh
if [ -x /opt/komari-patchkit/patchkit ]; then
    /opt/komari-patchkit/patchkit scan
else
    /usr/bin/python3 -I /opt/komari-patchkit/patchkit.pyz scan
fi
```

两次都应返回一行 `PATCHKIT/1` 加 JSON，成功退出码为 0。自检会发起真实 GetUpdates 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。可选详情查询有独立的 8 秒预算，超时可能缺少重启提示。

## 3. 管理端启用与排障

在「插件管理」上传插件 ZIP，确认需要的权限后启用。「插件设置 → Komari PatchKit → 打开补丁管理」可进入只读清单。只有管理员会话可用。插件使用系统 RPC，宿主提供的权限高于只读业务所需，启用前应审阅源码。浏览器不能提交任意命令、路径或 RPC 方法。

| 现象 | 建议核对 |
| --- | --- |
| 插件设置找不到 PatchKit | 检查插件管理的安装版本、清单和日志，刷新后台后访问 `/admin/plugins/config?short=patchkit` |
| CSRF | 插件重载后刷新列表。确认管理后台来源与地址栏协议、域名和非默认端口一致，代理未改写请求头 |
| OFFLINE / REMOTE_DISABLED | 查看 Agent 在线状态及 `--disable-web-ssh`。保留已有安全策略 |
| START_FAILED | 检查 CPU 架构、采集器路径和权限、临时目录执行限制，兼容包还需检查系统 Python |
| GI_MISSING / TYPELIB_MISSING | 核对系统 GI 运行库和 PackageKit typelib，兼容包还需检查系统 Python 的 gi 绑定 |
| BUS_UNAVAILABLE / SERVICE_UNAVAILABLE | 检查系统 D-Bus 与 PackageKit 激活及服务日志 |
| NOT_AUTHORIZED / QUERY_UNSUPPORTED | 检查当前身份与后端角色，不扩大权限或改用其他通道 |
| SERVER_TIMEOUT / DISPATCH_UNKNOWN | 在原生任务记录和节点侧核实是否还在运行，再决定是否手动重试 |

## 4. 存储、升级和退出

默认数据目录为 Komari 工作目录下的 `data/plugin-data/patchkit/`。包含各节点的 `latest.json`、`doctor.json`、历史包清单、`runs/*.json`、`schedule.json` 和 `audit/*.jsonl`。数据含软件版本和管理员 UUID，应限制读取。Komari 原生任务库也保留命令和回包，需单独核查备份与保留周期。

升级前停用定时扫描，核对在途任务，备份上述目录、Komari 配置数据库、原插件 ZIP 和采集器。原生插件重新安装保留数据目录。**在 Komari 1.7.0 中删除插件会同时删除其数据目录**。需要保留数据时请只停用插件。回退时先停用，恢复相互兼容的插件、采集器与数据，再启用。停用后不会继续发新任务，已发到节点的任务可能仍会结束。

卸载节点端时先确认无运行中的查询，再由管理员移除 `/opt/komari-patchkit/` 内的 `patchkit`、`patchkit.pyz` 和空目录。无需移除其他应用可能共用的 PackageKit 或 D-Bus 服务。
