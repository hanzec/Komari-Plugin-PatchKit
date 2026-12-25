# Komari PatchKit

Komari 管理员可用原版 Agent 安装和升级 PatchKit 采集器（Worker），盘点 Linux 节点的软件包更新，查看安全标记、重启提示、历史快照和失败原因。自检和扫描不会主动刷新仓库或安装系统补丁。管理员可单独确认 Debian / Ubuntu 的 APT 或 Rocky / RHEL 等系统的 DNF/DNF5 软件包维护。

## v0.1.12 修复默认定时扫描与自动升级

[下载 v0.1.12](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/tag/v0.1.12) · [发布说明](doc/RELEASE.md) · [节点部署与排障](doc/deployment.md)

本版修复自动升级与分类依据未生效的问题：**所有机器（包括升级前已存在的节点）默认加入定时扫描**，无需先确认采集器版本或手动启用；**自动升级始终生效**，旧版保存的自动升级关闭配置不再阻止升级；自动升级成功后会立即自动重新扫描，让新采集器上报 PackageKit 实际 InfoEnum 刷新「分类依据」。旧采集器尚未上报时，该列显示「旧采集器未上报（需重新扫描）」，不再误显示为「后端未标记」。

补丁管理页在任务运行期间每 2 秒、空闲时每 5 秒自动刷新状态，窗口恢复时立即刷新。安装或升级失败时保留真实错误原因和部署日志，不再误报采集器需要重新安装。

采集器二进制统一放在 Komari Agent 可执行文件同级的 `/opt/komari/patchkit-agent`，脚本和运行数据放在 `/opt/komari/patchkit/`。面板点击安装时，如果本地已有同版本二进制则直接跳过；没有或版本不同时，只用一条很短的命令下载、校验并原子替换二进制，不需要 root 或提权脚本。

### 只读扫描与软件包维护

只读盘点（`scan` / `doctor`）始终使用内置的 PackageKit 客户端库和节点上的系统 D-Bus，支持 APT 与 DNF/DNF5 后端，不需要 sudo、维护助手或 root。Rocky Linux、RHEL、AlmaLinux 等系统上的 `yum` 通常指向 DNF，因此扫描同样支持；传统 YUM 3 后端不支持。

主动刷新软件包索引、升级软件包是独立的可选操作。点击面板里的刷新/升级时才检查当前 Agent 是否有对应包管理器的授权：

- 没有授权时，面板给出需要 root 执行的命令：`/usr/bin/sudo /opt/komari/patchkit-agent deploy`。
- 管理员执行后，`deploy` 把 apt/dnf 维护 hooks 和运行目录安装到 `/opt/komari/patchkit/`，并写入 `/etc/sudoers.d/komari-patchkit-<账号>-apt` 或 `-dnf`，仅允许 Agent 账号通过固定 helper 执行 update/upgrade/upgrade-package。
- 安装采集器、版本检测、自检和扫描都不会提示提权，也不会安装 hooks。
- 不需要额外提权脚本；如果 Agent 本身以 root 运行，直接执行维护，无需 `deploy`。

| 节点上手动执行的命令 | 用途 |
| --- | --- |
| `patchkit-agent update` | 刷新 APT 索引或 DNF 元数据 |
| `patchkit-agent upgrade` | 升级全部符合条件的已安装包 |
| `patchkit-agent update <包名>` | 仅升级指定的已安装包 |
| `patchkit-agent status` | 查看当前或最近一次维护进度 |

