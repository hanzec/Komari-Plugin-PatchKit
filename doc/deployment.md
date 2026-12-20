# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

## 1. 确认依赖

采集器支持 Linux x86-64。先区分运行采集器所需的库和查询系统更新所需的服务。

| 版本 | 采集器自身的运行依赖 | 安装方式 |
| --- | --- | --- |
| v0.1.2 本地预览版 | musl 全静态构建，无需动态加载器或节点上的 GLib、GObject、GIO 共享库 | 通过 HTTPS 镜像远程安装或手动部署同次构建的文件 |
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

安装目标为 `/opt/komari/patchkit/patchkit`。首次部署建议先选一台测试机。更新前备份已有采集器，暂停定时扫描并确认没有在途任务。

### 配置下载镜像

v0.1.2 尚未发布，默认 GitHub 地址没有对应附件。若要远程试用，请用同一次[完整构建](../README.md#构建插件和采集器)的插件 ZIP 和采集器。

1. 将 `dist/patchkit-linux-amd64` 原样放在镜像的版本目录下。例如让节点能下载 `https://mirror.example.com/patchkit/v0.1.2/patchkit-linux-amd64`。
2. 在 Komari 后台上传并启用同次构建的插件，进入 **插件设置 → Komari PatchKit → 采集器安装**，在 **Worker 二进制下载地址前缀** 中填入 `https://mirror.example.com/patchkit`，点「保存并重载」。

前缀留空恢复默认值 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。插件去掉末尾斜杠，自动追加 `/v{版本号}/patchkit-linux-amd64`。修改前缀只影响新建批次，已排队和执行中的任务仍使用提交时的地址。

前缀最多 2048 个字符，支持 HTTPS 主机、可选端口和目录。目录可用英文字母、数字及 `._~+:/-`，不能含独立的 `.` 或 `..` 路径段。请勿填写凭据、查询参数或片段，完整地址会进入 Komari 任务记录。节点必须信任镜像证书，重定向也必须使用 HTTPS。

### 通过 Komari 远程安装

[v0.1.1 正式版](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) 从本项目 GitHub Releases 下载。v0.1.2 预览版可按上文配置镜像。节点须为 Linux x86-64，Agent 以 root 身份运行且允许远程任务，系统有 `curl`、`coreutils`，并能访问下载地址。若条件不满足，可直接[手动部署](#手动部署)，保留现有 Agent 权限和网络策略。

1. 确认插件已经上传并启用，进入「插件设置 → Komari PatchKit → 打开补丁管理」。
2. 勾选目标节点，点「安装采集器」。核对节点和安装路径。使用 v0.1.2 时还应确认完整下载地址与镜像文件地址一致，再点「确认安装」。
3. 插件通过 `admin:exec` 下发[固定安装脚本](../src/plugin/deploy.sh.in)。节点下载固定版本的 `patchkit-linux-amd64`，比对插件内置的 SHA-256，再执行 `--version` 核对版本。两项检查通过后才在目标目录原子替换可执行文件。安装不会修改系统软件包、PackageKit、Agent 或权限策略。
4. 在任务记录中逐台确认结果。勾选安装成功的节点，点「节点自检」，通过后点「检查更新」。安装任务本身不验证后端查询能力。

### 手动部署

将以下任一组文件复制到 Linux x86-64 节点。请勿混用两个版本的采集器和校验清单。

- v0.1.2 本地预览版使用[全静态构建](../README.md#构建插件和采集器)生成的 `dist/patchkit-linux-amd64` 和 `dist/SHA256SUMS`。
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

只有管理员会话可用。插件使用系统 RPC 执行查询与采集器安装，启用前应审阅源码。下载前缀由插件设置管理，安装请求不能指定下载地址、校验值、命令、路径或 RPC 方法。定时任务只会发起扫描。

### 常见问题

**只在 Komari 服务器上传插件，节点工具会自动安装吗？**

不会。管理员要在补丁管理页勾选目标节点，点击「安装采集器」并确认。预览版需先[配置下载镜像](#配置下载镜像)，也可手动部署到节点后执行「节点自检」。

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
| DEPLOY_FAILED | 核对磁盘空间、目标路径和执行权限，确认采集器能正常输出 `--version` |
| START_FAILED | 检查 CPU 架构、采集器路径和执行权限。v0.1.1 另需检查共享库。仅有旧版 `patchkit.pyz` 的节点需部署可执行文件 |
| UNSUPPORTED_PROTOCOL | 核对插件和采集器版本。先升级插件，再替换旧采集器 |
| 提示明细截断（`truncated=true`） | 统计仍然完整。需要更多明细时调高上限并重新扫描。v0.1.0 和 v0.1.1 采集器固定为 64 KiB，需先升级 |
| OUTPUT_TOO_LARGE | 实际回包超过该任务的上限，插件拒绝入库，保留上次成功结果。检查 Agent 合并的额外输出和采集器版本 |
| BUS_UNAVAILABLE | 检查节点的系统 D-Bus 以及 Agent 访问总线的权限 |
| SERVICE_UNAVAILABLE | 检查 PackageKit 是否已安装、服务能否由系统总线激活及相关日志 |
| NOT_AUTHORIZED / QUERY_UNSUPPORTED | 检查当前身份与后端角色，不扩大权限或改用其他通道 |
| SERVER_TIMEOUT / DISPATCH_UNKNOWN | 在原生任务记录和节点侧核实是否还在运行，再决定是否手动重试 |

## 4. 存储、升级和退出

默认数据目录为 Komari 工作目录下的 `data/plugin-data/patchkit/`。包含各节点的 `latest.json`、`doctor.json`、历史包清单、`runs/*.json`、`schedule.json` 和 `audit/*.jsonl`。数据含软件版本和管理员 UUID，应限制读取。Komari 原生任务库也保留命令和回包，需单独核查备份与保留周期。

升级前停用定时扫描，核对在途任务，备份上述目录、Komari 配置数据库、原插件 ZIP 和采集器。原生插件重新安装保留数据目录。**在 Komari 1.7.0 中删除插件会同时删除其数据目录**。需要保留数据时请只停用插件。回退时先停用，恢复相互兼容的插件、采集器与数据，再启用。停用后不会继续发新任务，已发到节点的任务可能仍会结束。

升级到 v0.1.2 时，先更新插件，再按第 2 节将采集器部署到 `/opt/komari/patchkit/patchkit`。v0.1.2 插件接受 v0.1.0、v0.1.1 和 v0.1.2 的查询回包。v0.1.1 插件无法解析 v0.1.2 的新版本号。升级不会查找旧目录 `/opt/komari-patchkit/`，也不会回退到 `patchkit.pyz`。核对远程自检和扫描结果后，再恢复定时任务。

卸载节点端时先确认没有运行中的安装或查询，再由管理员移除 `/opt/komari/patchkit/patchkit` 和空的 `patchkit` 子目录。保留 `/opt/komari/` 下的其他文件。旧版文件可在确认无需回退后另行清理。无需移除其他应用可能共用的 PackageKit 或 D-Bus 服务。
