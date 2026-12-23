# Komari PatchKit 协作指南

先在仓库根目录运行 `git status --short --branch`，识别已有改动。沿目标文件所在路径从根到子目录读取 `AGENTS.md`，更近的指南补充本模块约定。跨端修改同时核对数据的生产方和消费方。

## 从任务找到入口

| 工作范围 | 先读 | 一起核对 |
| --- | --- | --- |
| Komari 配置、管理页面、HTTP、调度、历史 | [插件指南](src/plugin/AGENTS.md) | [接口与持久化](doc/protocol.md)、[插件测试](tests/plugin.test.js) |
| Linux Worker、PackageKit、命令行 | [采集器指南](src/collector/AGENTS.md) | [节点部署](doc/deployment.md)、[原生测试入口](tests/CMakeLists.txt) |
| 采集结果、兼容性和回包上限 | [采集器协议](doc/protocol.md#采集器协议) | [JSON Schema](doc/result.schema.json)、[样例](doc/examples/)、两个模块的指南 |
| 远程安装与镜像 | [插件指南](src/plugin/AGENTS.md)、[构建指南](cmake/AGENTS.md) | [Agent 部署任务](scripts/deploy.sh.in)、[Privilege Helper](scripts/privilege-helper.sh)、[按 UID 选择采集器](scripts/worker-path.sh)、[双发行版测试](tests/integration.py) |
| 权限检查、授权、撤销和脚本日志 | [节点部署](doc/deployment.md#独立脚本和日志)、[构建指南](cmake/AGENTS.md) | [只读检测](scripts/permissions.sh)、[授权脚本](scripts/apt-policy.sh.in)、[维护助手](scripts/apt-maintenance.sh)、[离线 APT 测试](tests/apt_maintenance.py) |
| 待重启服务 | [服务检测协议](doc/protocol.md#待重启服务)、[插件指南](src/plugin/AGENTS.md) | [检测脚本](scripts/restart-services.sh)、[解析与校验](src/plugin/lib/services.js.in)、[检测测试](tests/services.test.js) |
| CMake、vcpkg、镜像、工作流和发布 | [构建指南](cmake/AGENTS.md) | [CI 与 Release](.github/workflows/ci-release.yml)、[发布说明](doc/RELEASE.md) |
| 项目技能、协作规则和文档 | [技能索引](.agents/README.md) | [文档索引](doc/README.md) |

开发、排障和评审使用仓库技能 [`$komari-patchkit-develop`](.agents/skills/komari-patchkit-develop/SKILL.md)。当前会话未自动发现时直接读入口文件，按任务选择参考页。修改 `tests/` 时采用被测模块指南。

## 决策与实现

- 先确认用户要解决的行为，在现有职责边界内做可验证的改动。保留无关的未提交内容。跨模块并行时分清文件归属，最后统一复核接口、构建和测试。
- 排查缺陷先确认用户看到的具体现象和范围，按最短路径定位，不要先大范围通读或铺开跨端方案。简单问题采用最小改动，只扩展必要的协议、存储和界面，并按影响选择验证范围；耗时异常或需要扩大改动时先同步进度和原因。
- PatchKit 通过原版 Komari Server 和 Agent 做只读更新盘点。安装操作仅部署配套采集器，需管理员确认。自检、扫描和定时任务不安装系统补丁，不重启设备，不主动强制刷新仓库。
- 以现有代码、测试和已发布契约核对设计。变更回包时考虑旧采集器、在途命令以及已保存的快照。维护产品文档和 JSON 样例时使用 `doc/`。
- 修改源文件和生成规则。不要手改 `build/`、`dist/`、`vcpkg_installed/` 中的生成物。凭据、私有镜像令牌和真实节点数据不得出现在样例、日志或提交中。

## 验证与交付

- 默认在仓库根目录执行命令。PowerShell 中对有依赖关系的步骤检查 `$LASTEXITCODE`。构建方法见 [README](README.md#开发与验证)，按实际改动选取[验证范围](.agents/skills/komari-patchkit-develop/references/verification.md)。
- 修复缺陷先找能区分修复前后的用例。原生逻辑补 GoogleTest，插件补 Node 测试，跨端行为检查实际回包和存储。采集器的行、分支、函数总覆盖率各自须达到 90%。
- 交付前核对 `git diff --check`、新增文件及引用。说明实际运行的测试、模拟边界和未验证项。区分本地构建、远程 CI、真实部署与已发布版本。
- 需要新分支时默认使用 `codex/` 前缀。提交采用 Conventional Commits 前缀和简短中文说明。按用户授权范围提交、推送、打标签或发布，保留已有 Release。
