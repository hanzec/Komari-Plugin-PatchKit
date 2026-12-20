# Komari PatchKit 0.1.0

Komari 管理员可用原版 Agent 盘点 Linux 节点的软件包更新，查看安全标记、重启提示、历史快照和失败原因。只提供 `doctor` 和 `scan`，没有预演、安装、重启或强制刷新入口。无需维护 Komari 分支、独立数据库或常驻 Python 服务。

![Ubuntu 和 Rocky Linux 在测试环境中的只读扫描结果](tests/preview.png)

## 快速开始

1. 从 [GitHub Releases](https://github.com/hanzec/Komari-Plugin-PatchKit/releases) 下载 `komari-plugin-patchkit.zip`、采集器和 `SHA256SUMS`。GitHub 自动生成的源码压缩包不能作为插件上传。
2. 按[节点部署说明](deploy/README.md)将 Linux x86-64 单文件采集器 `patchkit-linux-amd64` 安装为 `/opt/komari-patchkit/patchkit`，赋予执行权限，使用 Agent 的实际身份自检。也可选择系统 Python 兼容包 `patchkit.pyz`。
3. 在 Komari 后台「插件管理」上传 **komari-plugin-patchkit.zip**，审阅权限后启用。不要解压后再包一层目录。
4. 进入 **插件设置 → Komari PatchKit**（`/admin/plugins/config?short=patchkit`）。原生表单提供扫描策略、数据保留和来源设置。点「保存并重载」应用修改。通过表单上方的 **打开补丁管理** 或「插件功能 → 补丁管理」进入管理页。
5. 勾选一台测试机，点「节点自检」。成功后再勾选目标节点，点「检查更新」。点节点行查看软件包、自检能力、任务历史。列表刷新不会触发扫描。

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
- 只有后端的 `InfoEnum.SECURITY` 计入安全标记。其余显示分类未知。仓库名带 security 也不能替代该标记。此工具不判断 CVE 或主机安全性。
- 扫描按服务端接收时间判断过期。仓库元数据刷新时间没有可核实的来源时为未知。采集器不主动刷新仓库，后端可能访问网络、更新缓存或获取变更日志。
- 当前重启标志来自 `/run/reboot-required`。缺少标志时显示未知。包详情的重启建议单独展示。
- 失败、跳过和超时不覆盖最后的成功快照。输出超过 64 KiB 时保留准确计数和可容纳的完整包记录，分页和筛选只覆盖这些明细。只有通过校验的完整零结果才会显示「本次未发现更新」。

## 开发与验证

```sh
python -B -m unittest discover -s tests -v
node --test tests/plugin.test.js tests/protocol.test.js
python tools/build.py
```

单元测试需要 Python 3.9+ 和 Node.js 20+，无需安装 npm 依赖。完整构建需要 Docker BuildKit 和 Linux/amd64 运行环境。构建器使用 Rocky Linux 9 和 PyInstaller 打包单文件采集器。仅生成插件和兼容版时可执行 `python tools/build.py --portable-only`，无需 Docker。产物和本轮校验清单位于 `dist/`。

双发行版测试需要本机 Docker、可用的发行版仓库和经过核验的 Komari Server / Agent 1.7.0 Linux amd64 二进制。

```sh
python tests/integration.py --server /path/to/komari-linux-amd64 --agent /path/to/komari-agent-linux-amd64
```

脚本创建一次性测试实例和两个独立容器，使用原生上传、配置、启用和 Agent 任务接口。它会在测试容器内安装依赖，不挂载宿主机目录或总线，结束时移除测试容器与网络。参见[验收记录](tests/acceptance.md)和[内部接口](contracts/README.md)。

- `plugin/` 是原生插件源目录。入口注册路由、调度与卸载回调。仅使用普通 JavaScript 和 Komari 提供的模块。
- `collector/` 是 PyInstaller 和 Python zipapp 共用的源目录。两种方式都依赖节点自己的 PackageKit、系统 GI 运行库和 D-Bus。
- `contracts/` 包含 PATCHKIT/1 的 JSON Schema 和成功、失败样例。
- `deploy/` 包含节点检查、安装、备份和卸载说明。

## 自动构建与发布

[GitHub Actions](.github/workflows/ci-release.yml) 在推送到 main、提交 PR 和手动触发时构建并测试，产物保留 14 天。推送 `v主版本.次版本.修订号` 标签时还会校验版本、上传经过测试的原始产物并创建 GitHub Release。只有发布任务有仓库写入权限。

发版前同步清单、采集器、协议校验、样例与 [Release 说明](RELEASE.md) 中的版本。先确认 main 的检查通过，再对该提交创建并推送同版本标签。工作流会拒绝版本不符、标签指向已变化或同名 Release 已存在的发布。
