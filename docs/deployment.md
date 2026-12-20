# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

## 1. 确认依赖

v0.1.1 采集器为 Linux x86-64 可执行文件，发布构建以 Rocky Linux 9（glibc 2.34）为基线。程序静态链接 `packagekit-glib2` 1.2.8 客户端。节点需提供系统 D-Bus、PackageKit 服务、发行版包管理后端以及 GLib、GObject、GIO 等共享库。客户端版本和节点服务版本可以不同，自检显示的是节点服务版本。

采集器无需 Python、PyGObject 或 GI 类型库。发行版自身的包管理工具仍可能依赖这些组件，请保留其依赖。已有服务可用时无需安装，缺少时由管理员评估后按发行版补齐。插件和采集器均不会执行以下命令。

Debian 12 / Ubuntu 24.04 可通过 APT 安装。

```sh
apt-get install packagekit dbus
```

Rocky Linux 9 / AlmaLinux 9 / RHEL 9 需核对当前仓库提供的包名及策略。

```sh
dnf install PackageKit dbus
```

采集器识别 `apt`、`aptcc`、`dnf` 和 `dnf5`，要求后端支持 `GetUpdates`。即使 `yum` 和 `dnf` 同时存在，也只有一条节点记录。传统 YUM 3 后端不支持，DNF5 需单独验证。请勿给 Agent 添加免密 sudo、改写 Polkit 策略或关闭已有的远控限制。

## 2. 安装采集器

安装目标为 `/opt/komari/patchkit/patchkit`。首次部署建议先选一台测试机。更新前备份已有采集器，暂停定时扫描并确认没有在途任务。

### 通过 Komari 安装

使用 [v0.1.1 Release](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) 中的 `komari-plugin-patchkit.zip`。仅用 `plugin` 目标编译的 ZIP 没有内置采集器校验值，无法远程安装。

节点须为 Linux x86-64，Agent 以 root 身份运行且允许远程任务，系统有 `curl`、`coreutils`，并可通过 HTTPS 访问 GitHub Releases 及其附件下载地址。若 Agent 使用非特权账户或节点无法访问 GitHub，可直接[手动部署](#手动部署)，保留现有 Agent 权限和网络策略。

1. 在 Komari 后台「插件管理」上传并启用插件。进入「插件设置 → Komari PatchKit → 打开补丁管理」。
2. 勾选目标节点，点「安装采集器」。核对节点与将要写入的文件，点「确认安装」提交。
3. 插件通过 `admin:exec` 下发[固定安装脚本](../src/plugin/deploy.sh.in)。节点下载固定版本的 `patchkit-linux-amd64`，比对插件内置的 SHA-256，再执行 `--version` 核对版本。两项检查通过后才在目标目录原子替换可执行文件。安装不会修改系统软件包、PackageKit、Agent 或权限策略。
4. 在任务记录中逐台确认结果。勾选安装成功的节点，点「节点自检」，通过后点「检查更新」。安装任务本身不验证后端查询能力。

### 手动部署

将同次发布的 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/patchkit-linux-amd64) 和可信 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/SHA256SUMS) 复制到 Linux x86-64 节点，在文件所在目录执行校验。

```sh
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
```

校验通过后，由管理员确认目标目录及其上级目录由 root 所有、非符号链接且普通账号不可写。以 root 身份在同一目录内替换文件。

```sh
set -e
install -d -o root -g root -m 0755 /opt/komari/patchkit
install -o root -g root -m 0755 patchkit-linux-amd64 /opt/komari/patchkit/patchkit.new
mv -Tf /opt/komari/patchkit/patchkit.new /opt/komari/patchkit/patchkit
```

### 在节点上自检

切换为实际 Agent 用户，使用与 Agent 相同的系统环境执行。仓库中的[检查脚本](../scripts/check.sh)验证常规 Unix 所有者、模式位、符号链接和文件读、执行权限，再运行 `doctor`。额外的 ACL、SELinux 或服务沙箱限制需在实际服务中核验。以下命令从仓库根目录运行。

```sh
sh scripts/check.sh
/opt/komari/patchkit/patchkit scan
```

