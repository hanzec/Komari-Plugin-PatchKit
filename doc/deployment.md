# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

## 1. 确认依赖

采集器支持 Linux x86-64。先区分运行采集器所需的库和查询系统更新所需的服务。

| 版本 | 采集器自身的运行依赖 | 安装方式 |
| --- | --- | --- |
| [v0.1.2 正式版](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.2) | musl 全静态构建，无需动态加载器或节点上的 GLib、GObject、GIO 共享库 | 通过 GitHub Releases 或 HTTPS 镜像远程安装、升级，也可手动部署 |
| [v0.1.1 正式版](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) | 以 Rocky Linux 9（glibc 2.34）为构建基线，需要节点提供 GLib、GObject、GIO 等共享库 | 用对应插件远程安装或手动部署 |

**两个版本都需要节点提供系统 D-Bus、PackageKit 服务和发行版包管理后端。** 全静态采集器内置的是 PackageKit 1.2.8 客户端库。`doctor` 显示节点上的服务版本，可能与客户端版本不同。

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

安装目标为 `/opt/komari/patchkit/patchkit`。首次部署建议先选一台测试机。已有旧版采集器时，请先更新服务端插件，再按[升级与回滚](#升级与回滚)操作。

下载 v0.1.2 的 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/SHA256SUMS)。核对 ZIP 的 SHA-256 后，在 Komari 后台「插件管理」上传并启用该 ZIP。节点能访问 GitHub Releases 时，直接[通过 Komari 远程安装](#通过-komari-远程安装)即可。

### 配置下载镜像

镜像为可选配置。v0.1.2 插件默认从 GitHub Releases 下载 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/patchkit-linux-amd64)。若节点无法访问 GitHub，可按以下步骤改用 HTTPS 镜像。

