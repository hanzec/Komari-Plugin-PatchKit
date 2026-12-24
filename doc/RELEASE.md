## Komari PatchKit v0.1.10

本版把日常运维进一步自动化：默认定时扫描、失败后自动诊断、采集器版本回报与自动升级，并把检测/安装/升级操作放进节点详情；同时补全软件包“分类依据”并放宽管理后台来源的留空行为。

- **默认定时扫描**：已确认采集器版本（成功检测版本、自检、扫描或部署）的节点自动加入定时扫描，无需逐台启用。首轮等待完整间隔并随机错峰；可在「定时扫描」中停用，停用状态持久保存，也可重新启用。尚未确认版本的节点在安装或检测后自动加入。
- **扫描失败自动诊断**：最近一次扫描失败且错误可由自检进一步定位时，自动为该节点运行一次 `doctor` 收集 PackageKit 服务、系统总线和权限原因，任务历史来源显示「自动检查」。同一次失败只运行一次，自动自检失败不会循环重试；成功扫描、安装和升级不额外自检；节点离线时恢复后补齐一次。
- **版本回报与自动升级**：定时扫描成功回包中的 `collector_version` 会记录为当前采集器版本；若与当前服务端目标版本不同且低于目标、节点在线并仍在定时列表中，则自动创建升级批次。自动升级默认开启，可在插件设置中关闭；返回当前版本不触发，高于目标不降级，不会首次安装或更新 Komari Agent。升级失败、超时或状态不明时暂停同一目标的自动重试，可在节点详情手动升级。
- **节点详情操作**：检测版本、安装采集器、升级采集器移到点开节点行后的详情区（工具栏只保留定时扫描、节点自检、检查更新）；主页面仅保留「待升级」筛选。
- **分类依据**：采集器上报 PackageKit `InfoEnum` 实际值（`security`、`important`、`critical`、`bugfix`、`enhancement`、`normal`、`low`、`unknown`），节点详情的「分类依据」逐包展示；只有 `PK_INFO_ENUM_SECURITY` 计入安全标记，其余归类未知但保留实际依据。旧紧凑帧缺少 `evidence` 时仍兼容。
- **管理后台来源**：留空时自动使用浏览器提交的 `Origin` 作为站点 URL 校验，不再要求 `Sec-Fetch-Site: same-origin`；显式填写时仍严格匹配。始终校验 `Origin` 格式、CSRF 令牌与 JSON 请求体，存在 `Referer` 时须同源，存在 `Sec-Fetch-Site` 时仍拒绝非 `same-origin`。
- **其余保留**：`patchkit-agent deploy` 由 root 按需安装 APT/DNF 维护 hooks 与 sudo 规则；采集器安装、升级和只读扫描不提示提权；不自动回滚。

### 安装

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.10/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.10/SHA256SUMS)，核对 SHA-256 后在 Komari「插件管理」上传并启用。
2. 节点为 Linux x86-64，提供 `curl`、GNU `coreutils`、`sha256sum`、`mktemp` 和系统 D-Bus / PackageKit；Agent 允许远程任务，运行 Agent 的账号可写 `/opt/komari`。
3. 在补丁管理页点开节点行，在详情中的采集器操作里点「安装采集器」。安装成功后节点自动加入默认定时扫描；后续定时扫描返回较低采集器版本时会自动升级。
4. 需要刷新索引或升级软件包时，按面板提示由节点管理员以 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 安装对应 hooks。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.10/doc/deployment.md)。

### 发布附件

- [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.10/komari-plugin-patchkit.zip)
- [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.10/patchkit-linux-amd64)
- `packagekit-source.tar.gz`：未经修改的 PackageKit 1.2.8 上游源码，用于按 [采集器源码](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.10/src/collector/) 重新链接
- `release.json`、`THIRD-PARTY-NOTICES.txt`、`SHA256SUMS`
