# PatchKit v1 内部接口

同源前缀为 `/api/patchkit/v1`。所有请求都要求 Komari 用户会话、admin 角色、用户 UUID 和实时节点范围。1.7.0 用户管理员拥有全局节点权限。访客返回 401，非管理员、Agent、API Key 或越界访问返回 403。服务端仅从当前清单投影 UUID、名称、分组及在线状态，已被移除的节点不会出现在接口中。

请求和响应的 TypeScript 定义见 [contracts.d.ts](../src/plugin/lib/contracts.d.ts)，Komari 宿主接口见 [host.d.ts](../src/plugin/lib/host.d.ts)，路由实现见 [api.ts](../src/plugin/lib/api.ts)。

| 方法 | 路径 | 请求和响应 |
| --- | --- | --- |
| GET | `/nodes` | 可选 `group`、`status`。返回 `nodes`、`csrf`、`policy`、`workerDownloadUrl`、`workerTargetVersion` 和 `workerUpgradeAvailable`。每行含 `worker`、`latest`、`doctor`、`last`、`stale`、`scheduled` 和 `next_at` |
| GET | `/nodes/:uuid/packages` | 可选 `snapshot_id`、`classification=security` 或 `unknown`、`page`（从 1 起）、`limit`（默认 25，上限 100）。返回 `snapshot`、筛选后可见数 `total` 及 `packages` |
| GET | `/nodes/:uuid/history` | `entries` 按服务端批次顺序倒序，成功扫描记录可用 `snapshot_id` 打开历史包清单 |
| POST | `/scans` | `{"nodes":["<uuid>"],"action":"scan"}`，动作也可为 `doctor` 或 `version`。HTTP 202 返回 `run_id` |
| POST | `/deployments` | 只接受 `{"nodes":["<uuid>"],"confirmed":true}`，HTTP 202 返回 `{"run_id":"<id>"}`，任务动作是 `deploy` |
| POST | `/upgrades` | 同样只接受节点和确认标志，HTTP 202 返回 `run_id`，任务动作是 `upgrade`。逐个节点判定是否符合升级条件 |
| GET | `/runs/:id` | 返回 `run_id`、范围内的 `entries`，含动作、来源、任务 ID、时间、状态和错误码 |
| POST | `/schedule` | `{"nodes":["<uuid>"],"enabled":true}` 启用，false 停用，返回 `{"ok":true}`，只影响指定节点 |

POST 必须使用 `application/json`，头 `X-PatchKit-CSRF` 使用当前用户从 /nodes 获得的令牌。令牌有效期一小时，重载后失效。校验浏览器 Origin 和 Fetch Metadata，核对可用的 Referer。每次接收 1–100 个不重复的规范小写 UUID，宿主限制请求体 8192 字节。错误以 `{"error":"CODE"}` 返回，宿主提前拒绝的请求可能使用其他格式。没有 plans、apply 等路由。

## 安装采集器

管理员在补丁管理页勾选节点、点击「安装采集器」并核对目标，再点「确认安装」后，前端提交 `POST /api/patchkit/v1/deployments`。安装和升级接口拒绝查询参数，请求体只能包含节点列表和布尔值 `confirmed: true`。浏览器不能提交版本、下载地址、SHA-256、安装路径、命令或 `action`。安装只允许首次部署或同版本重装。旧版本须走独立的升级流程。