1. 将上述采集器原样放在镜像的版本目录下。例如让节点能下载 `https://mirror.example.com/patchkit/v0.1.2/patchkit-linux-amd64`。若自行构建，请使用同一次[完整构建](../README.md#构建插件和采集器)的插件 ZIP 和采集器。
2. 进入 **插件设置 → Komari PatchKit → 采集器安装与升级**，在 **Worker 二进制下载地址前缀** 中填入 `https://mirror.example.com/patchkit`，点「保存并重载」。

前缀留空恢复默认值 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。插件去掉末尾斜杠，自动追加 `/v{版本号}/patchkit-linux-amd64`。修改前缀只影响新建批次，已排队和执行中的任务仍使用提交时的地址。

前缀最多 2048 个字符，支持 HTTPS 主机、可选端口和目录。目录可用英文字母、数字及 `._~+:/-`，不能含独立的 `.` 或 `..` 路径段。请勿填写凭据、查询参数或片段，完整地址会进入 Komari 任务记录。节点必须信任镜像证书，重定向也必须使用 HTTPS。

### 通过 Komari 远程安装

v0.1.1 和 v0.1.2 均默认从本项目 GitHub Releases 下载对应版本的采集器。节点须为 Linux x86-64，Agent 以 root 身份运行且允许远程任务，系统有 `curl`、`coreutils`，并能访问下载地址。若条件不满足，可直接[手动部署](#手动部署)，保留现有 Agent 权限和网络策略。

v0.1.2 的远程安装和升级还使用 `flock`（util-linux）锁定目标目录，依赖 GNU `coreutils` 提供的 `timeout`、`sort -V` 等工具。升级时目标目录所在文件系统须支持硬链接。已有的采集器及其上级目录须归 root 所有，不能是符号链接，也不能允许组或其他用户写入。

1. 确认插件已经上传并启用，进入「插件设置 → Komari PatchKit → 打开补丁管理」。
2. 勾选目标节点，点「安装采集器」。核对节点和安装路径。v0.1.2 仅允许首次安装或同版重装，确认下载地址指向对应版本的 GitHub 附件或镜像文件后点「确认安装」。
3. 插件通过 `admin:exec` 下发[固定安装脚本](../src/plugin/deploy.sh.in)。节点下载固定版本的 `patchkit-linux-amd64`，比对插件内置的 SHA-256，再执行 `--version` 核对版本。两项检查通过后才在目标目录原子替换可执行文件。安装不会修改系统软件包、PackageKit、Agent 或权限策略。
4. 在任务记录中逐台确认结果。勾选安装成功的节点，点「节点自检」，通过后点「检查更新」。安装任务本身不验证后端查询能力。

### 升级与回滚

v0.1.2 管理的是 PatchKit 采集器（Worker）。**目标版本由服务端插件构建决定**，不会跟踪 GitHub 最新版、升级 Komari Agent 或安装系统补丁。更换下载镜像不会改变目标版本或 SHA-256。

1. **检测版本。** 在补丁管理页勾选节点，点「检测版本」。Agent 只执行采集器的 `--version`，无需 PackageKit。列表展示上次确认的版本，成功扫描或自检也会更新它。首次读取旧插件数据时用最近一次成功扫描或自检的版本，若曾在节点手动替换文件，请重新检测。
2. **筛选并升级。** 点「待升级」，勾选旧版节点，点「升级采集器」。核对实际目标、版本变化、下载地址和安装路径后点「确认升级」。已匹配、高于目标或版本未知的节点不会升级。脚本在下载前和替换前都核对节点上的原版本，发生变化时停止。
3. **核对结果。** 在节点详情的「任务历史」中勾选「只看采集器升级」，查看手动或自动来源、原版本、目标版本、已确认的实际版本及回滚结果。升级会执行真实的 `doctor` 查询，结果记在升级任务中，不覆盖原有的自检和扫描快照。需要刷新明细时再点「检查更新」。

**自动升级默认关闭。** 在「插件设置 → Komari PatchKit → 采集器安装与升级」开启「自动升级采集器」并保存重载，即授权所有启用定时扫描的节点自动升级。请先核对这些节点和下载源。只有开启后新建的定时扫描成功、节点仍在线且版本落后时，插件才会安排升级。手动检查更新、检测版本或自检均不触发。关闭开关或停用节点定时扫描会跳过尚未下发的自动升级，已下发的任务可能继续执行。

**超时与重试。** 服务端从下发开始等待升级结果，最长 210 秒。超时不代表节点已停止或已回滚。升级失败、超时或下发状态不明时，该节点暂停对同一目标版本的自动重试。先查 Komari 原生任务和节点上的实际文件，确认任务结束并排除故障，再检测版本。仍为旧版时可手动升级。安装或升级成功，或后续检测、扫描、自检确认版本已达到或超过目标时，插件会解除暂停。

**回滚与恢复。** 校验通过后，脚本在同一目录为旧文件创建硬链接 `.patchkit.previous`，原子替换采集器，再运行新版自检。自检通过后移除备份，失败时尝试将旧文件移回原路径。若为 `UPGRADE_ROLLED_BACK`，已恢复旧版，请先排查 D-Bus、PackageKit 和查询权限。

若出现 `UPGRADE_ROLLBACK_FAILED` 或节点异常中断，请检查 `/opt/komari/patchkit/.patchkit.previous`。只要该文件仍在，脚本就会拒绝后续安装和升级。暂停该节点的定时扫描，确认没有在途任务后再处理。

- 先备份现有文件，检查所有者、权限、符号链接和 SHA-256。确认备份是可信的原版本且需要恢复时，在同一目录将备份原子重命名为 `patchkit`。若两个文件已指向同一 inode，核验后仅移走多余的备份链接。
- 无法确认来源时，另存现场文件，从可信产物[手动部署](#手动部署)。恢复后重新检测版本并运行「节点自检」。

### 手动部署

将以下任一组文件复制到 Linux x86-64 节点。请勿混用两个版本的采集器和校验清单。

- v0.1.2 正式版使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/SHA256SUMS)。
- v0.1.1 正式版使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/SHA256SUMS)。

在文件所在目录执行校验。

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

切换为实际 Agent 用户，使用与 Agent 相同的系统环境执行。先确认版本，再检查服务和更新查询。

```sh
/opt/komari/patchkit/patchkit --version
/opt/komari/patchkit/patchkit doctor
/opt/komari/patchkit/patchkit scan
```

`--version` 应显示实际安装的版本号。v0.1.2 的 `doctor` 和 `scan` 各返回一行 `PATCHKIT/2` 加 JSON，成功退出码为 0。新版插件也支持旧采集器的 `PATCHKIT/1`。自检会发起真实 `GetUpdates` 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。可选详情查询有独立的 8 秒预算，超时可能缺少重启提示。

在 **插件设置 → Komari PatchKit → 单节点回包上限（KiB）** 中填入 64–8192 的整数，保存并重载后，新任务采用该值。默认 4096 KiB，按压缩前的 UTF-8 字节计算。插件通过环境变量 `PATCHKIT_MAX_OUTPUT_KIB` 下发上限。本地可用 `/opt/komari/patchkit/patchkit scan --max-output-kib 1024` 复现 1 MiB 的上限。命令行参数优先于环境变量，采集器遇到无效值时返回 `INVALID_ACTION`。

节点有仓库源码时，还可从仓库根目录执行 `sh scripts/check.sh`。[检查脚本](../scripts/check.sh)验证常规 Unix 所有者、模式位、符号链接和文件读、执行权限，再运行 `doctor`。额外的 ACL、SELinux 或服务沙箱限制需在实际服务中核验。

本地排障时可运行 `/opt/komari/patchkit/patchkit doctor --verbose`。日志只写入标准错误，标准输出仍为协议行。Agent 会合并输出流，插件下发的固定命令不附加 `--verbose`。

## 3. 管理端权限与排障

只有管理员会话可用。插件使用系统 RPC 执行查询、安装和升级，启用前应审阅源码。下载前缀由插件设置管理，安装和升级请求不能指定下载地址、校验值、命令、路径或 RPC 方法。默认定时任务只扫描，管理员可另行授权[自动升级采集器](#升级与回滚)。

### 常见问题

**只在 Komari 服务器上传插件，节点工具会自动安装吗？**

不会。管理员要在补丁管理页勾选目标节点，点击「安装采集器」并确认。节点无法访问 GitHub Releases 时，v0.1.2 可[配置下载镜像](#配置下载镜像)，也可手动部署到节点后执行「节点自检」。

**为什么安装成功后仍提示 `SERVICE_UNAVAILABLE`？**

安装脚本只验证下载内容、版本和文件写入。采集器启动成功后，`doctor` 才通过系统总线查询 PackageKit。节点没有安装 PackageKit、D-Bus 无法激活该服务或服务属性读取失败，都可能返回此错误。请在节点上确认对应软件包和后端已安装，并查看服务日志。仅凭此错误无法断定软件包缺失。

**如何区分总线问题、服务问题和采集器启动失败？**

先用 Agent 的身份执行 `--version`，失败时检查架构、文件路径和执行权限。若版本正确，再运行 `doctor`。`BUS_UNAVAILABLE` 表示连接系统总线失败，`SERVICE_UNAVAILABLE` 表示无法读取 PackageKit 服务状态。若 Agent 在容器中，应检查该容器内的服务和权限。

**用了全静态版，为何仍提示缺少共享库？**

核对文件来源和 `SHA256SUMS`。v0.1.1 正式版及 v0.1.2 的 `build/dev/patchkit` 都会动态链接系统库。全静态版应使用 Alpine 完整构建生成的 `dist/patchkit-linux-amd64`，配套的 `release.json` 中 `collector.linkage` 为 `static`。若报错来自 PackageKit 服务或发行版后端，请检查相应组件的依赖。

### 错误码

| 现象 | 建议核对 |
| --- | --- |
| 插件设置找不到 PatchKit | 检查插件管理的安装版本、清单和日志，刷新后台后访问 `/admin/plugins/config?short=patchkit` |
| CSRF | 插件重载后刷新列表。确认管理后台来源与地址栏协议、域名和非默认端口一致，代理未改写请求头 |
| OFFLINE / REMOTE_DISABLED | 查看 Agent 在线状态及 `--disable-web-ssh`。保留已有安全策略 |
| DEPLOY_UNAVAILABLE | 单独编译的插件及动态开发构建没有校验值。请手动部署或使用完整发布的插件 ZIP。若任务期间切换了插件版本，核对目标后重新提交 |
| DEPLOY_UNSUPPORTED | 确认节点是 Linux x86-64 |
| DEPLOY_PERMISSION | 核对 Agent 身份、目录所有者、权限及符号链接。非 root Agent 请由管理员手动部署 |
| DEPLOY_INVALID_PREFIX | 按[镜像配置说明](#配置下载镜像)修正 HTTPS 目录，或清空前缀恢复默认值，保存并重载。此错误不影响扫描和自检 |
| DEPLOY_DOWNLOAD | 核对确认页的完整地址、版本目录、文件名、节点的 `curl`、`coreutils`、HTTPS 证书及下载连通性 |
| DEPLOY_CHECKSUM | 核对插件与采集器是否来自同一次完整构建。保留原文件，核验发布来源和下载内容后再试 |
| DEPLOY_FAILED | 核对磁盘空间、目标路径、执行权限和 `flock`、`timeout` 等工具，检查是否有其他部署正在运行 |
| WORKER_UNKNOWN / WORKER_CHANGED | 确认采集器路径、权限和 `--version` 输出，重新检测版本再提交 |
| WORKER_CURRENT / WORKER_NEWER | 已达到或高于插件目标版本，跳过升级 |
| AUTO_UPGRADE_DISABLED | 核对自动升级开关、定时扫描、在线状态及是否已暂停自动重试 |
| UPGRADE_ROLLED_BACK / UPGRADE_ROLLBACK_FAILED | 前者已恢复旧文件，后者需人工检查备份。详见[升级与回滚](#升级与回滚) |
| START_FAILED | 检查 CPU 架构、采集器路径和执行权限。v0.1.1 另需检查共享库。仅有旧版 `patchkit.pyz` 的节点需部署可执行文件 |
| UNSUPPORTED_PROTOCOL | 核对插件和采集器版本。先升级插件，再替换旧采集器 |
| 提示明细截断（`truncated=true`） | 统计仍然完整。需要更多明细时调高上限并重新扫描。v0.1.0 和 v0.1.1 采集器固定为 64 KiB，需先升级 |
| OUTPUT_TOO_LARGE | 实际回包超过该任务的上限，插件拒绝入库，保留上次成功结果。检查 Agent 合并的额外输出和采集器版本 |
| BUS_UNAVAILABLE | 检查节点的系统 D-Bus 以及 Agent 访问总线的权限 |
| SERVICE_UNAVAILABLE | 检查 PackageKit 是否已安装、服务能否由系统总线激活及相关日志 |
| NOT_AUTHORIZED / QUERY_UNSUPPORTED | 检查当前身份与后端角色，不扩大权限或改用其他通道 |
| SERVER_TIMEOUT / DISPATCH_UNKNOWN | 在原生任务记录和节点侧核实是否还在运行，再决定是否手动重试 |

## 4. 存储、升级和退出

默认数据目录为 Komari 工作目录下的 `data/plugin-data/patchkit/`。包含各节点的 `latest.json`、`doctor.json`、`worker.json`、历史包清单、`runs/*.json`、`schedule.json` 和 `audit/*.jsonl`。升级记录随任务历史清理，默认保留 30 天。采集器版本状态和自动重试暂停记录单独保留。数据含软件版本和管理员 UUID，应限制读取。Komari 原生任务库也保留命令和回包，需单独核查备份与保留周期。

升级前停用定时扫描，核对在途任务，备份上述目录、Komari 配置数据库、原插件 ZIP 和采集器。原生插件重新安装保留数据目录。**在 Komari 1.7.0 中删除插件会同时删除其数据目录**。需要保留数据时请只停用插件。回退时先停用，恢复相互兼容的插件、采集器与数据，再启用。停用后不会继续发新任务，已发到节点的任务可能仍会结束。

升级到 v0.1.2 时，先更新插件，再处理节点。v0.1.2 插件接受 v0.1.0、v0.1.1 和 v0.1.2 的查询回包。v0.1.1 插件无法解析 v0.1.2 的新版本号。

- **从 v0.1.1 迁移**时，安装路径相同。检测版本，按[升级与回滚](#升级与回滚)更新旧采集器。
- **从 v0.1.0 迁移**时，若仅有 `/opt/komari-patchkit/patchkit` 或 `patchkit.pyz`，先点「检测版本」。该操作只检查新路径 `/opt/komari/patchkit/patchkit`。即使历史快照显示旧版，新路径缺少文件也会提示启动失败。确认后点「安装采集器」首次部署到新路径。插件不会改动旧目录或回退到 Python 文件。

核对远程自检和扫描结果后，再恢复定时任务。

卸载节点端时先停用该节点的定时扫描，确认没有运行中的安装、升级或查询，再由管理员移除 `/opt/komari/patchkit/patchkit` 和空的 `patchkit` 子目录。保留 `/opt/komari/` 下的其他文件。旧版文件可在确认无需回退后另行清理。无需移除其他应用可能共用的 PackageKit 或 D-Bus 服务。
