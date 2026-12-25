## Komari PatchKit v0.1.12

本版修复 v0.1.10/v0.1.11 中默认定时扫描、自动升级与「分类依据」显示未生效的问题，并保留 v0.1.11 的 Komari 后台风格界面。

- **所有机器默认定时扫描**：不再要求先确认采集器版本或已有历史快照。所有节点（包括升级前已存在的节点）自动加入定时扫描，无需手动启用；首轮等待完整间隔并随机错峰。尚未安装采集器的节点会按时尝试并记录启动失败，安装后即可正常扫描；仍可在「定时扫描」停用/重新启用，停用状态持久保存。
- **自动升级始终生效**：移除「自动升级采集器」开关，旧版保存的 `autoUpgradeWorker=false` 配置会被忽略，不再阻止自动升级。定时扫描返回的 `collector_version` 低于当前服务端目标、节点在线且未暂停自动重试时，自动升级到配套版本；返回当前版本不触发，高于目标不降级，不会首次安装采集器或更新 Komari Agent。
- **自动升级后刷新分类依据**：自动升级成功后会立即自动提交一次只读扫描（来源「自动检查」），由新采集器上报 PackageKit 实际 `InfoEnum` 并刷新节点快照；无需等待下一轮定时扫描。旧采集器尚未上报时，「分类依据」显示「旧采集器未上报（需重新扫描）」，不再误显示为「后端未标记」。手动安装/升级不自动发起扫描。
- **诊断与调度保留**：最近一次扫描失败且可诊断时自动运行一次 `doctor`；同一次失败只运行一次，自动自检失败不循环重试；成功扫描、手动安装/升级不额外自检。安装、升级、只读扫描和维护授权边界不变。
- **界面保留**：沿用 v0.1.11 的 Komari 后台同源主题、精简主列表、按需批量操作栏与节点详情操作；检测版本/安装/升级采集器仍在节点详情中。

### 安装

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/SHA256SUMS)，核对 SHA-256 后在 Komari「插件管理」上传并启用。
2. 节点为 Linux x86-64，提供 `curl`、GNU `coreutils`、`sha256sum`、`mktemp` 和系统 D-Bus / PackageKit；Agent 允许远程任务，运行 Agent 的账号可写 `/opt/komari`。
3. 升级插件后所有节点自动进入定时扫描；已部署旧版采集器的节点会在下次定时扫描成功后自动升级到 `v0.1.12` 并立即自动重新扫描，也可在节点详情中手动点「升级采集器」立即升级（手动升级后点一次「检查更新」刷新分类依据）。
4. 需要刷新索引或升级软件包时，按面板提示由节点管理员以 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 安装对应 hooks。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.12/doc/deployment.md)。

### 发布附件

- [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/komari-plugin-patchkit.zip)
- [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.12/patchkit-linux-amd64)
- `packagekit-source.tar.gz`：未经修改的 PackageKit 1.2.8 上游源码，用于按 [采集器源码](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.12/src/collector/) 重新链接
- `release.json`、`THIRD-PARTY-NOTICES.txt`、`SHA256SUMS`
