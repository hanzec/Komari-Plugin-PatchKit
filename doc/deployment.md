# 节点部署和运维

本版以单个 Komari Server 1.7.0 调度实例为基线。Agent 1.7.0 运行在目标 Linux 系统上。容器内 Agent 默认只能查看容器自身，不要为此自动挂载宿主机 D-Bus。

v0.1.8 由插件通过 Agent [自动下载、校验并部署采集器](#通过-komari-远程安装)。[Privilege Helper](#独立脚本和日志) 只检查环境和设置目录权限。[普通账号的 Agent](#普通账号的-agent) 使用独立目录，无需 root 或通用 sudo 权限。

v0.1.3 新增[执行权限检测](#执行权限检测)、[APT 维护命令](#apt-维护命令)和[授权界面](#配置和撤销-apt-授权)。只需盘点更新时，可跳过 APT 授权。安装采集器、自检和定时扫描都不会自动授予权限或升级系统软件包。

## 1. 确认依赖

采集器支持 Linux x86-64。先区分运行采集器所需的库和查询系统更新所需的服务。

| 版本 | 采集器自身的运行依赖 | 安装方式 |
| --- | --- | --- |
| [v0.1.8](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.8) | 全静态采集器。目录权限与 APT 授权分别管理 | 插件按 Agent UID 部署，保留真实失败原因和部署日志 |
| [v0.1.7](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.7) | 全静态采集器。目录权限与 APT 授权分别管理 | 插件按 Agent UID 部署，失败时展示具体部署日志 |
| [v0.1.6](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.6) | 全静态采集器。目录权限与 APT 授权分别管理 | 插件按 Agent UID 部署，普通账号缺少专用目录时由管理员授权 |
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

下载 v0.1.8 的 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/SHA256SUMS)。核对插件的 SHA-256 后，在 Komari 后台「插件管理」上传并启用 ZIP。首次部署建议选一台测试机[远程安装](#通过-komari-远程安装)。已有旧版采集器时请先更新插件，再按[升级与回滚](#升级与回滚)操作。

插件根据 Agent 的有效 UID 选择下载目录。表中的 `<UID>` 代表实际数字，例如 `15151`。采集器在目标目录中名为 `patchkit`，权限助手名为 `privilege-helper.sh`。

| Agent 身份 | 目标目录 | 属主与权限 |
| --- | --- | --- |
| 普通账号 | `/opt/komari/patchkit/agents/<UID>/` | 该 UID 及其主组，`0700` |
| root | `/opt/komari/patchkit/` | `root:root`，`0755` |

普通账号有专用采集器时优先使用专用版本。该文件不存在时可以继续使用旧版共享采集器。路径校验失败时停止执行，请先排查权限。root Agent 只使用共享路径，不执行普通账号目录中的程序。

### 独立脚本和日志

[本版 Release](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.8) 与完整插件 ZIP 的 `scripts/` 目录包含以下三个脚本。仓库中的 `.sh.in` 是构建模板，不能直接执行。

| 脚本 | 作用 | 执行身份 |
| --- | --- | --- |
| [privilege-helper.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/privilege-helper.sh) | 检查环境、准备和授权 Agent 专用目录 | 普通账号可检查，root 可授权 |
| [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-permissions.sh) | 核对 UID、sudo 策略与 APT 权限 | Agent 实际运行账号 |
| [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-apt-policy.sh) | 安装维护助手、授予或撤销 APT 权限 | 节点管理员 |

**先校验脚本。** 在只有管理员能写入的目录保存下载的脚本与同版 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/SHA256SUMS)。以下示例核对 Privilege Helper，校验其他脚本时替换文件名。请确认输出为 `OK` 再执行。不要以 root 身份直接运行普通账号可修改的文件。

```sh
file=privilege-helper.sh
awk -v name="$file" '$2 == name' SHA256SUMS | sha256sum -c -
```

**检查环境。** `check` 默认检查当前账号，可指定 Agent 的 UID。命令只读检查系统架构、工具、D-Bus 套接字、PackageKit 服务文件和目录权限。缺少查询服务会显示警告。该检查不发起实际查询，部署后还需运行「节点自检」。

```sh
sh ./privilege-helper.sh check
```

**设置目录权限。** 建议按[页面指引](#普通账号的-agent)复制包含实际 UID 的授权命令。也可由 root 在管理员专用目录使用已校验的脚本。以下 `15151` 必须换成 Agent 的实际 UID。

```sh
sh ./privilege-helper.sh grant 15151
```

`grant` 只准备目录并设置权限，不会联网、下载或启动采集器，也不会改写 sudoers。执行成功后请在插件中重试安装或升级。传入 `0` 只检查或准备 root 使用的共享目录。

**检查权限。** 在 Agent 实际运行账号的终端执行，避免用管理员身份代测。无需安装采集器。脚本只查询权限，不执行 APT 操作。

```sh
sh ./patchkit-permissions.sh
```

标准输出以 `PATCHKIT-PERMISSIONS/1` 开头。非 DNF 节点缺少 APT、普通账号缺少 sudo 或明确拒绝授权时，脚本报错并返回非零退出码。以 root 运行、权限无法确认或仅匹配原生 APT 规则时显示 `[WARN]`。DNF 节点的 APT 检测不适用。各字段见[执行权限检测](#执行权限检测)。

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

Privilege Helper 和权限检测脚本的诊断日志留在执行脚本的终端或指定文件中，不会自动上传到 Komari。远程安装或升级失败时，部署任务在首行结果帧后附带最多 12 行有界诊断，页面按失败步骤、错误码和可展开的部署日志展示下载错误、校验差异、版本探测或自检失败等具体原因；成功和目录待授权的回包保持单行。部署日志保存在批次条目中，随任务历史到期清理。通过页面查看 APT 维护任务的进度时，见[跟踪进度与查看日志](#跟踪进度与查看日志)。

### 配置下载镜像

默认使用 GitHub Releases。若节点无法访问 GitHub，可按以下步骤配置 HTTPS 镜像。

1. 将 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-linux-amd64) 和 [privilege-helper.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/privilege-helper.sh) 原样放到同一版本目录，例如 `https://mirror.example.com/patchkit/v0.1.8/`。两者缺一不可。若自行构建，请使用同一次[完整构建](../README.md#构建插件和采集器)的插件 ZIP、采集器和脚本。
2. 进入 **插件设置 → Komari PatchKit → 采集器安装与升级**，在 **Worker 二进制下载地址前缀** 中填入 `https://mirror.example.com/patchkit`，点「保存并重载」。

前缀留空恢复默认值 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。插件去掉末尾斜杠，自动追加 `/v{版本号}/` 和文件名。修改前缀只影响新建批次，已排队和执行中的任务仍使用提交时的地址。

前缀最多 2048 个字符，支持 HTTPS 主机、可选端口和目录。目录可用英文字母、数字及 `._~+:/-`，不能含独立的 `.` 或 `..` 路径段。请勿填写凭据、查询参数或片段，完整地址会进入 Komari 任务记录。节点必须信任镜像证书，重定向也必须使用 HTTPS。

### 通过 Komari 远程安装

节点须为 Linux x86-64，Agent 允许远程任务，系统有 `curl`、GNU `coreutils` 和 `flock`（util-linux），并能访问下载地址。升级原路径下的文件时，文件系统须支持硬链接。无法从节点下载时可[手动部署](#手动部署)。

1. 在「插件设置 → Komari PatchKit → 打开补丁管理」中勾选节点。点「安装采集器」并核对目标、版本和下载源。首次安装或同版重装选「确认安装」。已有旧版本时请改用[升级采集器](#升级与回滚)。
2. 插件通过 `admin:exec` 下发[固定部署任务](../scripts/deploy.sh.in)。Agent 核对路径并锁定目标目录。若出现「目录待授权」，请按[普通账号的授权步骤](#普通账号的-agent)操作。
3. Agent 自动下载权限助手和采集器，分别与插件内置的 SHA-256 比对。权限助手校验通过后写入目标目录，部署任务不会执行它。采集器还须通过 `--version` 检查，随后才会原子替换。
4. 在「查看结果」核对每台节点的结果。安装成功后点「节点自检」，通过后点「检查更新」。首次安装只验证文件与版本。安装不会修改系统软件包、PackageKit、Agent 或 sudo 策略。

仅 root Agent 在有 `/usr/bin/apt-get` 的节点部署时，另存归 root 所有的 `/opt/komari/patchkit/scripts/apt-policy-v0.1.8.sh`，权限为 `0644`。此脚本不自动执行。普通账号按需使用[独立 APT 授权脚本](#配置和撤销-apt-授权)。

### 普通账号的 Agent

普通账号只能部署到自己的 UID 目录。首次部署或切换账号时，若该目录缺失或权限不符，Agent 会在下载前停止，并在页面显示 **目录待授权**。请按以下步骤操作。

1. 点 **查看结果 → 复制授权命令**。也可在节点详情或任务历史点「查看命令」。核对机器和 [Agent 实际运行账号](#配置和撤销-apt-授权)，确保 UID 与页面一致。
2. 在该节点的 **root SSH 终端** 执行一行命令。默认用 `curl` 从本批次的 Release 或镜像获取 `privilege-helper.sh`。如已有脚本，勾选「使用当前目录中已下载的 privilege-helper.sh」并进入文件所在目录。两种命令都先生成临时副本，核对插件内置的 SHA-256，匹配后才运行 `grant UID`。
3. 确认终端显示 `[INFO][COMPLETE]` 和目标 UID，回到插件点 **重试安装** 或 **重试升级** 并确认。插件会新建任务，通过 Agent 下载和部署文件。SSH 结果不会自动更改原批次的状态。目录准备好后，后续升级一般无需再次授权。

Privilege Helper 会在必要时创建 `/opt/komari`，核对 `/opt/komari/patchkit` 及其 `agents` 子目录归 root 所有且权限为 `0755`，将对应 UID 的专用目录设为 `0700`。它不改变现有 `/opt`、`/opt/komari` 的权限，不递归修改已有文件。遇到符号链接、属主冲突或允许组及其他用户写入的上级目录时会拒绝操作。请核对原有用途后处理。

出现 `DEPLOY_PERMISSION` 时，可点「复制诊断命令」运行只读的 `check UID`，按终端的具体路径、属主、权限和错误码排查。目录授权与[APT 维护授权](#配置和撤销-apt-授权)独立。

### 升级与回滚

此处升级的是 PatchKit 采集器（Worker）。**目标版本由服务端插件构建决定**，不会跟踪 GitHub 最新版、升级 Komari Agent 或安装系统补丁。更换下载镜像不会改变目标版本或 SHA-256。

1. **检测版本。** 在补丁管理页勾选节点，点「检测版本」。Agent 只执行采集器的 `--version`，无需 PackageKit。列表展示上次确认的版本，成功扫描或自检也会更新它。首次读取旧插件数据时用最近一次成功扫描或自检的版本，若曾在节点手动替换文件，请重新检测。
2. **筛选并升级。** 点「待升级」，勾选旧版节点，点「升级采集器」。核对实际目标、版本变化、下载地址和安装路径后点「确认升级」。已匹配、高于目标或版本未知的节点不会升级。脚本在下载前和替换前都核对节点上的原版本，发生变化时停止。
3. **核对结果。** 若显示「目录待授权」，请按[普通账号的授权步骤](#普通账号的-agent)操作后回到插件重试。升级任务会执行真实的 `doctor` 查询，自检失败时尝试回滚。点「任务历史 → 只看采集器升级」查看原版本、目标版本和回滚结果。升级不会覆盖原有的自检和扫描快照。

**自动升级默认关闭。** 在「插件设置 → Komari PatchKit → 采集器安装与升级」开启「自动升级采集器」并保存重载，即授权所有启用定时扫描的节点自动升级。请先核对这些节点和下载源。只有开启后新建的定时扫描成功、节点仍在线且版本落后时，插件才会安排升级。手动检查更新、检测版本或自检均不触发。关闭开关或停用节点定时扫描会跳过尚未下发的自动升级，已下发的任务可能继续执行。

**超时与重试。** 服务端从下发开始等待升级结果，最长 230 秒。超时不代表节点已停止或已回滚。升级失败、超时或下发状态不明时，该节点暂停对同一目标版本的自动重试。先查 Komari 原生任务和节点上的实际文件，确认任务结束并排除故障，再检测版本。仍为旧版时可手动升级。安装或升级成功，或后续检测、扫描、自检确认版本已达到或超过目标时，插件会解除暂停。

**回滚与恢复。** 同一目录内升级时，任务为旧文件创建硬链接 `.patchkit.previous`，原子替换采集器，再运行新版自检。自检通过后移除备份，失败时尝试将旧文件移回原路径。

普通账号首次从 v0.1.5 等共享版本升级时，Agent 将新版写入自己的 UID 目录，原有共享文件保持不变。若自检失败，任务会尝试移除刚写入的新版，恢复使用原共享文件。若为 `UPGRADE_ROLLED_BACK`，已回到原版，请先排查 D-Bus、PackageKit 和查询权限。

若出现 `UPGRADE_ROLLBACK_FAILED` 或节点异常中断，请检查[对应 UID 的安装目录](#2-安装采集器)中的 `patchkit` 和 `.patchkit.previous`。只要备份文件仍在，脚本就会拒绝后续安装和升级。暂停该节点的定时扫描，确认没有在途任务后再处理。

- 先备份现有文件，检查所有者、权限、符号链接和 SHA-256。确认备份是可信的原版本且需要恢复时，在同一目录将备份原子重命名为 `patchkit`。若两个文件已指向同一 inode，核验后仅移走多余的备份链接。
- 无法确认来源时，另存现场文件，从可信产物[手动部署](#手动部署)。恢复后重新检测版本并运行「节点自检」。

### 手动部署

将以下任一组文件复制到 Linux x86-64 节点。请勿混用不同版本的采集器和校验清单。

- v0.1.7 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/SHA256SUMS)。
- v0.1.8 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/SHA256SUMS)。
- v0.1.6 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.6/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.6/SHA256SUMS)。
- v0.1.5 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/SHA256SUMS)。
- v0.1.4 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/SHA256SUMS)。
- v0.1.3 使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/SHA256SUMS)。
- v0.1.2 正式版使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/SHA256SUMS)。
- v0.1.1 正式版使用 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/patchkit-linux-amd64) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/SHA256SUMS)。

在文件所在目录执行校验。

```sh
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
```

校验通过后，按 [Agent 的 UID](#2-安装采集器) 确认目标目录和文件属主。建议使用已校验的 [Privilege Helper](#独立脚本和日志) 检查路径并按需授权。使用普通账号时，以该 Agent 账号运行下面的命令。仅部署共享版本时才使用 root，文件来源和工作目录均须受管理员控制。请先备份旧版，手工替换不含插件的自检和回滚步骤。

```sh
(
    set -e
    dir=/opt/komari/patchkit
    uid=$(id -u)
    if [ "$uid" != 0 ]; then dir="$dir/agents/$uid"; fi
    tmp=$(mktemp "$dir/.patchkit.XXXXXXXX")
    trap 'rm -f "$tmp"' EXIT
    install -m 0755 patchkit-linux-amd64 "$tmp"
    mv -Tf "$tmp" "$dir/patchkit"
)
```

### 在节点上自检

切换为实际 Agent 用户，按已安装的路径设置 `worker`。普通账号尚未从旧版共享路径迁移时，请将 `worker` 设为 `/opt/komari/patchkit/patchkit`。

```sh
worker=/opt/komari/patchkit/patchkit
uid=$(id -u)
if [ "$uid" != 0 ]; then worker="/opt/komari/patchkit/agents/$uid/patchkit"; fi
"$worker" --version
"$worker" doctor
"$worker" scan
```

`--version` 应显示实际安装的版本号。从 v0.1.2 起， `doctor` 和 `scan` 各返回一行 `PATCHKIT/2` 加 JSON，成功退出码为 0。新版插件也支持旧采集器的 `PATCHKIT/1`。自检会发起真实 `GetUpdates` 查询。扫描结果中没有可信刷新时间时 `metadata_refreshed_at` 为 null。可选详情查询有独立的 8 秒预算，超时可能缺少重启提示。

在 **插件设置 → Komari PatchKit → 单节点回包上限（KiB）** 中填入 64–8192 的整数，保存并重载后，新任务采用该值。默认 4096 KiB，按压缩前的 UTF-8 字节计算。插件通过环境变量 `PATCHKIT_MAX_OUTPUT_KIB` 下发上限。本地可用 `"$worker" scan --max-output-kib 1024` 复现 1 MiB 的上限。命令行参数优先于环境变量，采集器遇到无效值时返回 `INVALID_ACTION`。

节点有仓库源码时，还可从仓库根目录执行 `sh scripts/check.sh`。[检查脚本](../scripts/check.sh)验证常规 Unix 所有者、模式位、符号链接和文件读、执行权限，再运行 `doctor`。额外的 ACL、SELinux 或服务沙箱限制需在实际服务中核验。

本地排障时可运行 `"$worker" doctor --verbose`。日志只写入标准错误，标准输出仍为协议行。Agent 会合并输出流，插件下发的固定命令不附加 `--verbose`。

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
| 黄色 · root 权限过高 | 远程命令的有效 UID 为 0。警告不阻止操作。普通账号可在[管理员设置目录权限](#普通账号的-agent)后通过插件部署 |
| 助手已授权 | sudo 策略允许调用对应的 `apt-maintenance` 操作。升级项要求全量和单包两条规则都匹配 |
| 原生 apt 已授权 | 只确认了对应的 `/usr/bin/apt` 命令，不能据此使用维护助手。两项授权来源不同时请查看节点详情 |
| 红色 · APT 权限不足 | 至少一项命令被 sudo 策略明确拒绝。点开查看具体命令。只读盘点通过 PackageKit 查询，仍可单独验证 |
| 红色 · 缺少 sudo 或 apt | 普通用户缺少可执行的 sudo，或节点没有可执行的 apt 且未检测到 DNF |
| 黄色 · APT 权限未知 | sudo 要求密码、策略查询超时或无法识别返回值。请按节点现有策略核实 |
| APT 不适用 | 未找到 apt，检测到了 dnf 或 dnf5。该结果不代表已验证 DNF 写入权限 |

Komari 1.7.0 的节点列表不提供远程执行开关。打开或刷新页面不会下发命令，首次检测前显示「权限未检测」。离线和超时均不会被推断为远程禁用。筛选可单独查看权限错误、权限警告、远程执行已禁用或权限未检测的节点。

非 root 用户通过 [sudo 的列表模式](https://manpages.debian.org/bookworm/sudo/sudo.8.en.html#l) `sudo -n -k -l` 查询策略。助手可执行时优先检查助手。每项未确认的授权再分别检查 `/usr/bin/apt update` 或 `/usr/bin/apt upgrade`。检测期间只列出策略，不执行助手或 APT，不提交密码，不调整 sudo 或 Polkit 配置。**策略允许不保证可以免密执行**，也不能保证仓库、锁和服务可用。

### APT 维护命令

从 v0.1.3 起，Debian / Ubuntu 节点支持以下命令。管理员先[配置所需授权](#配置和撤销-apt-授权)。表中 `patchkit` 指[Agent 对应目录](#2-安装采集器)中的可执行文件。可由管理员在补丁管理页明确确认，或由获授权的账号在节点终端执行。插件不会通过扫描、定时任务或「升级采集器」调用这些命令。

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
- **从 SSH 发起**时，可在另一个终端按[自检步骤](#在节点上自检)确认路径并运行 `"$worker" status`，或在节点详情点「查询状态」。首次查询读到运行中的任务时，服务端会持续跟踪该任务。只读查询无需 sudo。没有发起过查询的 SSH 任务不会自动出现在服务器历史中。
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

核对 `EUID` 与页面「检测权限」显示的 UID，填写对应的 `EUSER`。请勿直接填入 SSH 登录账号或 Komari 管理员名。若没有主进程、主进程是启动脚本或 UID 不符，先确认实际运行的 Agent。对于非 root Agent，可先由管理员[设置专用目录权限](#普通账号的-agent)，再通过插件部署采集器。

**2. 生成命令。** 通过 Agent 安装或升级采集器成功后，点击 **查看结果 → APT 授权命令**。手动部署后，先点 **检测版本**，确认版本匹配，再点节点行展开 **APT 授权命令**。已识别为 DNF 或缺少 APT 的节点不显示此入口。填写实际的非 root Agent 账号，选择「授权」，勾选 `update` 或 `upgrade`，也可同时勾选，点击 **生成授权命令**。`upgrade` 同时包含全量和单包升级，单独勾选它不会获得刷新索引权限。

**3. 由节点管理员执行。** 页面仅在浏览器生成命令，不向服务器提交账号或下发授权。管理员逐台核对账号、动作、脚本内容和文件所有者，再点 **复制命令**，粘贴到该节点的管理员 SSH 终端执行。脚本通过 `sudo` 以 root 身份运行，需要 `visudo`、`flock`、`setsid`、`apt-get` 和 `dpkg` 等工具，且系统须启用 `/etc/sudoers.d`。授权过程不执行 APT 更新或升级。

**普通账号使用「独立脚本」。** 将同版 [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-apt-policy.sh) 放在节点上仅管理员可写的目录，进入该目录执行页面生成的一行命令。命令会复制脚本、校验 SHA-256，然后运行已验证的副本。也可[先手动校验](#独立脚本和日志)，再按以下示例同时授予两项权限。请把 `komari-agent` 换成实际账号，如只需一项，仅保留对应的 `update` 或 `upgrade`。

```sh
/usr/bin/sudo /bin/sh ./patchkit-apt-policy.sh komari-agent grant update upgrade
```

**只有 root Agent 远程部署过本版 APT 脚本时可用「节点脚本」。** 若 Agent 本身以 root 运行，可选「仅安装助手 → 生成安装命令」，无需填写账号或勾选权限。以下命令只安装助手，不添加或撤销 sudoers 规则。

```sh
/usr/bin/sudo /bin/sh /opt/komari/patchkit/scripts/apt-policy-v0.1.8.sh install-helper
```

也可在页面改选 **完整脚本**。复制多行命令的全部内容，保留末行 `PATCHKIT_POLICY` 并按回车。多行命令内含同一份脚本，可直接完成本次授权、撤销或安装助手。

首次授权时，[管理脚本](../scripts/apt-policy.sh.in)安装归 root 所有的[维护助手](../scripts/apt-maintenance.sh) `/opt/komari/patchkit/apt-maintenance`，按账号和操作写入 `/etc/sudoers.d/komari-patchkit-<账号>-update` 或 `…-upgrade`。规则只允许免密执行助手的指定动作，无需把 `patchkit`、`apt`、`apt-get` 或通用 shell 加入 sudoers。执行成功后，回到页面重新 **检测权限**，普通账号查看对应项是否显示「助手已授权」。root 仍显示高权限警告。

**4. 调整或撤销。** 同一规则可重复授权。重新授权时，未勾选的已有权限保持原样。要收回权限，请在同一界面填写原账号，改选「撤销」，勾选需撤销的动作，点击 **生成撤销命令**，再由管理员审核并在节点执行。命令会将 `grant` 换为 `revoke`。例如要保留索引刷新权，仅撤销全量和单包升级权，可在已校验的独立脚本所在目录执行以下命令。

```sh
/usr/bin/sudo /bin/sh ./patchkit-apt-policy.sh komari-agent revoke upgrade
```

可重复撤销，未选中的规则和其他账号的授权仍保留。已有助手或规则内容冲突时，请管理员核对，脚本不会覆盖自定义内容。

撤销只清理相应的 PatchKit 规则，保留助手及节点上其他 sudo 策略。账号或所属组原有的更广泛权限仍可能生效。变更后请重新检测，必要时由节点管理员核查生效的策略。切换 Agent 账号或停用插件不会自动撤销原账号的授权。

### 常见问题

**只在 Komari 服务器上传插件，节点工具会自动安装吗？**

上传插件不会对所有节点发起安装。管理员在补丁管理页勾选节点，点击「安装采集器」并确认，插件才会通过 Agent 自动下载并部署。若出现「目录待授权」，请先[设置目录权限并重试](#普通账号的-agent)。节点无法访问 GitHub Releases 时，可[配置下载镜像](#配置下载镜像)，也可手动部署到节点后执行「节点自检」。

**为什么安装成功后仍提示 `SERVICE_UNAVAILABLE`？**

安装脚本只验证下载内容、版本和文件写入。采集器启动成功后，`doctor` 才通过系统总线查询 PackageKit。节点没有安装 PackageKit、D-Bus 无法激活该服务或服务属性读取失败，都可能返回此错误。请在节点上确认对应软件包和后端已安装，并查看服务日志。仅凭此错误无法断定软件包缺失。

**如何区分总线问题、服务问题和采集器启动失败？**

先用 Agent 的身份执行 `--version`，失败时检查架构、文件路径和执行权限。若版本正确，再运行 `doctor`。`BUS_UNAVAILABLE` 表示连接系统总线失败，`SERVICE_UNAVAILABLE` 表示无法读取 PackageKit 服务状态。若 Agent 在容器中，应检查该容器内的服务和权限。

**用了全静态版，为何仍提示缺少共享库？**

核对文件来源和 `SHA256SUMS`。v0.1.1 正式版和从 v0.1.2 起的开发构建 `build/dev/patchkit` 都会动态链接系统库。全静态版应使用 Alpine 完整构建生成的 `dist/patchkit-linux-amd64`，配套的 `release.json` 中 `collector.linkage` 为 `static`。若报错来自 PackageKit 服务或发行版后端，请检查相应组件的依赖。

### 错误码

部署失败时，点「查看结果」核对失败步骤、错误码和「部署日志」。`HELPER_DOWNLOAD` 和 `HELPER_CHECKSUM` 对应 `privilege-helper.sh`，`DOWNLOAD` 和 `CHECKSUM` 对应 `patchkit-linux-amd64`。`DOCTOR` 表示升级后自检。目录权限命令的详细日志在节点 SSH 终端查看。

| 现象 | 建议核对 |
| --- | --- |
| 插件设置找不到 PatchKit | 检查插件管理的安装版本、清单和日志，刷新后台后访问 `/admin/plugins/config?short=patchkit` |
| CSRF | 插件重载后刷新列表。确认管理后台来源与地址栏协议、域名和非默认端口一致，代理未改写请求头 |
| OFFLINE / REMOTE_DISABLED | 前者表示节点离线，后者表示 Agent 明确禁用远程执行。查看[执行权限检测](#执行权限检测) |
| APT_PERMISSION_DENIED / SUDO_MISSING / APT_MISSING | 查看节点详情中的有效 UID 及两项命令授权，核对工具和既有 sudo 策略 |
| ADMIN_REQUIRED / INVALID_UID / INVALID_ACCOUNT / ACCOUNT_UNKNOWN | 目录授权用 root 运行，参数为 Agent 的十进制 UID。APT 授权填写实际非 root 账号。请用服务主进程的 UID 核对用户名 |
| PATH_SYMLINK / PATH_OWNER / PATH_WRITABLE | 检查日志标明的路径、属主和写权限，拒绝符号链接。不要递归修改整个 Agent 目录 |
| PATH_ACCESS / PATH_MISSING / PATH_MODE | 确认上级目录可访问并检查目标目录权限，必要时按[目录授权步骤](#普通账号的-agent)修复 |
| WORKER_MISSING | 检查对应 UID 的采集器位置和执行权限，必要时在插件中发起安装或升级 |
| SUDOERS_INVALID / RULE_INACTIVE | 由管理员运行 `visudo -c` 检查 sudo 配置，并核对是否启用 `/etc/sudoers.d` |
| HELPER_CONFLICT / RULE_CONFLICT | 现有维护助手或 sudo 规则与脚本预期不一致。核对文件来源和内容后再操作 |
| ROLLBACK_FAILED / CLEANUP_FAILED | 查看终端日志标出的文件、目录和备份。先确认实际权限和规则，再决定是否重新执行 |
| PERMISSION_CHECK_FAILED | 未获得有效的权限回包。核对 Linux 节点上的 shell、`id` 命令和 Agent 运行环境后重新检测 |
| DEPLOY_UNAVAILABLE | 单独编译的插件及动态开发构建没有校验值。请手动部署或使用完整发布的插件 ZIP。若任务期间切换了插件版本，核对目标后重新提交 |
| DEPLOY_UNSUPPORTED | 确认节点是 Linux x86-64 |
| DEPLOY_PERMISSION | 运行「复制诊断命令」提供的只读检查。核对目标 [UID 与路径](#2-安装采集器)、文件属主、符号链接、写权限和只读挂载。普通账号无需升级为 root |
| WORKER_SETUP_EXPIRED | 旧批次缺少 UID 或插件已变化，请重新检测版本并发起安装或升级，使用新批次的权限命令 |
| DEPLOY_INVALID_PREFIX | 按[镜像配置说明](#配置下载镜像)修正 HTTPS 目录，或清空前缀恢复默认值，保存并重载。此错误不影响扫描和自检 |
| DEPLOY_DOWNLOAD | 核对确认页的完整地址、版本目录、文件名、节点的 `curl`、`coreutils`、HTTPS 证书及下载连通性 |
| DEPLOY_CHECKSUM | 按失败步骤核对插件、权限助手、采集器和 APT 授权管理脚本是否来自同一次完整构建，检查镜像是否修改文件 |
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

**升级到 v0.1.6 时，先更新插件，再升级采集器。** 新插件支持旧版查询回包和快照，v0.1.5 插件无法解析 v0.1.6 的新版本号。页面 APT 维护要求采集器与插件版本一致。旧批次提示 `WORKER_SETUP_EXPIRED` 时请重新提交操作。普通账号从共享版本升级时请按[授权与重试步骤](#普通账号的-agent)设置专用目录。旧版共享文件、维护助手和已有 sudoers 规则保留。

- v0.1.5 将 APT 授权脚本移到 `/opt/komari/patchkit/scripts/`。v0.1.6 仅由 root Agent 额外放置 `apt-policy-v0.1.6.sh`，维护助手仍位于 `/opt/komari/patchkit/apt-maintenance`。
- v0.1.4 开始支持管理员为普通账号部署。升级到 v0.1.6 后由插件负责部署，请勿继续使用旧版配置命令。
- 从 v0.1.3 至 v0.1.6 任一版本退回 v0.1.2 前，先[撤销不再需要的 APT 授权](#配置和撤销-apt-授权)，等待在途任务结束并恢复升级前备份。旧版会把新增的 APT 维护、权限检测批次和带有新命令摘要的自检批次判为无效并隔离。
- 从 v0.1.2 或 v0.1.3 升级时，同样先更新服务端插件。旧版插件不识别新版采集器的版本号，兼容范围见[采集器协议](protocol.md#采集器协议)。
- **从 v0.1.1 迁移**时，先检测版本，按[升级与回滚](#升级与回滚)更新旧采集器。
- **从 v0.1.0 迁移**时，若仅有 `/opt/komari-patchkit/patchkit` 或 `patchkit.pyz`，请点「安装采集器」部署到[新的安装目录](#2-安装采集器)。插件不改动旧目录，也不回退到 Python 文件。

核对远程自检和扫描结果后，再恢复定时任务。

**卸载节点端。** 停用定时扫描，确认没有在途任务。若配置过 APT 授权，先逐账号撤销，确认无其他规则或进程使用助手，再由管理员移除 `/opt/komari/patchkit/` 下的 `apt-maintenance`、各版本授权脚本和空的 `scripts` 目录。核对 `agents/<UID>/` 中的文件，由各自账号清理已停用的 `patchkit` 和 `privilege-helper.sh`，由管理员移除对应的空目录。保留仍在使用的共享版和其他账号目录。确认全部停用后再清理共享目录中的这两个文件与空目录。保留 `/opt/komari/` 下其他文件和应用共用的服务。