v0.1.2 从 Komari 原生设置读取 `workerDownloadPrefix`，留空使用本项目 GitHub Releases。服务端校验并去掉前缀末尾斜杠，追加 `/v{版本号}/patchkit-linux-amd64`，通过 `GET /nodes` 顶层的 `workerDownloadUrl` 返回完整地址。前缀无效时此字段为 `null`，安装请求返回 HTTP 503 和 `DEPLOY_INVALID_PREFIX`，不影响自检和扫描。格式及示例见[配置下载镜像](deployment.md#配置下载镜像)。

服务端创建安装或升级批次时保存下载前缀、目标版本和二进制 SHA-256，按节点保存固定命令的 SHA-256。重载后可用原摘要核对已下发任务。尚在排队的命令若因构建变化而无法重建，返回 `DEPLOY_UNAVAILABLE`。早期批次没有命令摘要时仍比较完整命令。Linux x86-64 节点上的 root Agent 通过 `admin:exec` 收到部署命令，使用 `flock` 锁定安装目录，使用 `curl` 和 GNU Coreutils 下载并校验固定版本的文件。只有 SHA-256 与完整构建内嵌的值一致且版本匹配时，才原子替换 `/opt/komari/patchkit/patchkit`。

v0.1.2 的 musl 全静态构建会将配套采集器的 SHA-256 写入插件。单独编译插件或使用系统 GLib 的动态开发构建时，插件缺少校验值，安装请求返回 HTTP 503 和 `DEPLOY_UNAVAILABLE`。下载地址不可达或缺少相应文件时，节点返回 `DEPLOY_DOWNLOAD`。校验值不一致时返回 `DEPLOY_CHECKSUM`，原文件保留。

提交成功仅表示已创建批次。通过 `GET /api/patchkit/v1/runs/:id` 查看各节点结果。安装任务成功时退出码为 0，回包为 `PATCHKIT-DEPLOY/1 OK <sha256>`，校验值须与该批次一致。安装不生成查询快照，完成后需另外发起 `doctor` 验证 PackageKit。`deploy` 是插件任务动作，采集器的查询命令和回包仍只支持 `doctor`、`scan`。

## 版本检测与升级

`workerTargetVersion` 取自当前插件配套的采集器版本。`workerUpgradeAvailable` 表示插件有配套构建摘要和有效下载前缀，无法保证镜像已上线。节点的 `worker` 包含最近确认的 `version`、检测时间 `checked_at`、相对目标的 `status` 及当前目标的自动升级暂停标记 `auto_blocked`。版本和时间允许为 `null`。版本按三段十进制数比较，状态为 `unknown`、`outdated`、`current` 或 `newer`。

- `version` 执行固定的 `/opt/komari/patchkit/patchkit --version`，只接受退出码 0 和一行规范版本号。成功的扫描、自检、安装、升级也会更新版本记录。新插件首次读取旧数据时参考最近的成功查询。刷新列表不下发远程命令。
- `upgrade` 只处理已知旧版。未知、已匹配、高于目标的节点分别跳过并记录 `WORKER_UNKNOWN`、`WORKER_CURRENT`、`WORKER_NEWER`。Agent 在下载前和替换前两次核对原版本，检测到变化时返回 `WORKER_CHANGED`。服务端不会向用户输入的版本发起下载。
- 节点保留原文件硬链接，替换后执行新程序的 `doctor`。成功退出 0 并返回 `PATCHKIT-UPGRADE/1 OK <sha256>`。失败退出 1，返回 `PATCHKIT-UPGRADE/1 <错误码>`。自检失败后恢复原文件记为 `UPGRADE_ROLLED_BACK`，恢复失败或存在未处理的备份记为 `UPGRADE_ROLLBACK_FAILED`。后者需要人工核对文件。升级内的自检不会覆盖独立的自检或扫描快照。
- 任务和历史中的 `worker_from`、`worker_target`、`worker_version` 分别记录原版本、计划目标和此次操作确认的实际版本，无法确认时为 `null`。成功回滚的升级任务状态仍为 `failed`，实际版本为原版本。
- `policy.autoUpgradeWorker` 默认关闭。只有显式开启期间提交并成功完成的定时扫描才可能触发 `source="schedule"` 的独立升级批次。节点需仍在定时列表中、在线且版本落后。手动扫描不触发升级。关闭开关或停用节点定时扫描会跳过尚未下发的自动升级，已派发的远程任务继续核对结果。
- `nodes/<uuid>/worker.json` 单独保存最近版本状态及暂停目标。升级失败、超时或下发状态不明后，同一目标不会自动重试。后续手动升级成功或检测确认已达到或超过目标时解除暂停。版本记录独立于历史保留期。

## 任务与持久化

服务端每个节点单独调用一次异步 `admin:exec`，保留 task_id、clients 和 queued_clients。新批次首轮下发一台，此后按并发上限继续。已知离线、繁忙的节点单独记录。约在 2、5、10 秒间隔后轮询，此后间隔 15 秒。按任务 ID、固定命令、原目标和结果行 client 核对归属。退出码及完成时间都到齐后解析。重复结果拒绝入库。采集器查询限时 90 秒。服务端等待升级最多 210 秒，其他任务最多 120 秒，再观察 5 分钟的迟到结果，只写审计。

批次 ID 和扫描快照 ID 是服务端生成的 16 位十进制字符串。节点内按服务端提交顺序比较新旧。状态从 pending 进入 sending、waiting，最终状态为 success、failed、skipped、unknown 或 timeout。每次下发前保存 sending。有任务 ID 的等待项重载后继续轮询，发送中失去 ID 标为 unknown，不自动重发。数据文件以 `{version:1,data:...}` 封装，在单实例事件循环上同步写入同目录临时文件再重命名。读取损坏文件时保留带 `.corrupt-时间戳` 的副本并输出插件日志。

## 采集器协议

采集器在标准输出写入协议头、一个空格、单行 UTF-8 JSON 和一个 LF，成功退出 0，失败退出非零值。协议头的版本号必须与 JSON 的 `schema` 相同。v0.1.2 插件接受以下组合。

| 协议头 | `schema` | `collector_version` | 包记录 |
| --- | ---: | --- | --- |
| `PATCHKIT/2` | 2 | `0.1.2` | 精简字段 |
| `PATCHKIT/1` | 1 | `0.1.0`、`0.1.1`、早期预览版 `0.1.2` | 完整字段 |

旧版插件无法识别新协议。请先更新插件，再按[节点部署说明](deployment.md)替换采集器。

### JSON 文档与样例

[JSON Schema](result.schema.json) 定义了协议头之后的 JSON 对象。下表中的文件为便于阅读保留了缩进。实际传输时使用单行 JSON，前面加对应的协议头和空格，结尾加 LF。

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

插件在创建批次时保存 `policy.maxOutputKiB`，默认 4096，范围 64–8192。新批次按以下形式执行自检和扫描。

```sh
PATCHKIT_MAX_OUTPUT_KIB=4096 /opt/komari/patchkit/patchkit doctor
PATCHKIT_MAX_OUTPUT_KIB=4096 /opt/komari/patchkit/patchkit scan
```

本地 `--max-output-kib` 优先于环境变量。v0.1.0 和 v0.1.1 采集器忽略该变量，仍按 64 KiB 输出。升级前创建、未保存上限的批次沿用原命令和 64 KiB 上限。修改设置只影响新建批次。

Komari Agent 1.7.0 默认对任务结果的 JSON-RPC 请求使用 gzip。PatchKit 不再额外压缩。即使 Agent 配置了 `--disable-compression`，回包格式和上限也保持不变。

上限按压缩前的 UTF-8 字节计算，包含协议头、空格、JSON 和行尾。采集器只保留能完整放入的包记录，明细不足时设置 `truncated=true` 并保留全部计数。插件另行校验 Agent 实际返回的总字节数，超出批次上限会返回 `OUTPUT_TOO_LARGE`。Agent 合并标准输出与标准错误，远程命令不启用写入标准错误的 `--verbose`。

### 查询与校验

`doctor` 查询系统 D-Bus 上的 PackageKit 服务属性，并以当前身份执行 `GetUpdates`。`packagekit_version` 记录服务版本，静态链接的客户端版本不参与该字段。`scan` 按完整包 ID 去重，同一 ID 的任一条记录带有 `PK_INFO_ENUM_SECURITY` 时保留安全标记。已安装版本按包名和架构匹配，重启建议按完整 ID 匹配。

v0.1.2 的全静态采集器不依赖节点的动态加载器或 GLib 共享库。`--version` 可直接运行。`doctor` 和 `scan` 仍需访问系统 D-Bus 与 PackageKit 服务。连接总线失败通常返回 `BUS_UNAVAILABLE`，无法读取 PackageKit 服务属性通常返回 `SERVICE_UNAVAILABLE`。授权失败和超时分别返回 `NOT_AUTHORIZED` 和 `TIMEOUT`。插件保留已知错误码，实际显示的文案由前端映射。

协议头必须唯一。拒绝重复键、自报主机或任务身份、未知字段、重复 ID、矛盾计数、动作错配和不一致的分类证据。未标记的包统一保留为 unknown。清单截断时总数大于保留行数，未截断时两者必须相等。插件不保存原始命令回显、标准错误或采集器自报错误文本。
