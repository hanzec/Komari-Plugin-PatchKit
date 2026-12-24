# PatchKit 验收记录

当前版本为 v0.1.9。以下为本次本地与隔离容器验证结果；完整双发行版集成测试需要在有真实 Komari Server / Agent 和发行版仓库网络的环境运行。

## 采集器与插件

- 原生协议测试：23 项通过；后端测试：14 项通过；命令行测试：38 项通过（Docker Alpine 基线镜像中编译运行）。
- 插件 CTest：通过。带 deployment digest 的 Node 测试：78 项，76 通过、2 项 Linux-only 跳过、0 失败；覆盖短下载协议、DNF 维护命令、维护权限内联检查、`PERMISSION_REQUIRED`/`SUDO_MISSING` 映射、root `deploy` 命令展示及旧历史记录兼容。
- 权限探针与维护 hooks 离线测试：`python -B tests/apt_maintenance.py` 全部通过，覆盖 APT/DNF helper 的 update/upgrade/upgrade-package、状态快照、锁、安全边界、权限探针和 worker-path。

## 容器端到端

- 短下载安装（非 root 账号，`/opt/komari` 可写）：首次下载后 `/opt/komari/patchkit-agent` 归该账号所有、`0755`，无临时文件残留；同版本再次执行直接返回 OK 且不下载；校验失败返回 `DEPLOY_CHECKSUM` 并保留旧二进制；模拟较低版本升级到目标版本成功。
- root `deploy`：自动检测 apt/dnf，写入 root 所有的 `/opt/komari/patchkit/apt-maintenance`、`dnf-maintenance`、`run/`，并生成 `/etc/sudoers.d/komari-patchkit-<账号>-apt|dnf`（`0440`）；每项仅三条 `NOPASSWD` helper 规则；不修改 Agent 所有的 `/opt/komari` 和 `/opt/komari/patchkit-agent`；非 root 执行 `deploy` 被拒绝。
- 未在本机执行完整 `tests/integration.py`（需要真实 Komari Server/Agent、Docker 网络和完整 release 构建），也未连接真实 APT/DNF 仓库执行联网升级；相关流程由 mock/隔离测试覆盖。
