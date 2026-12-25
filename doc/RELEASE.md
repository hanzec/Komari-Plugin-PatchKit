## Komari PatchKit v0.1.11

本版对管理页进行了全面重构与体验精简，使其与 Komari 后台管理页（`@radix-ui/themes` 设计体系）保持视觉和交互一致，同时修复了亮暗主题脱节、嵌入边距重复与多项界面细节问题。

- **Komari 后台同源主题与视觉对齐**：整体采用 Radix Themes（默认 Iris + Slate 色阶）重塑页头、概览筛选卡、浅主题色表头、无硬边框柔和徽标、提示框与详情抽屉；同源嵌入 Komari 后台时实时监听并同步宿主的浅色/深色模式与全部 26 种主题色切换，消除 iframe 双重外边距，与原生后台页面无缝贴合。
- **主列表精简与按需批量操作栏**：移除主列表常驻的采集器版本信息栏；对齐 Komari「节点列表」交互，未勾选节点时默认隐藏批量操作栏，仅展示概览卡片、单行搜索筛选栏与节点表格；勾选节点后按需在筛选栏与表格之间浮现批量操作栏（`检查更新`、`节点自检`、`定时扫描`）。
- **节点详情抽屉快捷操作与返回衔接**：点开单台节点详情抽屉可直接执行单节点「检查更新」「节点自检」与摘要栏右上角的「定时扫描」，同时保留「检测版本」「安装采集器」「升级采集器」；从节点详情进入安装/升级或定时扫描确认页后点击「取消」直接退回该节点的详情抽屉。
- **交互、跨平台与无障碍修复**：为 `PERMISSION_REQUIRED` / `SUDO_MISSING` 的 root 部署引导命令增加一键复制按钮；补齐抽屉 Tab 面板的 `role="tabpanel"` 关联、左右方向键切换与关闭抽屉后的行焦点恢复；修复移动端按钮网格空列、Windows 深色模式下拉菜单选项可读性，并增加 `prefers-reduced-motion` 动效降级。
- **其余保留**：默认定时扫描、扫描失败自动诊断、采集器版本回报与自动升级、PackageKit `InfoEnum` 分类依据以及 `patchkit-agent deploy` root 维护 hooks 流程保持不变。

### 安装

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.11/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.11/SHA256SUMS)，核对 SHA-256 后在 Komari「插件管理」上传并启用。
2. 节点为 Linux x86-64，提供 `curl`、GNU `coreutils`、`sha256sum`、`mktemp` 和系统 D-Bus / PackageKit；Agent 允许远程任务，运行 Agent 的账号可写 `/opt/komari`。
3. 在补丁管理页点开节点行，在详情操作栏中点「安装采集器」。安装成功后节点自动加入默认定时扫描；已部署旧版采集器且开启自动升级的节点会在后续定时扫描后自动升级到 `v0.1.11`。
4. 需要刷新索引或升级软件包时，按面板提示由节点管理员以 root 执行 `/usr/bin/sudo /opt/komari/patchkit-agent deploy` 安装对应 hooks。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.11/doc/deployment.md)。

### 发布附件

- [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.11/komari-plugin-patchkit.zip)
- [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.11/patchkit-linux-amd64)
- `packagekit-source.tar.gz`：未经修改的 PackageKit 1.2.8 上游源码，用于按 [采集器源码](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.11/src/collector/) 重新链接
- `release.json`、`THIRD-PARTY-NOTICES.txt`、`SHA256SUMS`
