# PatchKit 验收记录

## v0.1.14 插件信息

本地 CMake 插件构建和插件 CTest 通过，9 项 Python 兼容性测试通过。解压检查确认 ZIP 根目录的清单与源码一致，版本号、作者、项目地址和中英文简介均符合预期。插件测试覆盖新版采集器回包和旧版兼容性。

完整的静态构建、覆盖率和双发行版联调结果见 [v0.1.14 发布工作流](https://github.com/hanzec/Komari-Plugin-PatchKit/actions/workflows/ci-release.yml?query=branch%3Av0.1.14)。

## v0.1.13 历史记录

### 采集器与插件

- 全静态构建 CTest：91 项通过（含原生协议、后端、命令行、hooks/状态、插件与 CLI 包装测试）；其中原生协议测试 25 项、后端测试 17 项、命令行测试 47 项。
- 采集器覆盖率：行 94.9%（765/806）、分支 90.8%（1219/1342）、函数 97.3%（71/73），均通过 90% 门槛。
- 插件 CTest：通过。带 deployment digest 的 Node 测试：90 项，88 通过、2 项 Linux-only 跳过、0 失败；覆盖全部机器（含已有快照/旧配置）默认定时扫描、旧版 `autoUpgradeWorker=false` 配置被忽略、自动升级后立即重扫刷新分类依据、扫描失败自动诊断一次、分类依据实装与旧紧凑帧兼容、节点详情操作位置、管理后台来源留空回退等。
- Python 参考实现测试：9 项通过；APT/DNF 维护 hooks 离线测试（`python -B tests/apt_maintenance.py`）全部通过。
- 本地 Docker Alpine 镜像源在拉取 `nodejs` 时中断。[v0.1.13 发布工作流](https://github.com/hanzec/Komari-Plugin-PatchKit/actions/runs/51810231161) 已通过。

### 双发行版集成测试

已在本机运行完整 `tests/integration.py`（真实 Komari Server / Agent 1.7.0、Ubuntu 24.04 与 Rocky Linux 9 一次性容器与真实发行版仓库，PASS）：

- 默认源与镜像安装、校验失败保留旧采集器；两节点原生采集器、v0.1.0 Python 参考实现和 Agent 的 doctor/scan 结果一致，包含实际 PackageKit InfoEnum 分类依据与精简 v2 包记录。
- 升级校验失败保留原 Worker，随后升级成功并回报新版本；root Agent 权限警告、doctor/scan 快照与历史完整。
- APT/DNF 维护 hooks、状态、权限、离线包升级、插件重载与日志通过；超大回包在重载降低上限后被拒绝且保留成功快照；无 Worker 的 Agent 能区分远程执行禁用与缺少 sudo；非特权 Agent 使用统一 Worker 路径和 root 部署的 hooks 通过。
- 测试中的 release 下载与旧 Worker 版本号由脚本模拟；其它采集器、Agent、维护 hooks 和操作流程均在一次性容器中实际执行。测试结束后临时容器与网络已移除。
- 全部节点默认定时扫描（包括已有旧快照 / 无 Worker 记录的节点）、旧版 `autoUpgradeWorker=false` 配置被忽略、自动升级成功后立即自动重扫刷新分类依据由 Node 测试与隔离存储用例覆盖；集成测试验证手动安装/升级、权限、维护与传输流程未受影响。

未连接真实生产主机，也未在 GitHub 发布前下载正式 Release 附件；标签推送后由 GitHub Actions 构建、测试并发布附件。
