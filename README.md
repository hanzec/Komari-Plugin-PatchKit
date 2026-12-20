# Komari PatchKit v0.1.1

Komari 管理员可用原版 Agent 部署采集器、盘点 Linux 节点的软件包更新，查看安全标记、重启提示、历史快照和失败原因。采集器只提供 `doctor` 和 `scan` 两个查询命令。插件不会安装系统补丁、重启节点或强制刷新仓库。

[下载 v0.1.1](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) · [发布说明](docs/RELEASE.md) · [节点部署与升级](docs/deployment.md)

![v0.1.0 在 Ubuntu 和 Rocky Linux 测试环境中的只读扫描结果](docs/preview.png)

## 快速开始

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.1/SHA256SUMS)，核对插件校验值。在 Komari 后台「插件管理」直接上传该 ZIP，审阅权限后启用。GitHub 自动生成的源码压缩包不能作为插件上传。
2. 进入 **插件设置 → Komari PatchKit**（`/admin/plugins/config?short=patchkit`）。修改扫描策略、保留期或来源后点「保存并重载」。通过表单上方的 **打开补丁管理** 或「插件功能 → 补丁管理」进入管理页。
3. 先勾选一台 Linux x86-64 测试机，点 **安装采集器**，核对目标节点和安装路径后点 **确认安装**。该操作需要 Agent 以 root 运行，节点有 `curl`、`coreutils` 并能访问 GitHub Releases。不满足条件时可由管理员[手动部署](docs/deployment.md#手动部署)。
4. 勾选安装成功的节点，点 **节点自检** 验证系统 D-Bus、PackageKit 服务和查询权限。自检通过后点 **检查更新**。点节点行查看软件包、自检能力和任务历史。刷新列表不会触发扫描。

**远程安装会写入节点文件。** 管理员确认后，插件通过 Komari `admin:exec` 让节点下载固定版本的采集器。节点核对插件内置的 SHA-256 和采集器版本后，原子替换 `/opt/komari/patchkit/patchkit`。安装不会自动补齐依赖或修改 PackageKit、Agent 和权限策略。v0.1.0 用户升级时需将采集器部署到新路径，旧路径和 Python 兼容包均不再作为回退入口。

**默认没有定时任务。** 在补丁管理页勾选节点，点「定时扫描 → 启用」。首轮也会等待完整间隔并错峰，需要立即盘点时请手动扫描。停用后跳过尚未下发的定时任务。正在运行的查询会继续返回结果。

## 原生插件配置

| 配置项 | 默认 | 可用范围 |
| --- | --- | --- |
| 扫描间隔 | 6 小时 | 1–168 小时 |
| 最大错峰时间 | 15 分钟 | 0–60 分钟，0 关闭 |
| 并发节点上限 | 5 台 | 1–5 台，手动与定时共用 |
| 采集过期时间 | 12 小时 | 1–720 小时 |
| 扫描历史 / 操作审计 | 30 / 90 天 | 分别为 1–365 天 |
| 管理后台来源 | 空 | 填写完整来源，例如 `https://monitor.example.com`，不带路径或末尾斜杠 |

数值应填整数，越界时记录告警并采用默认值。调整间隔或错峰时间会为已启用的节点重新计时。配置保存由 Komari 负责，重载后旧页面如提示 CSRF 校验失败，请刷新列表。插件使用同源请求，提交必须携带 Origin、有效的用户令牌和 JSON 请求体。Komari 1.7.0 插件请求对象不提供 Host，默认要求浏览器发送 `Sec-Fetch-Site: same-origin`。缺少该头时需配置准确的管理后台来源。反向代理应保留浏览器提交的来源和 Fetch Metadata。

## 如何解读结果

- 成功扫描按完整 PackageKit ID 去重。已安装版本按包名和架构关联，可保留多版本内核。候选版本中的 epoch 和 release 原样保留。
- 只有后端的 `PK_INFO_ENUM_SECURITY` 计入安全标记。其余显示分类未知。仓库名带 security 也不能替代该标记。此工具不判断 CVE 或主机安全性。
- 扫描按服务端接收时间判断过期。仓库元数据刷新时间没有可核实的来源时为未知。采集器不主动刷新仓库，后端可能访问网络、更新缓存或获取变更日志。
- 当前重启标志来自 `/run/reboot-required`。缺少标志时显示未知。包详情的重启建议单独展示。
- 失败、跳过和超时不覆盖最后的成功快照。输出超过 64 KiB 时保留准确计数和可容纳的完整包记录，分页和筛选只覆盖这些明细。只有通过校验的完整零结果才会显示「本次未发现更新」。

## 开发与验证

### 构建插件和采集器

宿主机只需 CMake 3.25+ 和支持 Linux/amd64 容器构建的 Docker。在仓库根目录执行以下命令。

```sh
cmake -P cmake/Build.cmake
```

构建器以 Rocky Linux 9（glibc 2.34）为基线。`dist/` 中包含插件 ZIP、Linux x86-64 采集器、`packagekit-source.tar.gz`、`release.json`、`THIRD-PARTY-NOTICES.txt` 和 `SHA256SUMS`。运行插件和采集器无需额外部署 Node.js、Python、PyGObject 或 GI 类型库。

### 在 Linux 上本地编译和打包

准备 C 和 C++17 编译器、CMake 3.25+、Ninja、Node.js 22+、npm 和已完成初始化的 vcpkg。将环境变量 `VCPKG_ROOT` 指向 vcpkg 根目录。系统还需提供 GLib 开发文件（Debian / Ubuntu 的 `libglib2.0-dev` 或 Rocky Linux 的 `glib2-devel`）、`pkg-config` 和 `glib-mkenums`。

```sh
cmake --preset release
cmake --build --preset release
ctest --preset release
cmake --build build --target release
```

生成的 `build/patchkit` 可直接执行 `doctor` 或 `scan`。CLI11 解析参数，spdlog 输出日志，nlohmann/json 序列化结果。vcpkg 管理这三个库和 `packagekit-glib2` 1.2.8，构建时将它们静态集成到采集器。GLib、GObject 和 GIO 仍由节点动态提供。采集器通过系统 D-Bus 调用节点自己的 PackageKit 服务和发行版后端。

发布附件 `packagekit-source.tar.gz` 是未经修改的 PackageKit 1.2.8 上游源码。需要重新链接时，使用同一版本的[采集器源码](src/collector/)和 [vcpkg 端口](cmake/ports/packagekit-glib2/)，按上述命令构建。端口固定了上游源码版本和 SHA-512 校验值，只构建客户端库。

### 单独开发插件

使用 CMake 3.25+、Ninja、Node.js 22+ 和 npm，可在 Windows 或 Linux 上独立构建插件。插件入口 [script.ts](src/plugin/script.ts) 和 HTTP 接口 [lib/api.ts](src/plugin/lib/api.ts) 使用 TypeScript，任务引擎、协议校验、存储与管理页脚本继续使用 JavaScript。

CMake 在构建目录中运行 `npm ci`，按 [package.json](src/plugin/package.json) 和锁文件安装编译器，再根据 [tsconfig.json](src/plugin/tsconfig.json) 检查类型并生成脚本。先编译，再运行测试。

```sh
cmake --preset plugin
cmake --build --preset plugin
node --test tests/*.test.js
```

生成的脚本位于 `build/plugin/`，可上传的插件为 `dist/komari-plugin-patchkit.zip`。**单独构建的插件没有采集器校验值，不能远程安装。** 可以手动部署采集器后测试查询。完整的 `release` 目标会将采集器的 SHA-256 写入插件并生成发布附件。自行构建时，只有 GitHub 同版本附件与构建时使用的二进制完全一致，远程安装才会通过校验。

### 远程扫描集成测试

构建好插件和采集器后，使用 Python 3 和 Docker 运行双发行版测试。需要可用的发行版仓库和经过核验的 Komari Server / Agent 1.7.0 Linux amd64 二进制。

```sh
python tests/integration.py --server /path/to/komari-linux-amd64 --agent /path/to/komari-agent-linux-amd64
```

脚本创建一次性测试实例和两个独立容器，使用原生上传、配置、启用和 Agent 任务接口。测试会对照 v0.1.0 参考实现、本地原生采集器和远程回包。参考实现仅在测试时使用。脚本在测试容器内安装依赖，不挂载宿主机目录或总线，结束时移除测试容器与网络。参见[验收记录](docs/acceptance.md)和[内部接口](docs/protocol.md)。

### 目录说明

- [src/plugin/](src/plugin/) 包含插件源码、清单和管理页。Komari 加载生成的 JavaScript，入口注册路由、调度与卸载回调。
- [src/collector/](src/collector/) 包含原生 C++ 采集器的命令行入口、PackageKit 查询和 `PATCHKIT/1` 协议实现。
- [cmake/](cmake/) 包含构建脚本、Docker 构建环境与 [vcpkg 端口](cmake/ports/)。
- [docs/](docs/) 包含接口、部署、验收和 [JSON Schema](docs/result.schema.json)。协议样例位于 [tests/fixtures/](tests/fixtures/)。
- [scripts/check.sh](scripts/check.sh) 检查节点安装路径及权限，并以当前用户执行自检。

## 自动构建与发布

[GitHub Actions](.github/workflows/ci-release.yml) 在推送到 main、提交 PR 和手动触发时构建并测试，产物保留 14 天。推送 `v主版本.次版本.修订号` 标签时还会校验版本、上传经过测试的原始产物并创建 GitHub Release。只有发布任务有仓库写入权限。

CMake 从 [vcpkg.json](vcpkg.json) 的 `version-semver` 读取版本，并与[插件清单](src/plugin/komari-plugin.json)核对。发版前同步协议校验、样例与 [Release 说明](docs/RELEASE.md) 中的版本，更新本文的发布状态和下载入口。先确认 main 的检查通过，再对该提交创建并推送同版本标签。工作流会拒绝版本不符、标签指向已变化或同名 Release 已存在的发布。
