# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

采集器二进制统一放在 Komari Agent 可执行文件同级：经典安装为 `/opt/komari/patchkit-agent`（Agent 可执行文件为 `/opt/komari/agent`）。脚本和运行数据放在 `/opt/komari/patchkit/`，需要 root 权限的维护 hooks 由 root 执行 `patchkit-agent deploy` 安装到该目录。安装采集器、版本检测、自检和只读扫描都不需要 root，也不会触发提权提示。

## 1. 确认依赖

采集器支持 Linux x86-64，全静态链接 musl 和 PackageKit 1.2.8 客户端库，无需 Python、PyGObject 或节点上的 GLib 共享库。

**自检和扫描需要节点提供系统 D-Bus、PackageKit 服务和发行版包管理后端。** 采集器识别 `apt`、`aptcc`、`dnf`、`dnf5`；Rocky Linux、RHEL、AlmaLinux 等系统上的 `yum` 通常指向 DNF，因此只读扫描同样支持，传统 YUM 3 后端不支持。自检和扫描不会主动刷新仓库、安装软件包或重启服务。

主动[软件包维护](#软件包维护apt--dnf)还需要节点上有 `apt-get` 或 `dnf`/`dnf5`，非 root Agent 还需要 `sudo`。只读盘点不需要这些提权条件。插件和采集器不会自动为用户授予 sudo 权限或修改系统软件包。

## 2. 安装采集器

下载 v0.1.12 的 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/SHA256SUMS)。核对插件的 SHA-256 后，在 Komari 后台「插件管理」上传并启用 ZIP。

节点须允许远程任务，提供 `curl`、GNU `coreutils`、`sha256sum` 和 `mktemp`，并能访问下载地址。运行 Agent 的账号需要对 Agent 所在目录（经典安装为 `/opt/komari`）有写权限，才能更新 `/opt/komari/patchkit-agent`。

### 通过 Komari 远程安装

1. 在「插件设置 → Komari PatchKit → 打开补丁管理」中点开节点行。在详情中的采集器操作里点「安装采集器」，核对目标、版本和下载源后确认。
2. 插件通过 `admin:exec` 下发一条很短的命令：如果 `/opt/komari/patchkit-agent` 已存在且 `--version` 等于目标版本，直接返回成功并跳过下载；否则下载到同目录临时文件，核对构建内嵌的 SHA-256 和目标版本后，以当前 Agent 账号权限原子替换 `/opt/komari/patchkit-agent`（`0755`）。
3. 安装阶段不创建维护 hooks、不写入 sudoers、不调用 `deploy`、不需要 root。失败时返回有界错误帧和日志，旧二进制在替换成功前保持不变。
4. 在「查看结果」核对每台节点的结果。安装成功后节点会自动加入默认定时扫描，首轮等待完整间隔并错峰；需要立即盘点时可手动点「检查更新」或「节点自检」。首次安装只验证文件与版本。安装不会修改系统软件包、PackageKit、Agent 或 sudo 策略。

仅 root 或普通账号均可使用同一路径；文件属主和权限沿用运行 Agent 的账号。Agent 账号无法写入 Agent 目录时，由管理员按该账号权限修正目录后重试，不需要提权脚本。

### 配置下载镜像

默认使用 GitHub Releases。若节点无法访问 GitHub，可按以下步骤配置 HTTPS 镜像。

1. 将 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/patchkit-linux-amd64) 原样放到版本目录，例如 `https://mirror.example.com/patchkit/v0.1.12/`。若自行构建，请使用同一次[完整构建](../README.md#构建插件和采集器)的插件 ZIP 和采集器。不需要额外的脚本文件。
2. 进入 **插件设置 → Komari PatchKit → 采集器安装与升级**，在 **Worker 二进制下载地址前缀** 中填入 `https://mirror.example.com/patchkit`，点「保存并重载」。

前缀留空恢复默认值 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。插件去掉末尾斜杠，自动追加 `/v{版本号}/patchkit-linux-amd64`。修改前缀只影响新建批次，已排队和执行中的任务仍使用提交时的地址。

前缀最多 2048 个字符，支持 HTTPS 主机、可选端口和目录。目录可用英文字母、数字及 `._~+:/-`，不能含独立的 `.` 或 `..` 路径段。请勿填写凭据、查询参数或片段，完整地址会进入 Komari 任务记录。节点必须信任镜像证书，重定向也必须使用 HTTPS。

### 手动部署

将同版本的 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/patchkit-linux-amd64) 与 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/SHA256SUMS) 保存到节点管理员控制的目录并校验：

```sh
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
```

切换到实际运行 Agent 的账号，安装到 `/opt/komari/patchkit-agent`：

