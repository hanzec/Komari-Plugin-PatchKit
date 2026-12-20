# PatchKit v1 内部接口

同源前缀为 `/api/patchkit/v1`。所有请求都要求 Komari 用户会话、admin 角色、用户 UUID 和实时节点范围。1.7.0 用户管理员拥有全局节点权限。访客返回 401，非管理员、Agent、API Key 或越界访问返回 403。服务端仅从当前清单投影 UUID、名称、分组及在线状态，已被移除的节点不会出现在接口中。

| 方法 | 路径 | 请求和响应 |
| --- | --- | --- |
| GET | `/nodes` | 可选 `group`、`status`。返回 `nodes`、`csrf`、`policy`。每行含 `latest`、`doctor`、`last`、`stale`、`scheduled` 和 `next_at` |
| GET | `/nodes/:uuid/packages` | 可选 `snapshot_id`、`classification=security` 或 `unknown`、`page`（从 1 起）、`limit`（默认 25，上限 100）。返回 `snapshot`、筛选后可见数 `total` 及 `packages` |
| GET | `/nodes/:uuid/history` | `entries` 按服务端批次顺序倒序，成功扫描记录可用 `snapshot_id` 打开历史包清单 |
| POST | `/scans` | `{"nodes":["<uuid>"],"action":"scan"}` 或 `doctor`。HTTP 202 返回 `run_id` |
| GET | `/runs/:id` | 返回 `run_id`、范围内的 `entries`，含动作、来源、任务 ID、时间、状态和错误码 |
| POST | `/schedule` | `{"nodes":["<uuid>"],"enabled":true}` 启用，false 停用，返回 `{"ok":true}`，只影响指定节点 |

POST 必须使用 `application/json`，头 `X-PatchKit-CSRF` 使用当前用户从 /nodes 获得的令牌。令牌有效期一小时，重载后失效。校验浏览器 Origin 和 Fetch Metadata，核对可用的 Referer。每次接收 1–100 个不重复的规范小写 UUID，宿主限制请求体 8192 字节。错误以 `{"error":"CODE"}` 返回，宿主提前拒绝的请求可能使用其他格式。没有 plans、apply 等路由。

## 任务与持久化

服务端每个节点单独调用一次异步 `admin:exec`，保留 task_id、clients 和 queued_clients。新批次首轮下发一台，此后按并发上限继续。已知离线、繁忙的节点单独记录。约在 2、5、10 秒间隔后轮询，此后间隔 15 秒。按任务 ID、固定命令、原目标和结果行 client 核对归属。退出码及完成时间都到齐后解析。重复结果拒绝入库。采集器 90 秒限时，服务端 120 秒超时，再观察 5 分钟的迟到结果，只写审计。

批次 ID 和扫描快照 ID 是服务端生成的 16 位十进制字符串。节点内按服务端提交顺序比较新旧。状态从 pending 进入 sending、waiting，最终状态为 success、failed、skipped、unknown 或 timeout。每次下发前保存 sending。有任务 ID 的等待项重载后继续轮询，发送中失去 ID 标为 unknown，不自动重发。数据文件以 `{version:1,data:...}` 封装，在单实例事件循环上同步写入同目录临时文件再重命名。读取损坏文件时保留带 `.corrupt-时间戳` 的副本并输出插件日志。

## 采集器协议

`PATCHKIT/1 ` 后接单行 UTF-8 JSON，含协议头和行尾不超过 65,536 字节。成功须退出 0，失败须非零。JSON 见 [Schema](result.schema.json)、[自检](doctor.json)、[APT](apt.json)、[DNF](dnf.json) 和 [失败](error.json) 样例。0.1.0 接受同版本采集器及协议 1。

协议头必须唯一。拒绝重复键、自报主机或任务身份、未知字段、重复 ID、矛盾计数、动作错配和不一致的分类证据。未标记的包统一保留为 unknown。清单截断时总数大于保留行数，未截断时两者必须相等。插件不保存原始命令回显、标准错误或采集器自报错误文本。
