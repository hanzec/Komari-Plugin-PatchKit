# Komari PatchKit

Komari 管理员可用原版 Agent 安装和升级 PatchKit 采集器（Worker），盘点 Linux 节点的软件包更新，查看安全标记、重启提示、历史快照和失败原因。自检和扫描不会主动刷新仓库或安装系统补丁。管理员可单独确认 Debian / Ubuntu 节点的 APT 维护。

## v0.1.8 保留真实部署错误原因

[下载 v0.1.8](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.8) · [发布说明](doc/RELEASE.md) · [节点部署与排障](doc/deployment.md)

补丁管理页在任务运行期间每 2 秒、空闲时每 5 秒自动刷新状态，窗口恢复时立即刷新。安装或升级失败时保留真实错误原因和部署日志，不再误报采集器需要重新安装；脚本标准错误不会混入版本和自检结果。

| Agent 实际身份 | 采集器路径 |
| --- | --- |
| 普通账号 | `/opt/komari/patchkit/agents/<UID>/patchkit` |
| root | `/opt/komari/patchkit/patchkit` |

**首次出现「目录待授权」时**，点 **查看结果 → 复制授权命令**。管理员核对节点和 Agent UID 后，在该节点的 root SSH 终端执行一行命令。回到插件点 **重试安装** 或 **重试升级**，确认后由插件完成部署。[Privilege Helper](doc/deployment.md#普通账号的-agent) 只检查环境并设置专用目录权限，不下载或执行采集器，不授予 sudo 或 APT 权限。

以下三个脚本随 Release 发布，也可从完整插件 ZIP 的 `scripts/` 目录提取。请先[核对 SHA-256](doc/deployment.md#独立脚本和日志)。

| 脚本 | 执行账号 | 用途 |
| --- | --- | --- |
| [privilege-helper.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/privilege-helper.sh) | 普通账号可检查，root 可授权 | 检查环境、准备 Agent 专用目录，与采集器放在同一目录 |
| [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-permissions.sh) | Agent 实际账号 | 只读检查执行身份和 APT 授权，无需采集器 |
| [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-apt-policy.sh) | 节点管理员 | 安装维护助手，分别授予或撤销刷新索引和升级权限 |

### 权限检测与 APT 维护

在补丁管理中勾选节点，点 **检测权限**，无需安装采集器。Agent 明确禁用远程执行时整行显示灰色，root 显示黄色警告，APT 授权不足显示红色错误。点节点查看有效 UID 和[两项授权结果](doc/deployment.md#执行权限检测)。检测不会执行更新或升级。

Debian / Ubuntu 节点安装或升级采集器成功后，在 **查看结果 → APT 授权命令** 为 Agent 的实际运行账号生成[长期授权或撤销命令](doc/deployment.md#配置和撤销-apt-授权)。普通账号使用「独立脚本」，由管理员在节点上校验和执行 `patchkit-apt-policy.sh`。仅 root Agent 远程部署时会额外放置「节点脚本」。root 可选「仅安装助手」。只读盘点无需授权。

进入 **节点详情 → APT 维护**，可单独确认一台节点的操作。插件通过原版 Komari Agent 轮询状态。点击 **任务历史 → APT 维护 → 查看日志** 回看服务端保存的阶段、进度及包名。用 SSH 启动的任务可点击「查询状态」接入跟踪。详见[进度和日志](doc/deployment.md#跟踪进度与查看日志)。

| 节点上手动执行的命令 | 权限 | 用途 |
| --- | --- | --- |
| `patchkit update` | `update` | 仅刷新 APT 索引 |
| `patchkit upgrade` | `upgrade` | 升级符合条件的已安装包 |
| `patchkit update <包名>` | `upgrade` | 仅升级指定的已安装包 |
| `patchkit status` | 只读 | 输出当前或最近一次维护状态的单行 JSON，随后退出 |

请使用与 Agent 运行账号对应的采集器路径。**在页面确认或在终端执行升级命令后，APT 不再提示确认**，可能影响运行中的服务。助手拒绝降级、重装、新增和删除软件包，也会阻止单包升级连带更改其他包。操作前请阅读[维护说明](doc/deployment.md#apt-维护命令)。

## 安装 v0.1.8

**先更新服务端插件，再更新采集器。** 新版插件仍可检测旧版采集器、运行自检和只读扫描。页面 APT 维护需要采集器与插件版本一致。Linux x86-64 采集器静态链接 musl 和 PackageKit 客户端。查询更新仍需系统 D-Bus、PackageKit 服务和发行版后端。

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/SHA256SUMS)，核对插件的 SHA-256。已有部署请先暂停定时扫描并备份插件数据和旧采集器。
2. 在 Komari 后台「插件管理」上传插件 ZIP，审阅权限后启用。节点需允许远程任务，提供 `curl`、GNU `coreutils` 和 `flock`，并能访问 GitHub Releases 或[自定义 HTTPS 镜像](doc/deployment.md#配置下载镜像)。离线节点可[手动部署](doc/deployment.md#手动部署)。
3. 进入 **插件设置 → Komari PatchKit → 打开补丁管理**。勾选新节点，点 **安装采集器**。已有 v0.1.1 至 v0.1.5 时先检测版本，再点 **升级采集器**。
4. 确认目标节点和下载源。若出现「目录待授权」，请先[设置目录权限并在插件重试](doc/deployment.md#普通账号的-agent)。安装成功后点 **节点自检 → 检查更新**，点节点行查看软件包、[待重启服务](doc/deployment.md#查看待重启服务)和任务历史。

### 采集器版本管理

目标版本由当前插件构建决定。勾选节点，点 **检测版本** 读取 `--version`，无需 PackageKit。点 **待升级** 筛选旧版节点，勾选后点 **升级采集器**，核对版本、节点和下载地址，点 **确认升级**。仅首次安装或重装同版本时使用 **安装采集器**。仍在使用 v0.1.0 旧路径的节点需[迁移到新路径](doc/deployment.md#4-存储升级和退出)。

升级后自动运行 `doctor`，失败时尝试恢复旧文件。点节点行进入 **任务历史 → 只看采集器升级** 查看版本变化和回滚结果。**自动升级默认关闭**，管理员开启后，仅对已启用定时扫描、定时扫描成功且在线的旧版节点生效。详见[升级与回滚](doc/deployment.md#升级与回滚)。

**普通账号从 v0.1.5 及更早的共享版本升级时**，Agent 将新版部署到自己的 UID 目录，原有 root 版本保留。专用目录中没有采集器时，可继续使用受保护的共享版本。root Agent 始终使用共享路径。已有的 APT 维护助手和 sudoers 规则保留。旧批次的权限命令失效时请重新提交安装或升级。

旧版说明见 [v0.1.7](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.7)、[v0.1.6](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.6)、[v0.1.5](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.5)、[v0.1.4](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.4)、[v0.1.3](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.3)、[v0.1.2](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.2)、[v0.1.1](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.1) 和 [v0.1.0](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.0)。请使用同一版本的插件、采集器和校验清单。

![v0.1.0 在 Ubuntu 和 Rocky Linux 测试环境中的只读扫描结果](doc/preview.png)

## 常见问题

**只在服务器装了插件，节点端还要做什么？** 权限检测可直接通过 Agent 完成。扫描和维护需要节点上的可执行采集器。可在管理页勾选节点并确认安装，或手动部署同次构建的二进制。节点不用安装 Komari 插件。

**为什么安装成功，自检仍报错？** 安装只核对文件和版本。`doctor` 还要发起真实查询。`BUS_UNAVAILABLE` 表示系统总线不可达，`SERVICE_UNAVAILABLE` 表示无法读取 PackageKit 的服务状态。请按[节点排障说明](doc/deployment.md#常见问题)检查节点上的服务和 Agent 权限。重新部署采集器不会补装这些服务。

**安装后会自动扫描吗？** 默认没有定时任务。在补丁管理页勾选节点，点「定时扫描 → 启用」。首轮也会等待完整间隔并错峰，需要立即盘点时请手动扫描。停用后跳过尚未下发的定时任务。正在运行的查询会继续返回结果。

## 原生插件配置

| 配置项 | 默认 | 可用范围 |
| --- | --- | --- |
| 扫描间隔 | 6 小时 | 1–168 小时 |
| 最大错峰时间 | 15 分钟 | 0–60 分钟，0 关闭 |
| 并发节点上限 | 5 台 | 1–5 台，手动与定时共用 |
| 单节点回包上限 | 4096 KiB（4 MiB） | 64–8192 KiB 的整数，仅对新建自检和扫描任务生效 |
| 采集过期时间 | 12 小时 | 1–720 小时 |
| Worker 二进制下载地址前缀 | 本项目 GitHub Releases | HTTPS 目录，留空恢复默认，仅影响新建安装和升级任务 |
| 自动升级采集器 | 关闭 | 定时扫描成功后升级符合条件的旧版节点。不会首次安装或降级 |
| 任务历史 / 操作审计 | 30 / 90 天 | 分别为 1–365 天，任务历史含升级记录 |
| 管理后台来源 | 空 | 填写完整来源，例如 `https://monitor.example.com`，不带路径或末尾斜杠 |

在 **插件设置 → Komari PatchKit → 采集器安装与升级** 修改下载前缀或自动升级开关后点「保存并重载」。默认前缀为 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。使用[自定义镜像](doc/deployment.md#配置下载镜像)时，请在前缀下的 `v0.1.8/` 目录同时提供 `patchkit-linux-amd64` 和 `privilege-helper.sh`。

数值应填整数，越界时记录告警并采用默认值。调整间隔或错峰时间会为已启用的节点重新计时。配置保存由 Komari 负责，重载后旧页面如提示 CSRF 校验失败，请刷新列表。插件使用同源请求，提交必须携带 Origin、有效的用户令牌和 JSON 请求体。Komari 1.7.0 插件请求对象不提供 Host，默认要求浏览器发送 `Sec-Fetch-Site: same-origin`。缺少该头时需配置准确的管理后台来源。反向代理应保留浏览器提交的来源和 Fetch Metadata。

## 如何解读结果

- 成功扫描按完整 PackageKit ID 去重。已安装版本按包名和架构关联，可保留多版本内核。候选版本中的 epoch 和 release 原样保留。
- 只有后端的 `PK_INFO_ENUM_SECURITY` 计入安全标记。其余显示分类未知。仓库名带 security 也不能替代该标记。此工具不判断 CVE 或主机安全性。
- 扫描按服务端接收时间判断过期。仓库元数据刷新时间没有可核实的来源时为未知。自检和扫描不主动刷新仓库，后端可能访问网络、更新缓存或获取变更日志。
- 当前重启标志来自 `/run/reboot-required`。缺少标志时显示未知。包详情的重启建议单独展示。
- 明细放不下时，采集器保留准确计数和可容纳的完整包记录，标记清单已截断。分页和筛选只覆盖收到的明细。v0.1.0 和 v0.1.1 采集器仍受 64 KiB 限制。
- 失败、跳过和超时不覆盖最后的成功快照。只有通过校验的完整零结果才会显示「本次未发现更新」。

## 开发与验证

### 构建插件和采集器

宿主机只需 CMake 3.25+ 和支持 Linux/amd64 容器构建的 Docker。在仓库根目录执行以下命令。

```sh
cmake -P cmake/Build.cmake
```

构建器使用 Alpine 3.22 x86-64 的 musl 工具链。构建时通过 [readelf 检查](cmake/CheckStatic.cmake)拒绝含有 `PT_INTERP` 或 `DT_NEEDED` 的采集器，并在 `scratch` 镜像内执行 `--version`。`dist/` 中包含插件 ZIP、Linux x86-64 采集器、[三个独立脚本](doc/deployment.md#独立脚本和日志)、`packagekit-source.tar.gz`、`release.json`、`THIRD-PARTY-NOTICES.txt` 和 `SHA256SUMS`。全静态产物的 `release.json` 中，`collector.libc` 为 `musl`，`collector.linkage` 为 `static`。

### 在 Alpine 上构建全静态版

`release` 预设面向 Alpine 3.22 x86-64 的 musl 工具链。请按 [Dockerfile](cmake/docker/Dockerfile) 安装 C 和 C++17 编译器、CMake、Ninja、GLib 开发文件及静态库、Node.js 和 npm 等构建依赖。Alpine 的静态 `libmount` 还需要 `libeconf-dev`。设置 `VCPKG_ROOT` 指向 vcpkg 根目录，使用 `-musl` 参数初始化 vcpkg。以下命令在项目根目录执行。

```sh
export VCPKG_FORCE_SYSTEM_BINARIES=1
cmake --preset release
cmake --build --preset release
ctest --preset release
cmake --build build --target release
```

生成的 `build/patchkit` 可直接执行 `--version`。CLI11 解析参数，spdlog 输出日志，nlohmann/json 序列化结果。vcpkg 管理这三个库和 `packagekit-glib2` 1.2.8。运行 `doctor` 或 `scan` 时，采集器通过系统 D-Bus 调用节点自己的 PackageKit 服务和发行版后端。

构建产物 `packagekit-source.tar.gz` 是未经修改的 PackageKit 1.2.8 上游源码。需要重新链接时，使用同一版本的[采集器源码](src/collector/)和 [vcpkg 端口](cmake/ports/packagekit-glib2/)，按上述命令构建。端口固定了上游源码版本和 SHA-512 校验值，只构建客户端库。

### 使用系统 GLib 做本地开发

在 Debian、Ubuntu 或 Rocky Linux 等系统上，可以单独使用 `build/dev` 目录进行开发。准备 C 和 C++17 编译器、CMake 3.25+、Ninja、Node.js 22+、npm、`pkg-config`、`glib-mkenums` 和 GLib 开发文件（`libglib2.0-dev` 或 `glib2-devel`）。将 `VCPKG_ROOT` 指向已初始化的 vcpkg。

```sh
cmake -S . -B build/dev -G Ninja -DCMAKE_TOOLCHAIN_FILE="$VCPKG_ROOT/scripts/buildsystems/vcpkg.cmake"
cmake --build build/dev
ctest --test-dir build/dev --output-on-failure
```

此方式生成的 `build/dev/patchkit` 动态链接系统 GLib，没有 `release` 打包目标。对应的插件不包含部署校验值，只能配合手动安装的采集器使用。

### 单独开发插件

使用 CMake 3.25+、Ninja、Node.js 22+ 和 npm，可在 Windows 或 Linux 上独立构建插件。插件入口 [script.ts](src/plugin/script.ts) 和 HTTP 接口 [lib/api.ts](src/plugin/lib/api.ts) 使用 TypeScript，任务引擎、协议校验、存储与管理页脚本继续使用 JavaScript。

CMake 在构建目录中运行 `npm ci`，按 [package.json](src/plugin/package.json) 和锁文件安装编译器，再根据 [tsconfig.json](src/plugin/tsconfig.json) 检查类型并生成脚本。先编译，再运行测试。

```sh
cmake --preset plugin
cmake --build --preset plugin
node --test tests/*.test.js
```

生成的脚本位于 `build/plugin/`，可上传的插件为 `dist/komari-plugin-patchkit.zip`。**单独构建的插件没有采集器校验值，不能远程安装或升级。** 可以手动部署采集器后测试查询。全静态构建会将采集器和 Privilege Helper 的 SHA-256 写入插件。远程安装或升级时，GitHub 或镜像上的两个文件必须与同次构建的产物完全一致。

各构建方式默认共用 `dist/` 下的插件 ZIP。切换到开发构建后，若要再次打包完整产物，请重新执行全静态构建并校验 `SHA256SUMS`。

### GoogleTest 与覆盖率

完整构建通过 vcpkg 的 `tests` 功能安装 GoogleTest。独立构建插件或配置 `-DBUILD_TESTING=OFF` 时无需 GoogleTest。CTest 自动发现三组用例。

- [协议测试](tests/native_test.cpp)直接核对 [JSON 文档样例](doc/protocol.md#json-文档与样例)。
- [后端测试](tests/backend_test.cpp)用链接器替换 D-Bus 和 PackageKit 请求，使用真实的 GLib 异步回调和 PackageKit 结果对象，运行时无需连接系统总线。
- [命令行测试](tests/cli_test.cpp)在独立进程中运行实际的参数解析、日志、回包与看门狗，验证超时、查询异常和输出失败。正式采集器仍在 85 秒时请求取消，90 秒时强制退出。

在仓库根目录运行以下命令，使用单独的 Alpine Debug 构建生成覆盖率报告。

```sh
cmake -DPATCHKIT_COVERAGE=ON -P cmake/Build.cmake
```

打开 `build/coverage/index.html` 查看逐行结果，或读取同目录的 `coverage.txt` 和 `summary.json`。报告统计 `src/collector/` 下的 C++ 实现文件，每次测试前清理旧计数。**行、分支、函数三项总覆盖率均须达到 90%。** 任一项低于门槛，覆盖率构建和 CI 检查都会失败。覆盖率构建不会改写 `dist/`。GitHub Actions 将通过检查的报告单独保存为 `patchkit-native-coverage`。

### 远程扫描集成测试

构建好插件和采集器后，使用 Python 3 和 Docker 运行双发行版测试。需要可用的发行版仓库和经过核验的 Komari Server / Agent 1.7.0 Linux amd64 二进制。

```sh
python tests/integration.py --server /path/to/komari-linux-amd64 --agent /path/to/komari-agent-linux-amd64
```

脚本创建一次性测试实例和隔离的节点容器，使用原生上传、配置、启用和 Agent 任务接口。安装测试用本地构建产物模拟 GitHub 和镜像下载，核对切换前缀后的实际请求地址、安装结果和校验失败时原文件是否保留。查询测试覆盖系统总线不可达、PackageKit 服务不可用，以及 v0.1.0 参考实现、本地原生采集器和远程回包的对照。

升级测试模拟旧版的 `--version`，临时隔离容器内的系统总线，检查新版自检失败时能否恢复旧文件，再恢复总线验证升级成功。通过 Agent 回放 1,000 条合成记录，核对调低上限后的超限处理和历史分页。

权限测试覆盖 Ubuntu 和 Rocky Linux 的 root 警告，另用两个未安装采集器的 Ubuntu 节点验证远程执行已禁用、普通用户缺少 sudo 和只授权 `apt update` 的情况。测试还会执行插件生成的目录授权命令，检查普通账号能否由插件部署和运行专用采集器，并核对原 sudo 策略。测试不挂载宿主机目录或总线，结束时移除测试容器与网络。参见[验收记录](doc/acceptance.md)和[内部接口](doc/protocol.md)。

运行以下命令可单独验证 Privilege Helper 的只读检查、重复授权、目录隔离和错误日志。测试容器使用 Ubuntu 24.04 和 Rocky Linux 9 镜像，运行期间禁用网络。

```sh
python -B tests/privilege_helper.py
```

### APT 维护集成测试

完成全静态构建后，在有 Python 3、Node.js 和 Docker 的环境运行以下命令。首次构建 Ubuntu 测试镜像需要联网。测试使用隔离网络中的一次性容器、本地软件源和合成软件包，核对真实的 sudo 授权和撤销、全量和单包升级及防降级行为。

```sh
python -B tests/apt_maintenance.py
```

### 目录说明

- [协作指南](AGENTS.md) 按任务指向对应模块。[技能索引](.agents/README.md) 说明如何使用仓库内的 `$komari-patchkit-develop` 开发技能。
- [src/plugin/](src/plugin/) 包含插件源码、清单和管理页。Komari 加载生成的 JavaScript，入口注册路由、调度与卸载回调。
- [src/collector/](src/collector/) 包含原生 C++ 采集器的命令行入口、PackageKit 查询和 `PATCHKIT/2` 协议实现。
- [cmake/](cmake/) 包含构建脚本、Docker 构建环境与 [vcpkg 端口](cmake/ports/)。
- [doc/](doc/) 包含[协议与 JSON 样例索引](doc/protocol.md#json-文档与样例)、[JSON Schema](doc/result.schema.json)、[回包样例](doc/examples/)、部署和验收记录。
- [scripts/](scripts/) 包含 Agent 部署模板、[Privilege Helper](scripts/privilege-helper.sh)、权限检测、APT 授权脚本和维护助手。CMake 生成可分发的脚本。仓库中的 [check.sh](scripts/check.sh) 另用于检查节点安装路径及权限，并以当前用户执行自检。

## 自动构建与发布

[GitHub Actions](.github/workflows/ci-release.yml) 在推送到 main、提交 PR 和手动触发时构建并测试，产物保留 14 天。推送 `v主版本.次版本.修订号` 标签时还会校验版本、上传经过测试的原始产物并创建 GitHub Release。只有发布任务有仓库写入权限。

CMake 从 [vcpkg.json](vcpkg.json) 的 `version-semver` 读取版本，并与[插件清单](src/plugin/komari-plugin.json)核对。发版前同步协议校验、样例与 [Release 说明](doc/RELEASE.md) 中的版本，更新本文的发布状态和下载入口。先确认 main 的检查通过，再对该提交创建并推送同版本标签。工作流会拒绝版本不符、标签指向已变化或同名 Release 已存在的发布。
