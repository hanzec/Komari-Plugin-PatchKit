# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

v0.1.5 提供[权限检测、采集器配置和 APT 授权三个独立脚本](#独立脚本和日志)。在节点终端执行时，可以根据每步日志和错误码定位问题。

v0.1.4 支持[以普通账号运行的 Agent](#普通账号的-agent)。安装或升级时，管理员可从插件页面复制 SSH 配置命令。Agent 无需获得 root 权限或采集器目录的写入权限。

v0.1.3 新增[执行权限检测](#执行权限检测)、[APT 维护命令](#apt-维护命令)和[授权界面](#配置和撤销-apt-授权)。只需盘点更新时，可跳过 APT 授权。安装采集器、自检和定时扫描都不会自动授予权限或升级系统软件包。

## 1. 确认依赖

采集器支持 Linux x86-64。先区分运行采集器所需的库和查询系统更新所需的服务。

| 版本 | 采集器自身的运行依赖 | 安装方式 |
| --- | --- | --- |
| [v0.1.5](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.5) | 全静态采集器。只读权限检测可在安装前运行 | 支持独立脚本、插件远程部署和手动安装 |
| [v0.1.4](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.4) | 全静态采集器。可选的 APT 维护需要 sudo、维护助手和 APT 工具 | root Agent 可直接部署，普通账号由节点管理员执行配置命令 |
| [v0.1.3](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.3) | 采集器保持全静态链接。可选的 APT 维护命令还需要节点上的 sudo、维护助手和 APT 工具 | root Agent 可直接部署，普通账号需手动部署 |
| [v0.1.2 正式版](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.2) | musl 全静态构建，无需动态加载器或节点上的 GLib、GObject、GIO 共享库 | 通过 GitHub Releases 或 HTTPS 镜像远程安装、升级，也可手动部署 |
| [v0.1.1 正式版](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) | 以 Rocky Linux 9（glibc 2.34）为构建基线，需要节点提供 GLib、GObject、GIO 等共享库 | 用对应插件远程安装或手动部署 |

**所有版本的自检和扫描都需要节点提供系统 D-Bus、PackageKit 服务和发行版包管理后端。** 全静态采集器内置的是 PackageKit 1.2.8 客户端库。`doctor` 显示节点上的服务版本，可能与客户端版本不同。

采集器无需 Python、PyGObject 或 GI 类型库。发行版自身的包管理工具仍可能依赖这些组件，请保留其依赖。已有服务可用时无需安装，缺少时由管理员评估后按发行版补齐。插件和采集器均不会执行以下命令。

Debian 12 / Ubuntu 24.04 可通过 APT 安装。

```sh
apt-get install packagekit dbus
```

Rocky Linux 9 / AlmaLinux 9 / RHEL 9 需核对当前仓库提供的包名及策略。

```sh
dnf install PackageKit dbus
```

采集器识别 `apt`、`aptcc`、`dnf` 和 `dnf5`，要求后端支持 `GetUpdates`。即使 `yum` 和 `dnf` 同时存在，也只有一条节点记录。传统 YUM 3 后端不支持，DNF5 需单独验证。请勿为只读盘点给 Agent 添加免密 sudo、改写 Polkit 策略或关闭已有的远控限制。

## 2. 安装采集器

安装目标为 `/opt/komari/patchkit/patchkit`。首次部署建议先选一台测试机。已有旧版采集器时，请先更新服务端插件，再按[升级与回滚](#升级与回滚)操作。

下载 v0.1.5 的 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/SHA256SUMS)。核对 ZIP 的 SHA-256 后，在 Komari 后台「插件管理」上传并启用该 ZIP。节点能访问 GitHub Releases 时，直接[通过 Komari 远程安装](#通过-komari-远程安装)即可。

### 独立脚本和日志

从 [v0.1.5 Release](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.5) 下载所需脚本及同版 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/SHA256SUMS)。也可从已校验的完整插件 ZIP 的 `scripts/` 目录提取同名文件。仓库中的 `.sh.in` 是构建模板，部署时使用发布附件。

| 需要做的事 | 脚本 | 执行身份 |
| --- | --- | --- |
| 核对 UID、sudo 策略与 APT 权限 | [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-permissions.sh) | Agent 实际运行账号 |
| 安装、升级采集器或修复同版文件权限 | [patchkit-worker-setup.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-worker-setup.sh) | 节点管理员 |
| 安装助手、授予或撤销 APT 权限 | [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-apt-policy.sh) | 节点管理员 |

**校验下载。** 在脚本和 `SHA256SUMS` 所在目录执行。下面以采集器配置脚本为例，校验其他脚本时替换文件名。确认显示 `OK` 后才执行。校验失败时重新核对来源和版本。

```sh
file=patchkit-worker-setup.sh
awk -v name="$file" '$2 == name' SHA256SUMS | sha256sum -c -
```

**检查权限。** 在 Agent 实际运行账号的终端执行，避免用管理员身份代测。无需安装采集器。脚本只查询权限，不执行 APT 操作。

```sh
sh ./patchkit-permissions.sh
```

标准输出以 `PATCHKIT-PERMISSIONS/1` 开头。非 DNF 节点缺少 APT、普通账号缺少 sudo 或明确拒绝授权时，脚本报错并返回非零退出码。以 root 运行、权限无法确认或仅匹配原生 APT 规则时显示 `[WARN]`。DNF 节点的 APT 检测不适用。各字段见[执行权限检测](#执行权限检测)。

**安装或修复采集器。** 在 Linux x86-64 节点的管理员终端执行。登录 root 时可省略 `sudo`，其他账号直接运行配置脚本会尝试通过 sudo 获取管理员权限。脚本默认从本项目 GitHub Release 下载采集器并校验内置摘要。若节点已有摘要一致的文件，可离线修复执行权限。首次安装或重装同版时不传 `--from`。

```sh
sudo /bin/sh ./patchkit-worker-setup.sh
```

**升级已有采集器。** 先在页面检测版本。参数 `--from` 填写节点当前的版本号，省略开头的 `v`。例如从 v0.1.4 升级到本版，脚本会核对原版本并在升级后自检，失败时尝试回滚。

```sh
sudo /bin/sh ./patchkit-worker-setup.sh --from 0.1.4
```

**使用镜像。** 在上述任一命令末尾追加 `--prefix https://mirror.example.com/patchkit`，用实际的 [HTTPS 镜像目录](#配置下载镜像)替换示例。使用两个参数时先写 `--from`，再写 `--prefix`。脚本会自行追加版本目录和文件名。

成功后在页面点 **检测版本 → 节点自检**。只读查询无需继续授权。

**按需配置 APT。** 以下命令只授予索引刷新权限，执行前请将 `komari-agent` 换成[实际运行账号](#配置和撤销-apt-授权)。将 `grant` 改为 `revoke` 可单独撤销。

```sh
sudo /bin/sh ./patchkit-apt-policy.sh komari-agent grant update
```

**定位失败步骤。** 脚本将各步进度和诊断信息写入标准错误。查看 `[PatchKit][INFO][步骤]` 的执行顺序，再按第一条 `[PatchKit][ERROR][错误码]` 后的说明排查。若触发回滚，同时核对恢复结果。标准输出保留协议结果或完成摘要。要留存终端日志，可在执行时将标准错误重定向到当前账号可写的文件。

```sh
rc=0
sh ./patchkit-permissions.sh 2>patchkit-permissions.log || rc=$?
cat patchkit-permissions.log
printf 'exit=%s\n' "$rc"
```

出现 `[PatchKit][ERROR][RULE_CONFLICT]` 时，先核对提示中的现有规则。脚本会保留冲突文件，若前一步新增过其他规则，还需查看后续回滚结果。更多情况见[错误码](#错误码)。

这些日志留在执行脚本的终端或指定文件中，不会自动上传到 Komari。Agent 的远程检测和部署回包仍为单行。通过页面查看 APT 维护任务的进度时，见[跟踪进度与查看日志](#跟踪进度与查看日志)。

### 配置下载镜像

镜像为可选配置。v0.1.5 插件默认从 GitHub Releases 下载 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-linux-amd64)。若节点无法访问 GitHub，可按以下步骤改用 HTTPS 镜像。

1. 将采集器 `patchkit-linux-amd64` 和[配置脚本 `patchkit-worker-setup.sh`](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-worker-setup.sh) 原样放到同一版本目录，例如 `https://mirror.example.com/patchkit/v0.1.5/`。若自行构建，请使用同一次[完整构建](../README.md#构建插件和采集器)的插件 ZIP、采集器和脚本。
2. 进入 **插件设置 → Komari PatchKit → 采集器安装与升级**，在 **Worker 二进制下载地址前缀** 中填入 `https://mirror.example.com/patchkit`，点「保存并重载」。

前缀留空恢复默认值 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。插件去掉末尾斜杠，自动追加 `/v{版本号}/` 和文件名。修改前缀只影响新建批次，已排队和执行中的任务仍使用提交时的地址。

前缀最多 2048 个字符，支持 HTTPS 主机、可选端口和目录。目录可用英文字母、数字及 `._~+:/-`，不能含独立的 `.` 或 `..` 路径段。请勿填写凭据、查询参数或片段，完整地址会进入 Komari 任务记录。节点必须信任镜像证书，重定向也必须使用 HTTPS。

### 通过 Komari 远程安装

从 v0.1.1 起默认从本项目 GitHub Releases 下载对应版本的采集器。节点须为 Linux x86-64，Agent 允许远程任务，系统有 `curl`、`coreutils`，并能访问下载地址。若条件不满足，可直接[手动部署](#手动部署)，保留现有 Agent 权限和网络策略。

从 v0.1.2 起，远程安装和升级还使用 `flock`（util-linux）锁定目标目录，依赖 GNU `coreutils` 提供的 `timeout`、`sort -V` 等工具。升级时目标目录所在文件系统须支持硬链接。已有的采集器及其上级目录须归 root 所有，不能是符号链接，也不能允许组或其他用户写入。

1. 确认插件已经上传并启用，进入「插件设置 → Komari PatchKit → 打开补丁管理」。
2. 勾选目标节点，点「安装采集器」。核对节点和安装路径。自 v0.1.2 起仅允许首次安装或同版重装，确认下载地址指向对应版本的 GitHub 附件或镜像文件后点「确认安装」。
3. 插件通过 `admin:exec` 下发[固定安装脚本](../scripts/worker-setup.sh.in)。root Agent 直接部署，普通账号的 Agent 显示[待配置采集器](#普通账号的-agent)。节点比对 `patchkit-linux-amd64` 的 SHA-256 和插件内置摘要，再执行 `--version` 核对版本。两项检查通过后才在目标目录原子替换可执行文件。安装不会修改系统软件包、PackageKit、Agent 或 sudo 策略。
4. 在任务记录中逐台确认结果。勾选安装成功的节点，点「节点自检」，通过后点「检查更新」。安装任务本身不验证后端查询能力。

v0.1.5 在有 `/usr/bin/apt-get` 的节点上通过插件或配置脚本安装或升级采集器时，还会写入归 root 所有的 `/opt/komari/patchkit/scripts/apt-policy-v0.1.5.sh`。这个[授权管理脚本](#配置和撤销-apt-授权)的默认权限为 `0644`，不会自动运行。管理员在节点上执行授权命令时，脚本才会安装维护助手并写入所选规则。「仅安装助手」不会新增规则。

### 普通账号的 Agent

普通账号可以执行采集器，无需给 Agent 添加 sudo 规则。v0.1.3 插件在普通账号发起安装或升级时会返回 `DEPLOY_PERMISSION`。更新到 v0.1.5 后，请重新提交一次安装或升级，旧批次的记录保持不变。

1. 在批次的「查看结果」、节点详情或任务历史中找到蓝色 **待配置采集器**。此时 Agent 尚未下载或写入文件，也没有请求提权。
2. 点 **查看命令**，核对节点、版本和下载地址。点 **复制配置命令**，在对应节点的管理员 SSH 终端执行单行命令。命令用 `curl` 从该批次的 GitHub Release 或镜像下载 `patchkit-worker-setup.sh`，核对插件内置的脚本 SHA-256。下载或校验失败会停止执行。已下载脚本时，可在文件所在目录使用[本地命令](#独立脚本和日志)。离线修复同版采集器需提前保存脚本，且现有采集器与目标摘要一致。
3. 终端输出 `PATCHKIT-DEPLOY/1 OK` 或 `PATCHKIT-UPGRADE/1 OK` 和摘要后，回到页面勾选节点，点 **检测版本**，再点 **节点自检**。SSH 执行结果不会自动回传到原批次。待配置的升级暂停对同一目标的自动重试。

配置命令将专用目录 `/opt/komari/patchkit` 和采集器文件设为 `0755`，程序归 `root:root` 所有。普通用户可以读取和运行程序，不能替换它。命令不放宽现有 `/opt` 或 `/opt/komari` 的权限。若上级目录限制访问，需由管理员核对 Agent 账号对这些目录的穿越权限。后续更换版本仍由管理员确认和执行。[APT 维护授权](#配置和撤销-apt-授权)单独管理。

### 升级与回滚

此处升级的是 PatchKit 采集器（Worker）。**目标版本由服务端插件构建决定**，不会跟踪 GitHub 最新版、升级 Komari Agent 或安装系统补丁。更换下载镜像不会改变目标版本或 SHA-256。

1. **检测版本。** 在补丁管理页勾选节点，点「检测版本」。Agent 只执行采集器的 `--version`，无需 PackageKit。列表展示上次确认的版本，成功扫描或自检也会更新它。首次读取旧插件数据时用最近一次成功扫描或自检的版本，若曾在节点手动替换文件，请重新检测。
2. **筛选并升级。** 点「待升级」，勾选旧版节点，点「升级采集器」。核对实际目标、版本变化、下载地址和安装路径后点「确认升级」。已匹配、高于目标或版本未知的节点不会升级。脚本在下载前和替换前都核对节点上的原版本，发生变化时停止。
3. **核对结果。** 若显示「待配置采集器」，请按[普通账号的配置步骤](#普通账号的-agent)操作。升级脚本会执行真实的 `doctor` 查询，自检失败时尝试回滚。通过 root Agent 直接升级的节点可在「任务历史 → 只看采集器升级」查看原版本、目标版本和回滚结果。通过 SSH 执行时请核对终端输出，再回到页面检测版本。升级不会覆盖原有的自检和扫描快照。

**自动升级默认关闭。** 在「插件设置 → Komari PatchKit → 采集器安装与升级」开启「自动升级采集器」并保存重载，即授权所有启用定时扫描的节点自动升级。请先核对这些节点和下载源。只有开启后新建的定时扫描成功、节点仍在线且版本落后时，插件才会安排升级。手动检查更新、检测版本或自检均不触发。关闭开关或停用节点定时扫描会跳过尚未下发的自动升级，已下发的任务可能继续执行。

**超时与重试。** 服务端从下发开始等待升级结果，最长 210 秒。超时不代表节点已停止或已回滚。升级失败、超时或下发状态不明时，该节点暂停对同一目标版本的自动重试。先查 Komari 原生任务和节点上的实际文件，确认任务结束并排除故障，再检测版本。仍为旧版时可手动升级。安装或升级成功，或后续检测、扫描、自检确认版本已达到或超过目标时，插件会解除暂停。

**回滚与恢复。** 校验通过后，脚本在同一目录为旧文件创建硬链接 `.patchkit.previous`，原子替换采集器，再运行新版自检。自检通过后移除备份，失败时尝试将旧文件移回原路径。若为 `UPGRADE_ROLLED_BACK`，已恢复旧版，请先排查 D-Bus、PackageKit 和查询权限。

若出现 `UPGRADE_ROLLBACK_FAILED` 或节点异常中断，请检查 `/opt/komari/patchkit/.patchkit.previous`。只要该文件仍在，脚本就会拒绝后续安装和升级。暂停该节点的定时扫描，确认没有在途任务后再处理。

- 先备份现有文件，检查所有者、权限、符号链接和 SHA-256。确认备份是可信的原版本且需要恢复时，在同一目录将备份原子重命名为 `patchkit`。若两个文件已指向同一 inode，核验后仅移走多余的备份链接。
- 无法确认来源时，另存现场文件，从可信产物[手动部署](#手动部署)。恢复后重新检测版本并运行「节点自检」。

### 手动部署

将以下任一组文件复制到 Linux x86-64 节点。请勿混用不同版本的采集器和校验清单。

- v0.1.5 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/SHA256SUMS)。
- v0.1.4 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/SHA256SUMS)。
- v0.1.3 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/SHA256SUMS)。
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

`--version` 应显示实际安装的版本号。从 v0.1.2 起， `doctor` 和 `scan` 各返回一行 `PATCHKIT/2` 加 JSON，成功退出码为 0。新版插件也支持旧采集器的 `PATCHKIT/1`。自检会发起真实 `GetUpdates` 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。可选详情查询有独立的 8 秒预算，超时可能缺少重启提示。

在 **插件设置 → Komari PatchKit → 单节点回包上限（KiB）** 中填入 64–8192 的整数，保存并重载后，新任务采用该值。默认 4096 KiB，按压缩前的 UTF-8 字节计算。插件通过环境变量 `PATCHKIT_MAX_OUTPUT_KIB` 下发上限。本地可用 `/opt/komari/patchkit/patchkit scan --max-output-kib 1024` 复现 1 MiB 的上限。命令行参数优先于环境变量，采集器遇到无效值时返回 `INVALID_ACTION`。

节点有仓库源码时，还可从仓库根目录执行 `sh scripts/check.sh`。[检查脚本](../scripts/check.sh)验证常规 Unix 所有者、模式位、符号链接和文件读、执行权限，再运行 `doctor`。额外的 ACL、SELinux 或服务沙箱限制需在实际服务中核验。

本地排障时可运行 `/opt/komari/patchkit/patchkit doctor --verbose`。日志只写入标准错误，标准输出仍为协议行。Agent 会合并输出流，插件下发的固定命令不附加 `--verbose`。

## 3. 管理端权限与排障

只有管理员会话可用。插件使用系统 RPC 执行查询、安装和升级，启用前应审阅源码。下载前缀由插件设置管理，安装和升级请求不能指定下载地址、校验值、命令、路径或 RPC 方法。默认定时任务只扫描，管理员可另行授权[自动升级采集器](#升级与回滚)。

### 查看待重启服务

勾选节点，点击 **检查更新**。定时扫描也会刷新服务清单。节点列表可筛选 **有待重启服务**，点进节点查看具体服务名、检测来源、时间和结果。在任务历史里展开对应扫描可查看当时的清单。APT 维护完成后再运行一次检查更新，以确认当前结果。

- 系统安装了 [needrestart](https://manpages.debian.org/bookworm/needrestart/needrestart.1.en.html) 时，插件使用 `needrestart -b -r l -l` 只列出受影响的服务。
- 其他节点尝试用 [DNF 5](https://dnf5.readthedocs.io/en/latest/dnf5_plugins/needs_restarting.8.html) 或 [DNF 4](https://dnf-plugins-core.readthedocs.io/en/latest/needs_restarting.html) 的 `needs-restarting --services`，只使用本地缓存。检测失败时，请确认对应插件可用。
- 普通 Agent 可能无法读取其他账号的进程。页面会提示结果不完整，空列表也不能证明没有受影响的服务。工具缺失、访问受限或超时不会阻止软件包盘点。最多显示 64 个服务名，超限时有截断提示。

服务清单反映当前运行进程的检测结果，与整机重启标志和候选软件包的更新后重启建议分开显示。检测不会自动安装工具、获取 sudo 权限或重启任何服务。

### 执行权限检测

进入 **插件设置 → Komari PatchKit → 打开补丁管理**，勾选节点，点击 **检测权限**。检测使用 Komari 的远程命令通道，无需在插件里配置 SSH 密码或密钥，节点也无需安装采集器。点击节点查看检测时间、有效 UID、`apt update` 和 `apt upgrade` 的分项结果。**节点自检**也会检查权限，单独显示 PackageKit 查询结果。

| 列表显示 | 含义与处理 |
| --- | --- |
| 灰色 · 远程执行已禁用 | [Agent 明确拒绝了远程命令](https://github.com/komari-monitor/komari-agent/blob/1.7.0/server/task.go#L26-L40)，例如启用了 `--disable-web-ssh`。保留已有安全策略。策略变更后可重新检测 |
| 黄色 · root 权限过高 | 远程命令的有效 UID 为 0。警告不阻止操作。普通账号可以通过[管理员配置命令](#普通账号的-agent)完成采集器部署 |
| 助手已授权 | sudo 策略允许调用对应的 `apt-maintenance` 操作。升级项要求全量和单包两条规则都匹配 |
| 原生 apt 已授权 | 只确认了对应的 `/usr/bin/apt` 命令，不能据此使用维护助手。两项授权来源不同时请查看节点详情 |
| 红色 · APT 权限不足 | 至少一项命令被 sudo 策略明确拒绝。点开查看具体命令。只读盘点通过 PackageKit 查询，仍可单独验证 |
| 红色 · 缺少 sudo 或 apt | 普通用户缺少可执行的 sudo，或节点没有可执行的 apt 且未检测到 DNF |
| 黄色 · APT 权限未知 | sudo 要求密码、策略查询超时或无法识别返回值。请按节点现有策略核实 |
| APT 不适用 | 未找到 apt，检测到了 dnf 或 dnf5。该结果不代表已验证 DNF 写入权限 |

Komari 1.7.0 的节点列表不提供远程执行开关。打开或刷新页面不会下发命令，首次检测前显示「权限未检测」。离线和超时均不会被推断为远程禁用。筛选可单独查看权限错误、权限警告、远程执行已禁用或权限未检测的节点。

非 root 用户通过 [sudo 的列表模式](https://manpages.debian.org/bookworm/sudo/sudo.8.en.html#l) `sudo -n -k -l` 查询策略。助手可执行时优先检查助手。每项未确认的授权再分别检查 `/usr/bin/apt update` 或 `/usr/bin/apt upgrade`。检测期间只列出策略，不执行助手或 APT，不提交密码，不调整 sudo 或 Polkit 配置。**策略允许不保证可以免密执行**，也不能保证仓库、锁和服务可用。

### APT 维护命令

从 v0.1.3 起，Debian / Ubuntu 节点支持以下命令。管理员先[配置所需授权](#配置和撤销-apt-授权)。表中 `patchkit` 指节点上的 `/opt/komari/patchkit/patchkit`。可由管理员在补丁管理页明确确认，或由获授权的账号在节点终端执行。插件不会通过扫描、定时任务或「升级采集器」调用这些命令。

| 命令 | 所需授权 | 实际操作 |
| --- | --- | --- |
| `patchkit update` | `update` | 运行助手的 `update`，仅刷新 APT 软件包索引 |
| `patchkit upgrade` | `upgrade` | 运行助手的 `upgrade`，按当前索引升级符合条件的已安装包 |
| `patchkit update <包名>` | `upgrade` | 运行助手的 `upgrade-package`，升级指定的一个已安装包。用实际包名替换 `<包名>`，不要输入尖括号 |

**带包名的 `update` 会直接升级该包。** 两种升级均使用 [`apt-get -y`](https://manpages.debian.org/bookworm/apt/apt-get.8.en.html)，不会再等待确认，也不会先刷新索引。升级可能运行软件包维护脚本、影响正在运行的服务。请在维护窗口内操作，并事先核对待升级内容和恢复方案。采集器的文件回滚机制不能撤回系统软件包变更。

助手禁止降级、重装、新增或删除软件包。单包升级也禁止连带升级其他包。如果依赖无法满足这些条件，包可能被保留或操作被拒绝。请在节点上查看实际输出和退出码。写操作只接受上表三种形式，不接受额外选项、多个包名、版本号或架构后缀。

### 跟踪进度与查看日志

在 **节点详情 → APT 维护** 选择刷新索引、升级已安装包或升级单包，检查节点、操作和包名后确认。一次只处理一台在线且版本匹配的节点。请勿把「升级采集器」和「升级软件包」混用。

- **从页面发起**时，服务端通过原版 Agent 每隔约 3 秒请求一次状态。每次查询会生成一条 Komari 原生任务记录。页面显示阶段百分比，下载与安装可分别从 0 开始。APT 未报告进度时只显示阶段。实际延迟受 Agent 网络和页面刷新间隔影响。
- **从 SSH 发起**时，可在另一个终端运行 `/opt/komari/patchkit/patchkit status`，或在节点详情点「查询状态」。首次查询读到运行中的任务时，服务端会持续跟踪该任务。只读查询无需 sudo。没有发起过查询的 SSH 任务不会自动出现在服务器历史中。
- **查看记录**时，打开「任务历史」，筛选「APT 维护」，点击「查看日志」。服务端按任务保存阶段、时间、包名和进度，最多保留最近 1024 条结构化事件，随任务历史到期清理。日志不收集完整终端输出。Worker 只在 `/run/komari-patchkit/status` 暂存当前或最近一次任务及最后 32 条事件。若采样间隔内事件过多，服务端可能只收到部分记录。
- **连接中断时**，关闭浏览器不影响服务端跟踪。插件重载可恢复已获任务 ID 的批次。维护写请求超过 3 分钟未启动时拒绝执行，请保持节点和服务端时钟同步。服务端最多跟踪 1 小时。超时或下发状态未知时，先在节点检查 `patchkit status`，确认实际结果后再决定是否重试。跟踪结束不会中止节点上的软件包事务。

### 配置和撤销 APT 授权

**授权对象是节点上的 Linux 账号。** 同一账号下的其他进程、登录会话及可通过该 Agent 执行命令的人，都可能调用已授权的操作。建议使用独立的非 root 服务账号，只勾选确需的权限。只读盘点无需授权。root 也无需新增 sudoers 规则，执行刷新索引和升级命令时仍需要 `sudo` 和维护助手。

**1. 核对 Agent 的实际运行账号。** 管理员通过 SSH 登录目标节点。以 systemd 系统服务 `komari-agent.service` 为例，先查[服务主进程](https://manpages.debian.org/bookworm/systemd/systemctl.1.en.html)，再查[有效 UID 和用户名](https://manpages.debian.org/bookworm/procps/ps.1.en.html)。若自定义了服务名，请替换它。

```sh
if pid=$(systemctl show -p MainPID --value komari-agent.service) && [ "$pid" -gt 0 ]; then
    ps -p "$pid" -o pid,euid,euser:32,comm
fi
```

核对 `EUID` 与页面「检测权限」显示的 UID，填写对应的 `EUSER`。请勿直接填入 SSH 登录账号或 Komari 管理员名。若没有主进程、主进程是启动脚本或 UID 不符，先确认实际运行的 Agent。对于非 root Agent，可先由管理员[配置采集器](#普通账号的-agent)。

**2. 生成命令。** 通过 root Agent 安装或升级采集器成功后，点击 **查看结果 → APT 授权命令**。通过 SSH 执行配置命令或手动部署后，先点 **检测版本**，确认版本匹配，再点节点行展开 **APT 授权命令**。已识别为 DNF 或缺少 APT 的节点不显示此入口。填写实际的非 root Agent 账号，选择「授权」，勾选 `update` 或 `upgrade`，也可同时勾选，点击 **生成授权命令**。`upgrade` 同时包含全量和单包升级，单独勾选它不会获得刷新索引权限。

**3. 由节点管理员执行。** 页面仅在浏览器生成命令，不向服务器提交账号或下发授权。管理员逐台核对账号、动作、脚本内容和文件所有者，再点 **复制命令**，粘贴到该节点的管理员 SSH 终端执行。脚本通过 `sudo` 以 root 身份运行，需要 `visudo`、`flock`、`setsid`、`apt-get` 和 `dpkg` 等工具，且系统须启用 `/etc/sudoers.d`。授权过程不执行 APT 更新或升级。

默认选择 **单行命令**，调用远程部署时写入的管理脚本。以下示例同时授予两项权限。请把 `komari-agent` 换成上一步确认的实际账号，如只需一项，仅保留对应的 `update` 或 `upgrade`。

```sh
/usr/bin/sudo /bin/sh /opt/komari/patchkit/scripts/apt-policy-v0.1.5.sh komari-agent grant update upgrade
```

如果 Agent 本身以 root 运行，选择 **仅安装助手 → 生成安装命令**，无需填写账号或勾选权限。以下命令只安装助手，不添加或撤销 sudoers 规则。

```sh
/usr/bin/sudo /bin/sh /opt/komari/patchkit/scripts/apt-policy-v0.1.5.sh install-helper
```

若手动部署了采集器或节点缺少配套管理脚本，可以[下载独立授权脚本](#独立脚本和日志)，也可在页面改选 **完整脚本**。复制多行命令的全部内容，保留末行 `PATCHKIT_POLICY` 并按回车。多行命令内含同一份脚本，可直接完成本次授权、撤销或安装助手。

首次授权时，[管理脚本](../scripts/apt-policy.sh.in)安装归 root 所有的[维护助手](../scripts/apt-maintenance.sh) `/opt/komari/patchkit/apt-maintenance`，按账号和操作写入 `/etc/sudoers.d/komari-patchkit-<账号>-update` 或 `…-upgrade`。规则只允许免密执行助手的指定动作，无需把 `patchkit`、`apt`、`apt-get` 或通用 shell 加入 sudoers。执行成功后，回到页面重新 **检测权限**，普通账号查看对应项是否显示「助手已授权」。root 仍显示高权限警告。

**4. 调整或撤销。** 同一规则可重复授权。重新授权时，未勾选的已有权限保持原样。要收回权限，请在同一界面填写原账号，改选「撤销」，勾选需撤销的动作，点击 **生成撤销命令**，再由管理员审核并在节点执行。短命令会将 `grant` 换为 `revoke`。例如要保留索引刷新权，仅撤销全量和单包升级权，可执行以下命令。

```sh
/usr/bin/sudo /bin/sh /opt/komari/patchkit/scripts/apt-policy-v0.1.5.sh komari-agent revoke upgrade
```

可重复撤销，未选中的规则和其他账号的授权仍保留。已有助手或规则内容冲突时，请管理员核对，脚本不会覆盖自定义内容。

撤销只清理相应的 PatchKit 规则，保留助手及节点上其他 sudo 策略。账号或所属组原有的更广泛权限仍可能生效。变更后请重新检测，必要时由节点管理员核查生效的策略。切换 Agent 账号或停用插件不会自动撤销原账号的授权。

### 常见问题

**只在 Komari 服务器上传插件，节点工具会自动安装吗？**

不会。管理员要在补丁管理页勾选目标节点，点击「安装采集器」并确认。节点无法访问 GitHub Releases 时，可[配置下载镜像](#配置下载镜像)，也可手动部署到节点后执行「节点自检」。

**为什么安装成功后仍提示 `SERVICE_UNAVAILABLE`？**

安装脚本只验证下载内容、版本和文件写入。采集器启动成功后，`doctor` 才通过系统总线查询 PackageKit。节点没有安装 PackageKit、D-Bus 无法激活该服务或服务属性读取失败，都可能返回此错误。请在节点上确认对应软件包和后端已安装，并查看服务日志。仅凭此错误无法断定软件包缺失。

**如何区分总线问题、服务问题和采集器启动失败？**

先用 Agent 的身份执行 `--version`，失败时检查架构、文件路径和执行权限。若版本正确，再运行 `doctor`。`BUS_UNAVAILABLE` 表示连接系统总线失败，`SERVICE_UNAVAILABLE` 表示无法读取 PackageKit 服务状态。若 Agent 在容器中，应检查该容器内的服务和权限。

**用了全静态版，为何仍提示缺少共享库？**

核对文件来源和 `SHA256SUMS`。v0.1.1 正式版和从 v0.1.2 起的开发构建 `build/dev/patchkit` 都会动态链接系统库。全静态版应使用 Alpine 完整构建生成的 `dist/patchkit-linux-amd64`，配套的 `release.json` 中 `collector.linkage` 为 `static`。若报错来自 PackageKit 服务或发行版后端，请检查相应组件的依赖。

### 错误码

| 现象 | 建议核对 |
| --- | --- |
| 插件设置找不到 PatchKit | 检查插件管理的安装版本、清单和日志，刷新后台后访问 `/admin/plugins/config?short=patchkit` |
| CSRF | 插件重载后刷新列表。确认管理后台来源与地址栏协议、域名和非默认端口一致，代理未改写请求头 |
| OFFLINE / REMOTE_DISABLED | 前者表示节点离线，后者表示 Agent 明确禁用远程执行。查看[执行权限检测](#执行权限检测) |
| APT_PERMISSION_DENIED / SUDO_MISSING / APT_MISSING | 查看节点详情中的有效 UID 及两项命令授权，核对工具和既有 sudo 策略 |
| ADMIN_REQUIRED / INVALID_ACCOUNT / ACCOUNT_UNKNOWN | 授权脚本由管理员执行，参数填写 Agent 的非 root 账号。用服务主进程的 UID 核对用户名 |
| WORKER_MISSING | 核对采集器位置和执行权限，必要时先运行采集器配置脚本 |
| SUDOERS_INVALID / RULE_INACTIVE | 由管理员运行 `visudo -c` 检查 sudo 配置，并核对是否启用 `/etc/sudoers.d` |
| HELPER_CONFLICT / RULE_CONFLICT | 现有维护助手或 sudo 规则与脚本预期不一致。核对文件来源和内容后再操作 |
| ROLLBACK_FAILED / CLEANUP_FAILED | 查看终端日志标出的文件、目录和备份。先确认实际权限和规则，再决定是否重新执行 |
| PERMISSION_CHECK_FAILED | 未获得有效的权限回包。核对 Linux 节点上的 shell、`id` 命令和 Agent 运行环境后重新检测 |
| DEPLOY_UNAVAILABLE | 单独编译的插件及动态开发构建没有校验值。请手动部署或使用完整发布的插件 ZIP。若任务期间切换了插件版本，核对目标后重新提交 |
| DEPLOY_UNSUPPORTED | 确认节点是 Linux x86-64 |
| DEPLOY_PERMISSION | 核对安装路径和文件是否归 root 所有、是否有符号链接、是否允许组或其他用户写入，以及文件系统是否只读。若日志指出 UID 非零，请由节点管理员执行配置脚本 |
| WORKER_SETUP_EXPIRED | 插件构建已变化，请重新发起安装或升级，复制新批次的配置命令 |
| DEPLOY_INVALID_PREFIX | 按[镜像配置说明](#配置下载镜像)修正 HTTPS 目录，或清空前缀恢复默认值，保存并重载。此错误不影响扫描和自检 |
| DEPLOY_DOWNLOAD | 核对确认页的完整地址、版本目录、文件名、节点的 `curl`、`coreutils`、HTTPS 证书及下载连通性 |
| DEPLOY_CHECKSUM | 核对插件与采集器是否来自同一次完整构建。从 v0.1.3 起，在 APT 节点上还会校验同版本授权管理脚本。保留原文件，核验发布来源和文件内容后再试 |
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

**升级到 v0.1.5 时，先更新插件，再升级采集器。** v0.1.4 插件无法解析 v0.1.5 的回包。旧版采集器仍可在新版插件上检测版本、自检和扫描，页面 APT 维护要求采集器与插件版本一致。升级不会自动改写已有 sudoers 规则或删除旧版授权脚本。新命令调用 `scripts/apt-policy-v0.1.5.sh`，维护助手仍位于 `/opt/komari/patchkit/apt-maintenance`。待配置批次若显示 `WORKER_SETUP_EXPIRED`，请重新提交操作并复制新命令。

升级到 v0.1.4 时，先更新服务端插件，再升级采集器。新版插件兼容旧版快照与回包，v0.1.3 插件无法识别 `collector_version` 为 `0.1.4` 的 JSON。更新插件后，旧版采集器仍可检测版本、运行自检和只读扫描。通过插件执行 APT 维护时，采集器须与插件版本一致。旧批次曾因普通账号报 `DEPLOY_PERMISSION` 时，更新插件后重新提交安装或升级即可取得配置命令。

从 v0.1.3 至 v0.1.5 任一版本退回 v0.1.2 前，先[撤销不再需要的 APT 授权](#配置和撤销-apt-授权)，等待在途任务结束并恢复升级前备份。旧版会把新增的 APT 维护、权限检测批次和带有新命令摘要的自检批次判为无效并隔离。

升级到 v0.1.3 时先更新服务端插件，再更新采集器。v0.1.3 插件能读取 v0.1.2 的旧快照和回包。v0.1.2 插件无法识别 `collector_version` 为 `0.1.3` 的 JSON，具体组合见[采集器协议](protocol.md#采集器协议)。

升级到 v0.1.2 时，先更新插件，再处理节点。v0.1.2 插件接受 v0.1.0、v0.1.1 和 v0.1.2 的查询回包。v0.1.1 插件无法解析 v0.1.2 的新版本号。

- **从 v0.1.1 迁移**时，安装路径相同。检测版本，按[升级与回滚](#升级与回滚)更新旧采集器。
- **从 v0.1.0 迁移**时，若仅有 `/opt/komari-patchkit/patchkit` 或 `patchkit.pyz`，先点「检测版本」。该操作只检查新路径 `/opt/komari/patchkit/patchkit`。即使历史快照显示旧版，新路径缺少文件也会提示启动失败。确认后点「安装采集器」首次部署到新路径。插件不会改动旧目录或回退到 Python 文件。

核对远程自检和扫描结果后，再恢复定时任务。

卸载节点端时先停用该节点的定时扫描，确认没有运行中的安装、升级或查询。若配置过 APT 授权，先逐账号撤销，确认无其他规则或进程使用助手，再由管理员移除 `/opt/komari/patchkit/` 下的 `apt-maintenance` 和各版本的授权脚本（如 `scripts/apt-policy-v0.1.5.sh`、`apt-policy-v0.1.4.sh`、`apt-policy-v0.1.3.sh`）。最后移除空的 `scripts` 子目录、`patchkit` 可执行文件和空的 `patchkit` 子目录。保留 `/opt/komari/` 下的其他文件。旧版文件可在确认无需回退后另行清理。无需移除其他应用可能共用的 PackageKit 或 D-Bus 服务。