```sh
(
    set -e
    dir=/opt/komari
    tmp=$(mktemp "$dir/.patchkit-agent.XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    install -m 0755 patchkit-linux-amd64 "$tmp"
    mv -Tf "$tmp" "$dir/patchkit-agent"
)
```

安装后运行 `/opt/komari/patchkit-agent --version` 核对版本。不要混用不同版本的插件、采集器和校验清单。

### 在节点上自检

切换为实际运行 Agent 的账号执行：

```sh
worker=/opt/komari/patchkit-agent
"$worker" --version
"$worker" doctor
"$worker" scan
```

`--version` 应显示实际安装的版本号。`doctor` 和 `scan` 各返回一行 `PATCHKIT/2` 加 JSON，成功退出码为 0；新版插件也支持旧采集器的 `PATCHKIT/1`。自检会发起真实 `GetUpdates` 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。

在 **插件设置 → Komari PatchKit → 单节点回包上限（KiB）** 中填入 64–8192 的整数，保存并重载后，新任务采用该值。默认 4096 KiB，按压缩前的 UTF-8 字节计算。插件通过环境变量 `PATCHKIT_MAX_OUTPUT_KIB` 下发上限。本地可用 `"$worker" scan --max-output-kib 1024` 复现 1 MiB 的上限。

节点有仓库源码时，还可从仓库根目录执行 `sh scripts/check.sh`。本地排障时可运行 `"$worker" doctor --verbose`；日志只写入标准错误，标准输出仍为协议行。

## 3. 升级

目标版本由当前插件构建决定，不会跟踪 GitHub 最新版、升级 Komari Agent 或安装系统补丁。更换下载镜像不会改变目标版本或 SHA-256。

1. **检测版本。** 点开节点行，在详情中的采集器操作里点「检测版本」。Agent 执行 `/opt/komari/patchkit-agent --version`，无需 PackageKit。列表展示上次确认的版本，成功扫描或自检也会更新它。
2. **筛选并升级。** 点顶部「待升级」筛选低版本节点，再逐个点开节点行，在详情中的采集器操作里点「升级采集器」。核对实际目标、版本变化、下载地址和安装位置后点「确认升级」。已匹配、高于目标或版本未知的节点不会升级；安装采集器仅在首次部署或同版本重装时可用。
3. **核对结果。** 升级同样只下载、校验并原子替换 `/opt/komari/patchkit-agent`；本地已是目标版本时直接跳过。不自动运行 `doctor`、不创建备份、不回滚；升级后下一轮定时扫描会继续检查，只有上次扫描失败时才自动运行一次 `doctor` 排查。点「任务历史 → 只看采集器升级」查看原版本和目标版本。升级不会覆盖原有的自检和扫描快照。

**自动升级始终生效。** 定时扫描成功时，采集器回包中的 `collector_version` 会作为当前采集器版本写入节点状态；若该版本与当前服务端目标版本不同且低于目标，插件会自动为在线节点创建一个 `upgrade` 批次升级到配套版本；返回当前版本不触发，高于目标不会降级。节点需仍在定时扫描列表中且未因上次升级失败而暂停自动重试。旧版插件保存的「自动升级关闭」配置不再生效，也没有关闭开关；停用节点定时扫描会跳过尚未下发的自动升级，已下发的任务可能继续执行。升级失败、超时或状态不明后可在节点详情中手动重试升级。自动升级成功后会立即自动重新扫描一次（来源「自动检查」），使新采集器上报当前版本与 PackageKit InfoEnum 分类依据；手动安装/升级不会自动发起扫描。

**定时扫描默认对全部机器开启。** 所有节点（包括升级前已存在的节点，以及尚未确认采集器版本的节点）会自动加入定时扫描，无需管理员逐个手动启用。首轮等待一个完整扫描间隔并应用随机错峰；尚未安装采集器的节点会按时尝试并记录启动失败，安装采集器后即可正常扫描。管理员可在补丁管理页「定时扫描」中停用所选节点；停用状态会持久保存，重载后不会自动恢复，可再次手动启用。

**扫描失败自动诊断。** 最近一次扫描失败且错误可由自检进一步定位时（例如 `BUS_UNAVAILABLE`、`SERVICE_UNAVAILABLE`、`TRANSACTION_FAILED`、`NOT_AUTHORIZED`、权限探测失败或无法解析的回包），插件自动为该节点创建一次 `doctor` 任务收集 PackageKit 服务、系统总线和权限信息，并显示在任务历史中（来源「自动检查」）。同一次失败只运行一次：已有更新的自检（手动或自动）后不再重复触发，自动自检失败不会再次自检；下一次扫描再次失败才会产生新的一次诊断。`START_FAILED`、`REMOTE_DISABLED`、`TIMEOUT`、`TASK_MISMATCH`、`OUTPUT_TOO_LARGE` 等自身已能说明原因的失败不触发自动自检；节点离线时暂不创建，恢复在线后补齐一次。成功扫描、安装和升级都不会额外运行自检。

