## Komari PatchKit v0.1.13

本版基于 `v0.1.12` 进一步精简管理页细节：去掉节点详情摘要中重复的采集器版本行，并将「定时扫描」从独立确认页面改为原地生效的滑块开关。

- **定时扫描改为滑块开关**：移除独立的定时扫描抽屉页面；在节点详情摘要卡片右上角提供对齐 Komari 风格的 Radix 滑块开关，点击即刻启用/停用并刷新「下次扫描 / 未启用定时扫描」，不跳转页面也不关闭抽屉。多选批量操作栏同步改为滑块开关，支持全开、半选（`mixed`）和全关状态。
- **移除节点详情中的重复信息**：节点详情摘要栏不再重复展示「采集器版本 / 已匹配 / 目标版本 / 最近检测」行，相关状态统一以列表「采集器版本」列、安装/升级弹窗与任务历史为准。
- **保留 v0.1.12 全部行为**：所有机器（含旧快照/无版本记录节点）默认加入定时扫描、自动升级始终生效（忽略旧 `autoUpgradeWorker=false`）、自动升级成功后立即自动重扫刷新 PackageKit `InfoEnum` 分类依据，以及扫描失败自动诊断一次均保持不变。

### 安装

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.13/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.13/SHA256SUMS)，核对 SHA-256 后在 Komari「插件管理」上传并启用。
2. 节点为 Linux x86-64，提供 `curl`、GNU `coreutils`、`sha256sum`、`mktemp` 和系统 D-Bus / PackageKit；Agent 允许远程任务，运行 Agent 的账号可写 `/opt/komari`。
3. 升级插件后所有节点自动进入定时扫描；已部署旧版采集器的节点会在下次定时扫描成功后自动升级到 `v0.1.13` 并立即自动重新扫描，也可在节点详情中手动点「升级采集器」立即升级（手动升级后点一次「检查更新」刷新分类依据）。
4. 需要刷新索引或升级软件包时，按面板提示由节点管理员以 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 安装对应 hooks。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.13/doc/deployment.md)。

### 发布附件

- [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.13/komari-plugin-patchkit.zip)
- [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.13/patchkit-linux-amd64)
- `packagekit-source.tar.gz`：未经修改的 PackageKit 1.2.8 上游源码，用于按 [采集器源码](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.13/src/collector/) 重新链接
- `release.json`、`THIRD-PARTY-NOTICES.txt`、`SHA256SUMS`
