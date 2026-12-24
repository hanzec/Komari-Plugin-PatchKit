# PatchKit v1 内部接口

本文描述 v0.1.8。此版本由插件通过 Agent 下载并部署文件，Privilege Helper 独立检查环境和设置专用目录权限，沿用 v0.1.3 的 HTTP 前缀、采集器查询格式和 APT 维护命令，支持的版本号见[采集器协议](#采集器协议)。部署失败时回包附带的有界日志保存为条目 `deployment_log`。

同源前缀为 `/api/patchkit/v1`。所有请求都要求 Komari 用户会话、admin 角色、用户 UUID 和实时节点范围。1.7.0 用户管理员拥有全局节点权限。访客返回 401，非管理员、Agent、API Key 或越界访问返回 403。服务端仅从当前清单投影 UUID、名称、分组及在线状态，已被移除的节点不会出现在接口中。

请求和响应的 TypeScript 定义见 [contracts.d.ts](../src/plugin/lib/contracts.d.ts)，Komari 宿主接口见 [host.d.ts](../src/plugin/lib/host.d.ts)，路由实现见 [api.ts](../src/plugin/lib/api.ts)。

| 方法 | 路径 | 请求和响应 |
| --- | --- | --- |
| GET | `/nodes` | 可选 `group`、`status`。返回 `nodes`、`csrf`、`policy`、`workerDownloadUrl`、`workerTargetVersion` 和 `workerUpgradeAvailable`。每行含 `worker`、`permissions`、`latest`、`doctor`、`last`、`stale`、`scheduled` 和 `next_at` |
| GET | `/nodes/:uuid/packages` | 可选 `snapshot_id`、`classification=security` 或 `unknown`、`page`（从 1 起）、`limit`（默认 25，上限 100）。返回 `snapshot`、筛选后可见数 `total` 及 `packages` |
| GET | `/nodes/:uuid/history` | `entries` 按服务端批次顺序倒序，成功扫描记录可用 `snapshot_id` 打开历史包清单 |
| POST | `/scans` | `{"nodes":["<uuid>"],"action":"scan"}`，动作也可为 `doctor`、`version` 或 `permissions`。HTTP 202 返回 `run_id` |
| POST | `/deployments` | 只接受 `{"nodes":["<uuid>"],"confirmed":true}`，HTTP 202 返回 `{"run_id":"<id>"}`，任务动作是 `deploy` |
| POST | `/upgrades` | 同样只接受节点和确认标志，HTTP 202 返回 `run_id`，任务动作是 `upgrade`。逐个节点判定是否符合升级条件 |
| GET | `/runs/:id` | 返回 `run_id`、范围内的 `entries`，含动作、来源、任务 ID、时间、状态、错误码及失败部署的 `deployment_log` |
| POST | `/maintenance` | 单节点操作，见[APT 任务进度查询](#apt-任务进度查询)。HTTP 202 返回 `run_id` |
| GET | `/nodes/:uuid/logs` | 必填 `run_id`，返回 `{run_id,events,truncated}`，仅支持该节点的维护批次 |
| GET | `/nodes/:uuid/worker-setup` | 必填 `run_id`，返回 `{run_id,agent_uid,command,local_command}`，仅支持该节点目录待授权或出现 `DEPLOY_PERMISSION` 的安装或升级批次 |
| POST | `/schedule` | `{"nodes":["<uuid>"],"enabled":true}` 启用，false 停用，返回 `{"ok":true}`，只影响指定节点 |

POST 必须使用 `application/json`，头 `X-PatchKit-CSRF` 使用当前用户从 /nodes 获得的令牌。令牌有效期一小时，重载后失效。校验浏览器 Origin 和 Fetch Metadata，核对可用的 Referer。每次接收 1–100 个不重复的规范小写 UUID（维护接口限 1 个），宿主限制请求体 8192 字节。错误以 `{"error":"CODE"}` 返回，宿主提前拒绝的请求可能使用其他格式。没有 plans、apply 等路由。

## 执行权限检测

管理员用 `POST /scans` 提交 `{"nodes":["<uuid>"],"action":"permissions"}`，不接受查询参数、命令或身份覆盖。Agent 运行[固定脚本](../scripts/permissions.sh)，无需采集器。单独检测和新建的手动自检都会返回权限报告。列表刷新、定时扫描、升级脚本内部的自检不触发权限检测。

`GET /nodes` 的节点以及批次和历史接口的任务条目新增 `permissions`，无结果时为 `null`。以下示例中，sudo 策略允许助手刷新索引，未确认助手的完整升级授权，且原生 `apt upgrade` 明确被拒绝。

```json
{
  "checked_at": "2026-01-01T00:00:00.000Z",
  "remote": "enabled",
  "uid": 1000,
  "apt_update": "managed",
  "apt_upgrade": "denied",
  "error": "APT_PERMISSION_DENIED",
  "warning": null
}
```

- `checked_at` 为服务端记录的完成时间。远程状态 `remote` 为 `enabled`、`disabled` 或 `unknown`，有效 UID 无法确认时为 `null`。
- `apt_update` 和 `apt_upgrade` 各自取 `managed`、`allowed`、`denied` 或 `unknown`。两项也可同时取 `root`、`no_sudo`、`no_apt` 或 `not_applicable`。具体含义见[执行权限检测](deployment.md#执行权限检测)。
- `error` 取 `null`、`APT_PERMISSION_DENIED`、`SUDO_MISSING`、`APT_MISSING`、`PERMISSION_CHECK_FAILED` 或 `REMOTE_DISABLED`。单独检测有错误时任务失败。自检任务按采集器结果判定，权限错误单独展示，不覆盖成功快照。`warning` 取 `null`、`ROOT_EXECUTION` 或 `APT_PERMISSION_UNKNOWN`，不阻止操作。
- 只有 Agent 回报退出码 `-1` 和 `Remote control is disabled.` 时显示灰色。后续命令确已执行时清除旧禁用状态，即便查询本身失败。重新检测可获取新的身份和授权信息。离线、超时、命令错配不会改变上次检测结论。

检测用 `sudo -n -k -l -u root --` 列出固定命令的策略，不执行助手或 APT，也不验证免密执行。助手可执行时，`update` 匹配即令 `apt_update` 为 `managed`，`upgrade` 和 `upgrade-package` 同时匹配才令 `apt_upgrade` 为 `managed`。其他情况逐项查询 `/usr/bin/apt update` 或 `/usr/bin/apt upgrade`。此时 `allowed` 只表示原生命令获授权，`denied` 表示明确拒绝，要求密码、超时或无法识别则返回 `unknown`。

脚本输出一行 `PATCHKIT-PERMISSIONS/1 <uid> <apt_update> <apt_upgrade>`，独立检测要求退出码 0。自检时同一任务先运行脚本，再执行原采集器命令。插件只剥离经过校验的首行（最多 128 字节的 ASCII），剩余回包和退出码按原采集器协议处理。旧批次继续使用原命令。权限结果保存在批次文件中，随历史保留期清理，不写入采集器 JSON 或版本文件，不保存 sudo 原始输出。

## 待重启服务

自 v0.1.5 起，新建的手动和定时 `scan` 在同一条 Agent 任务中先运行[只读服务检测](../scripts/restart-services.sh)。脚本使用独立子 shell，不执行 sudo、重启或仓库刷新。首行格式为 `PATCHKIT-SERVICES/1 <来源> <状态> <原因> <截断标志> [服务名…]`，随后是原有 Worker 回包。任务退出码由 Worker 决定。服务检测独立限时，结果限制为 64 个去重的服务名、每个最多 255 字节，整行含 LF 最多 8192 字节。采集器的回包上限单独计算。

节点摘要、批次及历史条目中的 `restart_services` 保存本次检测结果，`checked_at` 为服务端收到任务结果的时间。节点摘要取保留期内最近一次服务检测。没有记录时为 `null`。服务报告位于批次记录中，不改变采集器协议和软件包快照。下面是受限结果的示例。

```json
{
  "source": "needrestart",
  "status": "partial",
  "reason": "permission",
  "services": ["ssh.service", "worker@2.service"],
  "truncated": false,
  "checked_at": "2026-01-01T00:00:00.000Z"
}
```

`source` 为 `needrestart`、`dnf`、`dnf5` 或 `null`。只有 `ok` 且未截断时才可将空列表理解为未发现待重启服务。`partial` 表示权限受限，`unavailable` 表示缺少检测条件，`failed` 表示超时、格式异常或工具失败。`reason` 对应 `permission`、`missing`、`timeout`、`invalid`、`failed` 或 `null`。异常行不会作为服务名显示。旧批次仍按原命令和回包解析。

## 节点本地 APT 维护

v0.1.8 的 [APT 授权界面](deployment.md#配置和撤销-apt-授权)在浏览器本地生成命令，由节点管理员通过 SSH 审核并执行。「独立脚本」使用管理员下载并校验的 `patchkit-apt-policy.sh`，「节点脚本」调用 `/opt/komari/patchkit/scripts/apt-policy-v0.1.8.sh`，「完整脚本」通过标准输入提供同一份[管理脚本](../scripts/apt-policy.sh.in)。授权和撤销参数为指定账号、`grant` 或 `revoke`，以及 `update`、`upgrade` 两项中的一项或两项。单独传入 `install-helper` 时只安装助手，不修改 sudoers。插件不会提交账号或远程修改 sudoers。管理员通过独立的 `POST /maintenance` 接口确认系统维护。`POST /upgrades` 仅升级 PatchKit 采集器。

[采集器 CLI](../src/collector/cli.cpp) 接受三种[本地维护命令](deployment.md#apt-维护命令)，以 `/usr/bin/sudo -n -k -u root -- /opt/komari/patchkit/apt-maintenance` 调用[维护助手](../scripts/apt-maintenance.sh)。助手只接收一个固定动作参数。

| CLI | 助手动作 | 标准输入 |
| --- | --- | --- |
| `patchkit update` | `update` | 可选任务 ID 行 |
| `patchkit upgrade` | `upgrade` | 可选任务 ID 行 |
| `patchkit update <包名>` | `upgrade-package` | 包名加 LF，然后是可选任务 ID 行 |

包名为 2–255 个 ASCII 字符，首字符为小写字母或数字，其余允许小写字母、数字、`.`、`+`、`-`，末字符只能是小写字母、数字或 `+`。包名不进入 sudo 命令参数。助手内部的 `verify` 由 APT 在调用 dpkg 前触发，不包含在生成的 sudoers 授权中。

本地维护命令直接返回执行输出和退出状态，不产生 `PATCHKIT/2` JSON 或扫描快照。参数不合法时 CLI 退出 2，无法启动 sudo 时退出 126。维护操作不使用查询的 90 秒时限或 `PATCHKIT_MAX_OUTPUT_KIB`。

### APT 任务进度查询

`patchkit status` 只读，每次返回一行 JSON 后退出。格式独立于扫描协议。尚无状态时返回 `{"status":"idle"}`。记录不可读、已损坏或运行中的写入进程意外消失时返回 `{"error":"STATUS_UNAVAILABLE"}`，退出 1。参见[运行中样例](examples/status.json)和[服务端校验](../src/plugin/lib/maintenance.js)。

| 字段 | 含义 |
| --- | --- |
| `task_id` | 维护任务 ID。服务端发起时为 16 位批次 ID，通过 `PATCHKIT_TASK_ID` 传入采集器。本地未指定时由助手生成 UUID。与 Komari 原生任务 ID 分开 |
| `action`、`package` | `update`、`upgrade` 或 `upgrade-package`。仅最后一种带包名，其余为 null |
| `status`、`exit_code` | `running` 时退出码为 null，`success` 为 0，`failed` 为非零 |
| `started_at`、`updated_at` | 节点时间，Unix 秒 |
| `stage`、`progress`、`current_package` | `starting`、`downloading`、`installing`、`configuring`、`finished`。阶段百分比为 0–100 的整数。未知百分比及包名为 null |
| `events` | 按时间排序的最近 32 条以内的事件。每条包含 `at`（Unix 秒）、`stage`、`progress`、`current_package`。最后一项与快照匹配 |

助手从 APT 的状态文件描述符提取进度，互斥执行并原子替换 `/run/komari-patchkit/status`。只保留当前或最近一次任务。服务端通过如下请求创建批次。

```json
{
  "nodes": ["aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa"],
  "maintenance": { "operation": "upgrade-package", "package": "nginx", "confirmed": true }
}
```

每次只允许一个节点，操作为 `status`、`update`、`upgrade` 或 `upgrade-package`。仅单包操作接受且要求 `package`。禁止额外字段和查询参数。只读查询也提交 `confirmed: true`。采集器版本必须匹配。写命令在节点再次检查版本和请求时效，提交超过 180 秒仍未开始就拒绝。只允许管理员手动提交，无自动重试。

- 批次动作统一为 `maintenance`。条目另有 `operation`、`package` 和去掉事件列表的 `maintenance` 快照。主任务的原生任务 ID 保存在条目 `task_id`，与 `maintenance.task_id` 含义不同。
- 服务端在维护期间约每 3 秒通过 Agent 提交一次固定的 `patchkit status`，每台同时最多跟踪一个辅助查询。每个查询会在 Komari 产生原生任务记录。只接收匹配节点、命令、任务 ID、操作和包名的结果。写命令结束时再读取一次状态，校验最终状态与退出码。原始 APT 输出不随写任务上传。
- 单独查询读到本地运行中的任务时，服务端继续追踪同一 ID，任务被替换则返回 `APT_STATUS_CHANGED`。原生 RPC 临时失败不会重发升级命令。跟踪超时不会终止节点上的维护。
- 事件按重叠窗口去重，每个维护批次在服务端最多保存 1024 条。缺失首段、窗口不重叠或超出上限时标记 `truncated`。通过节点日志接口按批次读取。插件重载后可继续跟踪，日志、快照与批次一起按 `historyDays` 清理。节点没有历史或日志查询子命令。

## 安装采集器

管理员在补丁管理页勾选节点、点击「安装采集器」并核对目标，再点「确认安装」后，前端提交 `POST /api/patchkit/v1/deployments`。安装和升级接口拒绝查询参数，请求体只能包含节点列表和布尔值 `confirmed: true`。浏览器不能提交版本、下载地址、SHA-256、安装路径、命令或 `action`。安装只允许首次部署或同版本重装。旧版本须走独立的升级流程。

自 v0.1.2 起，插件从 Komari 原生设置读取 `workerDownloadPrefix`，留空使用本项目 GitHub Releases。服务端校验并去掉前缀末尾斜杠，追加 `/v{版本号}/patchkit-linux-amd64`，通过 `GET /nodes` 顶层的 `workerDownloadUrl` 返回完整地址。前缀无效时此字段为 `null`，安装请求返回 HTTP 503 和 `DEPLOY_INVALID_PREFIX`，不影响自检和扫描。格式及示例见[配置下载镜像](deployment.md#配置下载镜像)。

服务端创建安装或升级批次时保存下载前缀、目标版本和二进制 SHA-256，按节点保存固定命令的 SHA-256。重载后可用原摘要核对已下发任务。尚在排队的命令若因构建变化而无法重建，返回 `DEPLOY_UNAVAILABLE`。早期批次没有命令摘要时仍比较完整命令。Linux x86-64 节点通过 `admin:exec` 收到[部署任务](../scripts/deploy.sh.in)，以 Agent 当前身份锁定专用目录。先从同一版本目录下载并校验 `privilege-helper.sh`，再下载 `patchkit-linux-amd64`。只有对应 SHA-256 与构建内嵌值一致的文件才能原子写入，采集器还须通过版本检查。Agent 不提权，不执行权限脚本。

[运行路径](../scripts/worker-path.sh)由节点的有效 UID 决定。root 只使用 `/opt/komari/patchkit/patchkit`。普通账号部署到 `/opt/komari/patchkit/agents/<UID>/patchkit`，私有目录归该 UID 所有，权限为 `0700`。没有私有采集器时仍可运行原来的共享版本。拒绝符号链接、不安全的上级目录、属主不符和组或其他用户可写的文件。Helper 与对应采集器同目录存放。

安装和升级分别使用 `PATCHKIT-DEPLOY/1` 和 `PATCHKIT-UPGRADE/1`。单行回包只解析约定字段，UID 为 0 至 4294967294 的规范十进制整数。

| 标记之后的字段 | 退出码 | 插件处理 |
| --- | ---: | --- |
| `OK <sha256> <UID>` | 0 | 校验摘要，记录版本和 `agent_uid` |
| `SETUP_REQUIRED <UID>` | 0 | 只有非零 UID 可申请专用目录，记录 `status="skipped"`、`setup_required=true`、`error=null`，保留旧版和快照，暂停同一目标自动重试 |
| `<错误码> <UID> <步骤>` | 1 | 记录 `agent_uid`、`deployment_step` 和有界部署日志，例如 `HELPER_CHECKSUM` 表示权限助手校验失败，`CHECKSUM` 表示采集器校验失败 |

失败帧之后可附带最多 12 行诊断，每行格式为 `PATCHKIT-LOG/1 <文本>`，文本只包含可打印 ASCII 字符，最长 240 字节，整个回包不超过 4096 字节。脚本记录失败码、步骤、curl 退出状态和错误、校验摘要差异、版本探测以及升级后自检结果等具体信息。插件校验后以 `deployment_log` 字符串数组保存在批次条目中，列表、批次、历史和重载后的记录都能读取，随任务历史到期清理。协议帧缺失或日志格式异常时保留可打印的原始输出，不回退为无原因的通用错误；版本检测失败也会保存有界输出。成功和 `SETUP_REQUIRED` 回包仍为单行。旧版在途任务可缺少 UID、步骤和日志。插件不会根据历史错误猜测 UID，无法验证的旧授权命令需重新提交部署批次。

管理员通过 `GET /nodes/:uuid/worker-setup?run_id=…` 取得两条可选的单行 SSH 命令。`command` 从该批次下载目录获取 `privilege-helper.sh`，`local_command` 复制当前目录的同名脚本。两者均将文件写入私有临时文件，核对内置 SHA-256 后执行，再清理临时文件。`SETUP_REQUIRED` 对应 `grant UID`，`DEPLOY_PERMISSION` 对应只读的 `check UID`。助手仅检查环境、准备目录和调整目录权限。管理员核对 UID 后在目标节点 root 终端执行命令，逐步日志写到标准错误。成功后在插件中重试安装或升级。

服务端核对管理员会话和当前节点范围，仅按内置脚本和已保存的批次参数重建命令，并校验目标版本、文件摘要与原任务命令摘要。节点在范围内但没有可用的对应记录时返回 404。构建或脚本不匹配时返回 409 和 `WORKER_SETUP_EXPIRED`，需重新提交批次。此接口不会派发任务。

musl 全静态构建会将配套采集器的 SHA-256 写入插件。单独编译插件或使用系统 GLib 的动态开发构建时，插件缺少校验值，安装请求返回 HTTP 503 和 `DEPLOY_UNAVAILABLE`。下载地址不可达或缺少相应文件时，节点返回 `DEPLOY_DOWNLOAD`。校验值不一致时返回 `DEPLOY_CHECKSUM`，原文件保留。

v0.1.8 以 root 远程安装或升级时，若节点的 `/usr/bin/apt-get` 可执行，还会在采集器的 `scripts/` 子目录写入归 root 所有的 `apt-policy-v0.1.8.sh`。已存在的同名脚本也须通过所有者、权限和 SHA-256 校验。部署不执行授权，不自动安装 `apt-maintenance` 或修改 sudoers。

提交成功仅表示已创建批次。通过 `GET /api/patchkit/v1/runs/:id` 查看各节点结果。安装任务成功时退出码为 0，回包为 `PATCHKIT-DEPLOY/1 OK <sha256> <UID>`，校验值须与该批次一致。安装不生成查询快照，完成后需另外发起 `doctor` 验证 PackageKit。`deploy` 是插件任务动作，采集器的 PackageKit 查询命令为 `doctor` 和 `scan`，`status` 另用独立的 JSON 格式。

## 版本检测与升级

`workerTargetVersion` 取自当前插件配套的采集器版本。`workerUpgradeAvailable` 表示插件有配套构建摘要和有效下载前缀，无法保证镜像已上线。节点的 `worker` 包含最近确认的 `version`、检测时间 `checked_at`、相对目标的 `status` 及当前目标的自动升级暂停标记 `auto_blocked`。版本和时间允许为 `null`。版本按三段十进制数比较，状态为 `unknown`、`outdated`、`current` 或 `newer`。

- `version` 按上述路径规则选择采集器并执行 `--version`，只接受退出码 0 和一行规范版本号。成功的扫描、自检、安装、升级也会更新版本记录。新插件首次读取旧数据时参考最近的成功查询。刷新列表不下发远程命令。
- `upgrade` 只处理已知旧版。未知、已匹配、高于目标的节点分别跳过并记录 `WORKER_UNKNOWN`、`WORKER_CURRENT`、`WORKER_NEWER`。Agent 在下载前和替换前两次核对原版本，检测到变化时返回 `WORKER_CHANGED`。服务端不会向用户输入的版本发起下载。
- 原地升级时保留原文件硬链接。从共享路径迁移到私有目录时保留共享版本，失败后移除新私有副本。替换后执行新程序的 `doctor`。成功退出 0 并返回 `PATCHKIT-UPGRADE/1 OK <sha256> <UID>`。失败退出 1，返回 `PATCHKIT-UPGRADE/1 <错误码> <UID> <步骤>`。自检失败后恢复原文件记为 `UPGRADE_ROLLED_BACK`，恢复失败或存在未处理的备份记为 `UPGRADE_ROLLBACK_FAILED`。后者需要人工核对文件。升级内的自检不会覆盖独立的自检或扫描快照。
- 任务和历史中的 `worker_from`、`worker_target`、`worker_version` 分别记录原版本、计划目标和此次操作确认的实际版本，无法确认时为 `null`。成功回滚的升级任务状态仍为 `failed`，实际版本为原版本。
- `policy.autoUpgradeWorker` 默认关闭。只有显式开启期间提交并成功完成的定时扫描才可能触发 `source="schedule"` 的独立升级批次。节点需仍在定时列表中、在线且版本落后。手动扫描不触发升级。关闭开关或停用节点定时扫描会跳过尚未下发的自动升级，已派发的远程任务继续核对结果。
- `nodes/<uuid>/worker.json` 单独保存最近版本状态及暂停目标。升级失败、超时或下发状态不明后，同一目标不会自动重试。后续手动升级成功或检测确认已达到或超过目标时解除暂停。版本记录独立于历史保留期。

## 任务与持久化

服务端每个节点单独调用一次异步 `admin:exec`，保留 task_id、clients 和 queued_clients。新批次首轮下发一台，此后按并发上限继续。已知离线、繁忙的节点单独记录。约在 2、5、10 秒间隔后轮询，此后间隔 15 秒。按任务 ID、固定命令、原目标和结果行 client 核对归属。退出码及完成时间都到齐后解析。重复结果拒绝入库。采集器查询限时 90 秒。APT 维护的主任务按约 3 秒间隔轮询，跟踪上限 1 小时。服务端等待采集器升级最多 230 秒，其他任务最多 120 秒，再观察 5 分钟的迟到结果，只写审计。

批次 ID 和扫描快照 ID 是服务端生成的 16 位十进制字符串。节点内按服务端提交顺序比较新旧。状态从 pending 进入 sending、waiting，最终状态为 success、failed、skipped、unknown 或 timeout。每次下发前保存 sending。有任务 ID 的等待项重载后继续轮询，发送中失去 ID 标为 unknown，不自动重发。数据文件以 `{version:1,data:...}` 封装，在单实例事件循环上同步写入同目录临时文件再重命名。读取损坏文件时保留带 `.corrupt-时间戳` 的副本并输出插件日志。

## 采集器协议

采集器执行 `doctor` 或 `scan` 时，在标准输出写入协议头、一个空格、单行 UTF-8 JSON 和一个 LF，成功退出 0，失败退出非零值。协议头的版本号必须与 JSON 的 `schema` 相同。v0.1.8 插件接受以下组合。

| 协议头 | `schema` | `collector_version` | 包记录 |
| --- | ---: | --- | --- |
| `PATCHKIT/2` | 2 | `0.1.2`、`0.1.3`、`0.1.4`、`0.1.5`、`0.1.6`、`0.1.7`、`0.1.8` | 精简字段 |
| `PATCHKIT/1` | 1 | `0.1.0`、`0.1.1`、早期预览版 `0.1.2` | 完整字段 |

v0.1.2 至 v0.1.7 正式版插件只接受表中不高于各自版本号的组合。v0.1.8 采集器只输出 `PATCHKIT/2`，插件会拒绝标为 `PATCHKIT/1` 的 `0.1.8` 数据。请先更新插件，再按[节点部署说明](deployment.md)替换采集器。

### JSON 文档与样例

[JSON Schema](result.schema.json) 定义了协议头之后的 JSON 对象。下表保留了 v0.1.2 的历史样例。v0.1.3 至 v0.1.8 继续使用相同的 v2 字段，`collector_version` 填对应版本号。样例为便于阅读保留了缩进。实际传输时使用单行 JSON，前面加对应的协议头和空格，结尾加 LF。

| 场景 | `PATCHKIT/2` | `PATCHKIT/1` |
| --- | --- | --- |
| 节点自检 | [doctor-v2.json](examples/doctor-v2.json) | [doctor.json](examples/doctor.json) |
| APT 更新和安全标记 | [apt-v2.json](examples/apt-v2.json) | [apt.json](examples/apt.json) |
| DNF 多版本内核 | [dnf-v2.json](examples/dnf-v2.json) | [dnf.json](examples/dnf.json) |
| 系统总线不可用 | [error-v2.json](examples/error-v2.json) | [error.json](examples/error.json) |

自检成功时读取 `packagekit_version` 和 `capabilities`。扫描成功时以 `counts` 为完整统计，`packages` 为实际返回的明细。失败时 `status` 为 `error`，根据 `error.code` 判断原因，不提供更新计数。所有时间均为 UTC。

### 精简包记录

`PATCHKIT/2` 只发送 `id`、`installed`、`security` 和 `restart`。插件校验完整的 `name;candidate;arch;repository` 包 ID，拆出名称、候选版本和架构。`security=true` 还原为 `security` 和 `packagekit.info.security`，`false` 还原为 `unknown` 和 `packagekit.info.unmarked`，表示后端没有给出安全标记。已安装版本数组与重启提示按原值保留。

插件的 JSON 快照和 HTTP 接口仍使用展开后的包字段，`schema` 记录采集器的协议版本。历史快照按展开格式校验，读取时不套用传输大小上限。管理接口前缀仍为 `/api/patchkit/v1`。

### 回包上限

插件在创建批次时保存 `policy.maxOutputKiB`，默认 4096，范围 64–8192。新批次先按有效 UID 选择采集器路径，以下以 root 路径为例。从 v0.1.3 起，手动自检在此之前还会执行权限检测。从 v0.1.5 起，扫描也会先检测待重启服务。

```sh
PATCHKIT_MAX_OUTPUT_KIB=4096 /opt/komari/patchkit/patchkit doctor
PATCHKIT_MAX_OUTPUT_KIB=4096 /opt/komari/patchkit/patchkit scan
```

本地 `--max-output-kib` 优先于环境变量。v0.1.0 和 v0.1.1 采集器忽略该变量，仍按 64 KiB 输出。升级前创建、未保存上限的批次沿用原命令和 64 KiB 上限。修改设置只影响新建批次。

Komari Agent 1.7.0 默认对任务结果的 JSON-RPC 请求使用 gzip。PatchKit 不再额外压缩。即使 Agent 配置了 `--disable-compression`，回包格式和上限也保持不变。

上限按压缩前的 UTF-8 字节计算，包含协议头、空格、JSON 和行尾。采集器只保留能完整放入的包记录，明细不足时设置 `truncated=true` 并保留全部计数。插件另行校验 Agent 实际返回的总字节数，超出批次上限会返回 `OUTPUT_TOO_LARGE`。Agent 合并标准输出与标准错误，远程命令不启用写入标准错误的 `--verbose`。

### 查询与校验

`doctor` 查询系统 D-Bus 上的 PackageKit 服务属性，并以当前身份执行 `GetUpdates`。`packagekit_version` 记录服务版本，静态链接的客户端版本不参与该字段。`scan` 按完整包 ID 去重，同一 ID 的任一条记录带有 `PK_INFO_ENUM_SECURITY` 时保留安全标记。已安装版本按包名和架构匹配，重启建议按完整 ID 匹配。

全静态采集器不依赖节点的动态加载器或 GLib 共享库。`--version` 可直接运行。`doctor` 和 `scan` 仍需访问系统 D-Bus 与 PackageKit 服务。连接总线失败通常返回 `BUS_UNAVAILABLE`，无法读取 PackageKit 服务属性通常返回 `SERVICE_UNAVAILABLE`。授权失败和超时分别返回 `NOT_AUTHORIZED` 和 `TIMEOUT`。插件保留已知错误码，实际显示的文案由前端映射。

协议头必须唯一。拒绝重复键、自报主机或任务身份、未知字段、重复 ID、矛盾计数、动作错配和不一致的分类证据。未标记的包统一保留为 unknown。清单截断时总数大于保留行数，未截断时两者必须相等。插件不保存原始命令回显、标准错误或采集器自报错误文本。