**超时与重试。** 服务端从下发开始等待升级结果，最长 230 秒。超时不代表节点已停止。升级失败、超时或下发状态不明时，该节点暂停对同一目标版本的自动重试。先确认节点实际版本并排除故障，再检测版本或手动升级。

**恢复指定版本。** 采集器不创建备份，也不会自动回滚。需要切换版本时，按[手动部署](#手动部署)替换 `/opt/komari/patchkit-agent` 为可信的同版本产物，再在节点详情中重新检测版本并运行「节点自检」。

## 4. 软件包维护（APT / DNF）

主动刷新索引、升级软件包与只读盘点相互独立。只读扫描/自检使用 PackageKit，不需要下面任何授权；只有管理员在面板点击刷新或升级时，才会检查对应包管理器的维护权限。

支持的操作：

- 刷新索引：APT 执行 `apt-get update --error-on=any`；DNF/DNF5 执行 `makecache --refresh`，只刷新仓库元数据，不升级软件包。
- 升级全部：APT 执行 `apt-get upgrade`；DNF/DNF5 执行 `upgrade -y`。升级可能运行软件包维护脚本、影响正在运行的服务，请安排在维护窗口。
- 升级指定包：仅升级一个已安装的包。
- 查询状态/日志：查看当前或最近一次维护的阶段、进度和退出码。

### 首次授权：root 执行 deploy

缺少维护权限时，维护面板会显示错误与需要节点管理员以 root 执行的命令：

```sh
/usr/bin/sudo /opt/komari/patchkit-agent deploy
```

`deploy` 只做维护 hook 安装，不安装采集器、不授权通用 sudo，也不在扫描或安装阶段运行。它会：

1. 自动检测节点上的 `apt-get`、`dnf5` 或 `dnf`；也可显式指定 `apt` 或 `dnf`：`patchkit-agent deploy apt`、`patchkit-agent deploy dnf`。
2. 以 `/opt/komari/patchkit-agent` 的属主作为目标 Agent 账号；需要显式指定时加 `--uid <UID>`。
3. 在 `/opt/komari/patchkit/` 下安装 root 所有的 `apt-maintenance`、`dnf-maintenance` 维护 hooks（`0755`）和 `run/` 运行目录（`0755`）。
4. 使用 `visudo` 校验并写入 `/etc/sudoers.d/komari-patchkit-<账号>-apt` 或 `-dnf`（`0440`），仅允许该 Agent 账号通过固定 helper 执行 `update`、`upgrade`、`upgrade-package`。规则不授予通用 shell、apt-get、dnf 或 sudo 权限。
5. 不添加回滚；失败时保留已有采集器、旧 hooks 和已有 sudoers 文件。

安装成功后回到面板重试刷新/升级即可。

如果 Agent 本身以 root 运行（UID 0），不需要 `deploy` 或 sudoers：维护时会直接把内嵌 hooks 写入 `/opt/komari/patchkit/` 并以 root 身份执行；面板不会提示提权。非 root Agent 缺少 `/usr/bin/sudo` 时，面板会提示先安装 sudo，再执行 `deploy`。

### 运行与日志

维护命令由 Agent 运行 `patchkit-agent update` / `upgrade` / `update <包名>`，非 root 时通过 `sudo -n` 调用对应 hook，不经过 shell 拼接包名。hook 只回传阶段计数和受限日志，不保存软件源 URL、包描述或完整原始输出。状态快照与锁位于 `/opt/komari/patchkit/run/`（root 所有，Agent 只读状态），不暴露其他节点或账号的数据。

手动在节点终端执行命令（使用运行 Agent 的账号）也可以触发同一授权检查：

```sh
worker=/opt/komari/patchkit-agent
"$worker" update
"$worker" upgrade
"$worker" update <已安装包名>
"$worker" status
```

**在页面确认或在终端执行升级命令后，包管理器不再提示确认**。维护失败时，先查看面板中的失败阶段和日志，再检查节点上的软件源、包管理器锁和磁盘空间。

**撤销维护授权。** 由节点管理员以 root 删除对应的 sudoers 文件和不需要的 hook：

```sh
rm -f /etc/sudoers.d/komari-patchkit-<账号>-apt /etc/sudoers.d/komari-patchkit-<账号>-dnf
```

需要时再删除 `/opt/komari/patchkit/apt-maintenance`、`dnf-maintenance` 和空的 `run/` 目录。不要删除仍在使用的其他账号规则或共用文件。

### 非 root Agent 的目录权限

非 root Agent 的 `/opt/komari/patchkit-agent` 应归该 Agent 账号所有；`/opt/komari/patchkit/` 由 root 执行 `deploy` 创建和维护（root 所有，`0755`）。如果 `/opt/komari/patchkit/` 已存在但属主不是 root，root 执行 `deploy` 会将其调整为 root 所有，以保证 sudo 可执行文件不被 Agent 修改。

## 5. 排障与错误码

部署失败时，点「查看结果」核对失败步骤、错误码和「部署日志」。`DOWNLOAD`/`CHECKSUM`/`VERSION`/`INSTALL` 对应采集器短下载命令和 C++ 维护 hook 部署。维护失败时，面板显示错误与阶段日志；`PERMISSION_REQUIRED` 会显示 root `deploy` 命令。

| 错误码 | 含义与处理 |
| --- | --- |
| `PERMISSION_REQUIRED` | 非 root Agent 缺少对应包管理器维护 hooks 或 sudo 规则。由节点管理员以 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 后重试；确认目标账号是 Agent 属主，或有多个账号时加 `--uid` |
| `SUDO_MISSING` | 节点没有 `/usr/bin/sudo`。先安装 sudo，再由 root 执行 `deploy` |
| `APT_MISSING` | 未找到可用的 `apt-get`、`dnf5` 或 `dnf`；只读盘点仍可通过 PackageKit 使用 |
| `APT_UNSUPPORTED` | 当前节点没有可用于主动维护的包管理器，或系统不在支持范围 |
| `APT_PERMISSION_DENIED` | 旧权限探针检测到规则被拒绝；按 `PERMISSION_REQUIRED` 执行 root `deploy` |
| `APT_HELPER_UNAVAILABLE` | 维护 helper 不可执行、sudo 授权失效或旧规则不匹配；重新执行 root `deploy`，并核对 `/opt/komari/patchkit/run/` |
| `APT_FAILED` | 包管理器返回失败；查看维护阶段日志，检查软件源、依赖、网络和包管理器锁 |
| `APT_STATUS_CHANGED` | 节点当前维护任务与跟踪目标不符；查询状态并核对维护任务 ID |
| `APT_REQUEST_EXPIRED` | 请求创建后超过 3 分钟未启动；核对节点时钟和连接后重试 |
| `DEPLOY_DOWNLOAD` | 下载采集器失败；核对确认页下载地址、`curl`、HTTPS 证书和节点网络 |
| `DEPLOY_CHECKSUM` | 下载的采集器 SHA-256 与插件内嵌值不一致；核对下载源与构建版本 |
| `DEPLOY_PERMISSION` | 无法在 Agent 目录创建临时文件或替换二进制；确认 Agent 账号对 `/opt/komari` 有写权限 |
| `DEPLOY_FAILED` | 采集器下载后版本不符、磁盘空间不足或替换失败；查看部署日志 |
| `WORKER_UNKNOWN` / `WORKER_CHANGED` | 无法确认或检测到采集器版本变化；重新检测版本后再操作 |
| `WORKER_CURRENT` / `WORKER_NEWER` | 已匹配或高于目标版本；跳过升级 |
| `REMOTE_DISABLED` | Agent 明确禁用远程执行；保留已有安全策略，恢复后可重新检测/部署 |
| `BUS_UNAVAILABLE` | 无法连接系统 D-Bus；检查系统总线服务和 Agent 权限 |
| `SERVICE_UNAVAILABLE` | 无法读取 PackageKit 服务状态；确认 PackageKit 已安装且 D-Bus 可激活 |
| `NOT_AUTHORIZED` / `TRANSACTION_FAILED` | PackageKit 拒绝请求或事务失败；检查 Polkit、后端状态与节点日志 |
| `OUTPUT_TOO_LARGE` | 回包超过任务上限；检查 Agent 合并输出和插件「单节点回包上限」 |

## 6. 存储与卸载

插件设置、任务历史、操作审计和最后的成功快照保存在 Komari 插件数据中，按默认 30/90 天清理。采集器版本状态和上次检测时间也保存在插件数据中。节点上的维护状态仅保留最近一次快照，位于 `/opt/komari/patchkit/run/status`（root 所有，`0644`），锁为 `run/lock`。

**卸载节点端。** 停用定时扫描，确认没有在途任务。若配置过软件包维护，先删除对应 `/etc/sudoers.d/komari-patchkit-<账号>-apt`、`-dnf` 文件，再删除 `/opt/komari/patchkit/` 下的 hooks、状态数据和空目录。删除 `/opt/komari/patchkit-agent`。保留 `/opt/komari/` 下 Komari Agent 自身的文件和服务。