两次都应返回一行 `PATCHKIT/1` 加 JSON，成功退出码为 0。自检会发起真实 GetUpdates 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。可选详情查询有独立的 8 秒预算，超时可能缺少重启提示。

本地排障时可运行 `/opt/komari/patchkit/patchkit doctor --verbose`。日志只写入标准错误，标准输出仍为协议行。Agent 会合并输出流，插件下发的固定命令不附加 `--verbose`。

## 3. 管理端权限与排障

只有管理员会话可用。插件使用系统 RPC 执行查询与采集器安装，启用前应审阅源码。浏览器不能指定下载地址、校验值、命令、路径或 RPC 方法。定时任务只会发起扫描。

| 现象 | 建议核对 |
| --- | --- |
| 插件设置找不到 PatchKit | 检查插件管理的安装版本、清单和日志，刷新后台后访问 `/admin/plugins/config?short=patchkit` |
| CSRF | 插件重载后刷新列表。确认管理后台来源与地址栏协议、域名和非默认端口一致，代理未改写请求头 |
| OFFLINE / REMOTE_DISABLED | 查看 Agent 在线状态及 `--disable-web-ssh`。保留已有安全策略 |
| DEPLOY_UNAVAILABLE | 使用完整发布的插件 ZIP。若任务期间切换了插件版本，核对目标后重新提交 |
| DEPLOY_UNSUPPORTED | 确认节点是 Linux x86-64 |
| DEPLOY_PERMISSION | 核对 Agent 身份、目录所有者、权限及符号链接。非 root Agent 请由管理员手动部署 |
| DEPLOY_DOWNLOAD | 核对节点的 `curl`、`coreutils`、HTTPS 证书及 GitHub 附件下载连通性 |
| DEPLOY_CHECKSUM | 核对插件与采集器是否来自同一次完整构建。保留原文件，核验发布来源和下载内容后再试 |
| DEPLOY_FAILED | 核对共享库、磁盘空间、目标路径和执行权限，确认采集器能正常输出 `--version` |
| START_FAILED | 检查 CPU 架构、采集器路径、执行权限和所需共享库。仅有旧版 `patchkit.pyz` 的节点需部署可执行文件 |
| UNSUPPORTED_PROTOCOL | 核对插件和采集器版本。先升级插件，再替换旧采集器 |
| BUS_UNAVAILABLE / SERVICE_UNAVAILABLE | 检查系统 D-Bus 与 PackageKit 激活及服务日志 |
| NOT_AUTHORIZED / QUERY_UNSUPPORTED | 检查当前身份与后端角色，不扩大权限或改用其他通道 |
| SERVER_TIMEOUT / DISPATCH_UNKNOWN | 在原生任务记录和节点侧核实是否还在运行，再决定是否手动重试 |

## 4. 存储、升级和退出

默认数据目录为 Komari 工作目录下的 `data/plugin-data/patchkit/`。包含各节点的 `latest.json`、`doctor.json`、历史包清单、`runs/*.json`、`schedule.json` 和 `audit/*.jsonl`。数据含软件版本和管理员 UUID，应限制读取。Komari 原生任务库也保留命令和回包，需单独核查备份与保留周期。

升级前停用定时扫描，核对在途任务，备份上述目录、Komari 配置数据库、原插件 ZIP 和采集器。原生插件重新安装保留数据目录。**在 Komari 1.7.0 中删除插件会同时删除其数据目录**。需要保留数据时请只停用插件。回退时先停用，恢复相互兼容的插件、采集器与数据，再启用。停用后不会继续发新任务，已发到节点的任务可能仍会结束。

从 v0.1.0 迁移时，先升级插件，再按第 2 节将采集器部署到 `/opt/komari/patchkit/patchkit`。新版插件接受 v0.1.0 和 v0.1.1 的查询回包，但不会查找旧目录 `/opt/komari-patchkit/`，也不会回退到 `patchkit.pyz`。核对远程自检和扫描结果后，再恢复定时任务。

卸载节点端时先确认没有运行中的安装或查询，再由管理员移除 `/opt/komari/patchkit/patchkit` 和空的 `patchkit` 子目录。保留 `/opt/komari/` 下的其他文件。旧版文件可在确认无需回退后另行清理。无需移除其他应用可能共用的 PackageKit 或 D-Bus 服务。
