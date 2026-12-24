# 插件与任务

按[插件指南](../../../../src/plugin/AGENTS.md)定位模块。以下 `lib/` 和 `pages/` 相对 `src/plugin/`，其余路径相对仓库根目录。

## 从设置到执行

1. 在 `src/plugin/komari-plugin.json` 核对托管字段的键、类型、默认值和帮助。保存后 Komari 会重载插件。表单读写通过宿主管理，`lib/engine.js` 的 `ready()` 首次读取配置。
2. 区分全局策略和在途任务必须保持的值。会改变远程命令或解析条件的设置，在 `enqueue()` 固定到批次，在 `lib/store.js` 处理旧记录缺字段的情况。派发时从 `commandFor()` 生成命令，轮询时通过 `matchesCommand()` 核对已保存的命令摘要或重建旧命令。
3. 页面需要的数据从 `lib/api.ts` 显式投影，核对 `contracts.d.ts`、`host.d.ts` 和 `pages/app.js`。浏览器只收到展示需要的字段。验证保存重载、刷新、无效值和默认值恢复。
4. 出现 `TASK_MISMATCH` 时，将原生任务的 ID、完整命令、目标节点和结果归属与原批次逐项比较。等待中的任务继续轮询，发送中丢失 ID 的任务保留不确定状态。先核实实际执行结果再决定是否重试。

## 远程安装

- 从 `workerDownloadPrefix` 沿 `lib/download.js`、`cmake/Deployment.cmake`、`scripts/deploy.sh.in` 追到 Agent 的 curl 参数。默认前缀取自清单，版本路径由构建生成。管理页显示 `GET /nodes` 的 `workerDownloadUrl`。`POST /deployments` 仅提交目标和确认标志。
- 面板点击安装/升级时下发短命令：`/opt/komari/patchkit-agent` 已存在且版本等于目标版本则直接返回 OK；否则下载到同目录临时文件、校验 SHA-256 与版本后原子替换。安装不需要 root、不调用 `deploy`、无回滚。
- 用 `scripts/worker-path.sh` 复查运行路径：统一为 `/opt/komari/patchkit-agent`（与 Komari Agent 可执行文件同级），不再有 `agents/<UID>` 或 `SETUP_REQUIRED`。脚本和数据在 `/opt/komari/patchkit/`。
- 对照 `scripts/permissions.sh` 与 `lib/permissions.js.in` 核对手动检测和 Agent 上报。手动模式应在 Agent 实际运行账号下测试。检测仅查询 sudo 策略，不触发维护。
- root 执行 `patchkit-agent deploy` 仅安装 APT/DNF 维护 hooks（`scripts/apt-maintenance.sh`、`scripts/dnf-maintenance.sh` 编译期内嵌进二进制，写到 `/opt/komari/patchkit/` 并写 `/etc/sudoers.d/komari-patchkit-<user>-apt|dnf`）。平时不提示权限；维护点击时内联只读检查，缺失返回 `PERMISSION_REQUIRED` 并显示 root deploy 命令。`scripts/permissions.sh` 探针支持 apt/dnf；`cmake/PermissionScripts.cmake` 生成探针与内嵌权限 JS。
- 配置写入、批次读盘和命令构造都需考虑数据来源。无效前缀只阻止安装和升级。命令保存在宿主任务历史中，不能带入凭据。切换镜像时保留 HTTPS、固定版本、内嵌摘要和原子替换。
- 区分两种排队状态。插件内的 `pending` 尚未派发，宿主返回 `queued_clients` 时已有任务 ID，插件按 `waiting` 轮询。两者都沿用提交时的前缀。回归时在 [双节点用例](../../../../tests/plugin.test.js) 中查找 `queued and in-flight downloads`，核对重载前后两个节点和新批次的实际命令。
- 用 `tests/plugin.test.js` 覆盖旧批次、已下发与排队节点、错误配置、未授权请求和页面刷新后的预览。排查下载错误时按[部署说明](../../../../doc/deployment.md)区分缺少构建摘要、网络或证书不可达、文件校验失败和采集器自检失败。

## Worker 版本与升级

- 先定位 `lib/worker.js` 的版本比较和回包解析，再检查 `lib/engine.js` 的 `worker()`、`recordWorker()` 和 `scheduleUpgrades()`。实际版本与目标版本分开，旧版查询快照只在缺少版本记录时提供初始值。
- 对照[升级契约](../../../../doc/protocol.md#版本检测与升级)和 `scripts/deploy.sh.in`。安装与升级的回包标记不同。短命令先在本地版本等于目标时跳过，否则下载、校验并原子替换；不自动运行自检、不备份、不回滚。原生任务状态不明时不自动重发。安装路径、目标、下载地址和校验值均由服务端控制。
- 用 `tests/plugin.test.js` 验证管理员开关、节点定时策略、在途任务和暂停重试，使用 `tests/integration.py` 检查系统总线中断时恢复的文件及历史。不要在真实节点上制造故障。

## 快照与页面

新建的扫描会先用 `scripts/restart-services.sh` 检测待重启的服务。同步检查 `lib/services.js.in` 的解析、`engine.js` 中的批次和节点报告、`store.js` 的持久化校验及 `tests/services.test.js`。保留当前运行服务、候选包重启建议和整机重启标志各自的含义。权限受限、工具缺失或服务检测异常时不能宣称没有待重启的服务。

用节点 UUID 和快照 ID 跟踪原生结果、`saveSnapshot()`、历史分页与筛选。旧成功结果仍可查看时，页面也应显示最新失败原因。清单截断时区分完整计数与可见行数。管理页面确认对话框要列出实际目标，异步刷新不能在用户不知情时切换目标或下载源。