**在页面确认或在终端执行升级命令后，包管理器不再提示确认**，可能影响运行中的服务。维护操作只调用对应发行版的包管理器；请先阅读[软件包维护说明](doc/deployment.md#软件包维护apt--dnf)。

## 安装 v0.1.12

**先更新服务端插件，再更新采集器。** 插件可检测采集器版本、运行自检和只读扫描。软件包维护需要采集器与插件版本一致。Linux x86-64 采集器静态链接 musl 和 PackageKit 客户端。查询更新仍需系统 D-Bus、PackageKit 服务和发行版后端。

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/SHA256SUMS)，核对插件的 SHA-256。已有部署请先暂停定时扫描并备份插件数据和旧采集器。
2. 在 Komari 后台「插件管理」上传插件 ZIP，审阅权限后启用。节点需允许远程任务，提供 `curl`、GNU `coreutils` 和 `mktemp`，并能访问 GitHub Releases 或[自定义 HTTPS 镜像](doc/deployment.md#配置下载镜像)。离线节点可[手动部署](doc/deployment.md#手动部署)。
3. 进入 **插件设置 → Komari PatchKit → 打开补丁管理**。点开新节点行，在详情中的采集器操作里点 **安装采集器**。采集器下载到 `/opt/komari/patchkit-agent`（与 Komari Agent 的可执行文件同目录）。版本低于目标时，在对应节点详情中点 **升级采集器**。
4. 确认目标节点和下载源。安装成功后节点会自动加入默认定时扫描；需要立即盘点时可点 **检查更新**（也可手动点节点自检）。点节点行查看软件包、[待重启服务](doc/deployment.md#查看待重启服务)和任务历史；上次扫描失败时会自动运行一次节点自检查找原因。需要主动刷新索引或升级软件包时，再按[软件包维护](doc/deployment.md#软件包维护apt--dnf)的提示让 root 执行 `deploy` 安装 hooks。

### 采集器版本管理

目标版本由当前插件构建决定。**检测版本、安装采集器和升级采集器都在点开节点行后的详情中**（勾选多台节点时会浮现批量操作栏用于检查更新、节点自检与定时扫描；单节点详情抽屉内也可直接执行这些操作）。点开节点行，在操作栏中点 **检测版本** 读取 `--version`，无需 PackageKit。可在状态筛选中选择 **采集器待升级** 筛选低于目标的节点，再逐个点开节点行点 **升级采集器**，核对版本、节点和下载地址后点 **确认升级**。仅首次安装或重装同版本时使用 **安装采集器**。

安装和升级都只下载、校验并原子替换 `/opt/komari/patchkit-agent`；如果本地已经是目标版本会直接跳过下载。升级不自动运行 `doctor`，也不创建备份或自动回滚；升级后节点仍按默认定时扫描安排下一次检查，只有上次扫描失败时才会自动运行一次节点自检排查原因。点节点行进入 **任务历史 → 只看采集器升级** 查看版本变化。**自动升级始终生效**：定时扫描成功回包中的 `collector_version` 就是当前采集器版本，若与当前服务端目标版本不同且低于目标、节点在线，将自动升级到配套版本；高于目标不降级，升级失败或状态不明会暂停同版本自动重试，可在节点详情中手动升级。自动升级成功后会立即自动重新扫描一次，刷新采集器版本与软件包「分类依据」；手动安装/升级不自动发起扫描。详见[升级](doc/deployment.md#升级)。

所有账号统一使用 `/opt/komari/patchkit-agent`；二进制归运行 Agent 的账号所有。`/opt/komari/patchkit/` 下的 hooks、状态数据由 root 执行 `deploy` 时创建；

请使用同一版本的插件、采集器和校验清单。

![在 Ubuntu 和 Rocky Linux 测试环境中的只读扫描结果](doc/preview.png)

## 常见问题

**只在服务器装了插件，节点端还要做什么？** 扫描需要节点上的可执行采集器。可在管理页勾选节点并确认安装，或手动部署同次构建的二进制到 `/opt/komari/patchkit-agent`。节点不用安装 Komari 插件。主动刷新/升级软件包时，再按面板提示由 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 安装维护 hooks。

**为什么安装成功，自检仍报错？** 安装只核对文件和版本。`doctor` 还要发起真实查询。`BUS_UNAVAILABLE` 表示系统总线不可达，`SERVICE_UNAVAILABLE` 表示无法读取 PackageKit 的服务状态。请按[节点排障说明](doc/deployment.md#常见问题)检查节点上的服务和 Agent 权限。重新部署采集器不会补装这些服务。

**安装后会自动扫描吗？** 会。定时扫描默认对**所有机器（包括升级前已存在的节点）**开启，无需先确认采集器版本或手动启用；首轮会等待一个完整间隔并错峰，需要立即盘点时请手动点击「检查更新」。可在「定时扫描」中停用所选节点，停用状态会在重载后保留，也可再次启用；停用后跳过尚未下发的定时任务，正在运行的查询会继续返回结果。

**扫描失败后怎么办？** 不需要手动触发自检，也不需要手动点「检查更新」。上次扫描失败（采集器返回可诊断的错误）时，插件会自动运行一次节点自检 `doctor` 收集具体原因（例如系统 D-Bus、PackageKit 服务或查询权限问题）；同一次失败只运行一次，自动自检本身失败也不会循环重试，成功扫描不会额外执行自检。`START_FAILED`、`REMOTE_DISABLED`、`TIMEOUT`、协议/任务错配或输出超限等已能直接定位的失败不会重复自检；节点离线时会在恢复在线后再补齐这一次诊断。仍可在「节点自检」中手动执行检查。

**采集器会自动升级吗？** 会。自动升级始终生效，无需开启开关；旧版本保存的自动升级关闭配置会被忽略。定时扫描成功回包中的 `collector_version` 就是当前采集器版本，若与当前服务端目标不同且低于目标、节点在线，插件会自动升级到配套版本。返回当前版本不触发，高于目标不降级，不会首次安装采集器或更新 Komari Agent。升级失败、超时或状态不明后暂停同一目标的自动重试，可在节点详情中点 **升级采集器** 手动重试。自动升级成功后会自动重新扫描一次，刷新分类依据。

## 原生插件配置

| 配置项 | 默认 | 可用范围 |
| --- | --- | --- |
| 扫描间隔 | 6 小时 | 1–168 小时 |
| 最大错峰时间 | 15 分钟 | 0–60 分钟，0 关闭 |
| 并发节点上限 | 5 台 | 1–5 台，手动与定时共用 |
| 单节点回包上限 | 4096 KiB（4 MiB） | 64–8192 KiB 的整数，仅对新建自检和扫描任务生效 |
| 采集过期时间 | 12 小时 | 1–720 小时 |
| Worker 二进制下载地址前缀 | 本项目 GitHub Releases | HTTPS 目录，留空恢复默认，仅影响新建安装和升级任务 |
| 任务历史 / 操作审计 | 30 / 90 天 | 分别为 1–365 天，任务历史含升级记录 |
| 管理后台来源 | 空 | 填写完整来源，例如 `https://monitor.example.com`，不带路径或末尾斜杠；留空时自动使用浏览器提交的站点 URL（Origin）校验 |

在 **插件设置 → Komari PatchKit → 采集器安装与升级** 修改下载前缀后点「保存并重载」。默认前缀为 `https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download`。使用[自定义镜像](doc/deployment.md#配置下载镜像)时，请在前缀下的 `v0.1.12/` 目录提供 `patchkit-linux-amd64`。

数值应填整数，越界时记录告警并采用默认值。调整间隔或错峰时间会为已启用定时扫描的节点重新计时。配置保存由 Komari 负责，重载后旧页面如提示 CSRF 校验失败，请刷新列表。插件使用同源请求，提交必须携带有效的浏览器 Origin、用户令牌和 JSON 请求体。Komari 1.7.0 插件请求对象不提供 Host；管理后台来源留空时自动使用浏览器提交的 Origin 作为站点 URL 校验（不再要求 `Sec-Fetch-Site: same-origin`，但该头存在时仍拒绝非 same-origin，Referer 存在时必须与 Origin 同源）。显式填写来源后按该来源严格匹配。反向代理应保留浏览器提交的 Origin、Referer 和 Fetch Metadata。

## 如何解读结果

- 成功扫描按完整 PackageKit ID 去重。已安装版本按包名和架构关联，可保留多版本内核。候选版本中的 epoch 和 release 原样保留。
- **分类依据来自 PackageKit 返回的 `InfoEnum` 实际值**，例如 `security`、`important`、`critical`、`bugfix`、`enhancement`、`normal`、`low`、`unknown`，节点详情「分类依据」列逐包展示 `PackageKit InfoEnum: <值>`。只有 `PK_INFO_ENUM_SECURITY` 计入安全标记；其余分类未知，但会显示实际 InfoEnum 以便判断原因。仓库名带 security 也不能替代该标记。旧采集器的回包不含 InfoEnum 依据，更新前的旧快照会显示「旧采集器未上报（需重新扫描）」；自动升级成功或手动重新扫描后即显示实际值。此工具不判断 CVE 或主机安全性。
- 扫描按服务端接收时间判断过期。仓库元数据刷新时间没有可核实的来源时为未知。自检和扫描不主动刷新仓库，后端可能访问网络、更新缓存或获取变更日志。
- 当前重启标志来自 `/run/reboot-required`。缺少标志时显示未知。包详情的重启建议单独展示。
- 明细放不下时，采集器保留准确计数和可容纳的完整包记录，标记清单已截断。分页和筛选只覆盖收到的明细。
- 失败、跳过和超时不覆盖最后的成功快照。只有通过校验的完整零结果才会显示「本次未发现更新」。

## 开发与验证

### 构建插件和采集器

宿主机只需 CMake 3.25+ 和支持 Linux/amd64 容器构建的 Docker。在仓库根目录执行以下命令。

```sh
cmake -P cmake/Build.cmake
```

构建器使用 Alpine 3.22 x86-64 的 musl 工具链。构建时通过 [readelf 检查](cmake/CheckStatic.cmake)拒绝含有 `PT_INTERP` 或 `DT_NEEDED` 的采集器，并在 `scratch` 镜像内执行 `--version`。`dist/` 中包含插件 ZIP、Linux x86-64 采集器、`packagekit-source.tar.gz`、`release.json`、`THIRD-PARTY-NOTICES.txt` 和 `SHA256SUMS`。全静态产物的 `release.json` 中，`collector.libc` 为 `musl`，`collector.linkage` 为 `static`。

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

生成的脚本位于 `build/plugin/`，可上传的插件为 `dist/komari-plugin-patchkit.zip`。**单独构建的插件没有采集器校验值，不能远程安装或升级。** 可以手动部署采集器后测试查询。全静态构建会将采集器的 SHA-256 写入插件。远程安装或升级时，GitHub 或镜像上的文件必须与同次构建的产物完全一致。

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

脚本创建一次性测试实例和隔离的节点容器，使用原生上传、配置、启用和 Agent 任务接口。安装测试用本地构建产物模拟 GitHub 和镜像下载，核对切换前缀后的实际请求地址、安装结果和校验失败时原文件是否保留。查询测试覆盖系统总线不可达、PackageKit 服务不可用，以及本地原生采集器和远程回包的对照。

升级测试模拟低于目标的版本号，检查下载或校验失败时旧文件保持不变，恢复后验证升级成功。通过 Agent 回放 1,000 条合成记录，核对调低上限后的超限处理和历史分页。

测试覆盖 Ubuntu 和 Rocky Linux 的短下载安装/升级，普通账号在可写 Agent 目录中的安装，校验失败时旧二进制保留，以及维护时缺少 sudo 规则返回 `PERMISSION_REQUIRED`、root 执行 `patchkit-agent deploy` 后成功执行 APT 维护的流程。测试不挂载宿主机目录或总线，结束时移除测试容器与网络。参见[验收记录](doc/acceptance.md)和[内部接口](doc/protocol.md)。

### 软件包维护集成测试

完成全静态构建后，在有 Python 3、Node.js 和 Docker 的环境运行以下命令。首次构建 Ubuntu 测试镜像需要联网。测试使用隔离网络中的一次性容器、本地软件源和合成软件包，核对 APT/DNF 维护 hooks、sudo 授权范围、刷新索引、全量和单包升级、状态快照与安全边界。

```sh
python -B tests/apt_maintenance.py
```

### 目录说明

- [协作指南](AGENTS.md) 按任务指向对应模块。[技能索引](.agents/README.md) 说明如何使用仓库内的 `$komari-patchkit-develop` 开发技能。
- [src/plugin/](src/plugin/) 包含插件源码、清单和管理页。Komari 加载生成的 JavaScript，入口注册路由、调度与卸载回调。
- [src/collector/](src/collector/) 包含原生 C++ 采集器的命令行入口、PackageKit 查询和 `PATCHKIT/2` 协议实现。
- [cmake/](cmake/) 包含构建脚本、Docker 构建环境与 [vcpkg 端口](cmake/ports/)。
- [doc/](doc/) 包含[协议与 JSON 样例索引](doc/protocol.md#json-文档与样例)、[JSON Schema](doc/result.schema.json)、[回包样例](doc/examples/)、部署和验收记录。
- [scripts/](scripts/) 包含最小下载安装模板、权限探针以及内嵌进二进制的 APT/DNF 维护 hooks；安装与升级只由短下载命令完成，维护权限由 root 执行 `patchkit-agent deploy` 安装。CMake 生成可分发的脚本。仓库中的 [check.sh](scripts/check.sh) 另用于检查节点安装路径及权限，并以当前用户执行自检。

## 自动构建与发布

[GitHub Actions](.github/workflows/ci-release.yml) 在推送到 main、提交 PR 和手动触发时构建并测试，产物保留 14 天。推送 `v主版本.次版本.修订号` 标签时还会校验版本、上传经过测试的原始产物并创建 GitHub Release。只有发布任务有仓库写入权限。

CMake 从 [vcpkg.json](vcpkg.json) 的 `version-semver` 读取版本，并与[插件清单](src/plugin/komari-plugin.json)核对。发版前同步协议校验、样例与 [Release 说明](doc/RELEASE.md) 中的版本，更新本文的发布状态和下载入口。先确认 main 的检查通过，再对该提交创建并推送同版本标签。工作流会拒绝版本不符、标签指向已变化或同名 Release 已存在的发布。
