## Komari PatchKit v0.1.7 · 自动刷新与部署日志

本版修复补丁管理页状态刷新和安装失败排查问题，并移除页面底色。

- **状态自动刷新**：任务运行期间约每 2 秒、空闲时每 5 秒刷新列表；窗口重新聚焦或网络恢复时立即刷新。节点详情、批次结果和日志同步更新，请求超过 15 秒会中止并自动重试。
- **部署失败日志**：安装或升级失败时，Agent 回包在结果帧后附带最多 12 行有界诊断，包含失败步骤、curl 退出码与错误、SHA-256 差异、版本探测、自检和回滚结果。页面在「查看结果」和节点详情中直接展示部署日志，并随批次记录保存。
- **页面外观**：补丁管理页使用透明页面背景，沿用 Komari 管理后台的底色。
- **兼容性**：旧版在途批次、无日志的失败回包和 v0.1.2 至 v0.1.6 采集器回包继续可用。插件与采集器版本均为 v0.1.7。

| Agent 身份 | 节点目录 | 权限 |
| --- | --- | --- |
| 普通账号 | `/opt/komari/patchkit/agents/<UID>/` | 本账号专用，目录模式 `0700` |
| root | `/opt/komari/patchkit/` | 共享目录归 root 所有，root Agent 只使用该目录中的采集器 |

### 安装或从旧版升级

1. **先更新服务端插件。** 备份数据，使用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/SHA256SUMS) 校验 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/komari-plugin-patchkit.zip)，在 Komari「插件管理」上传并启用。使用镜像时，先在 `v0.1.7/` 下同步 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/patchkit-linux-amd64) 和 [privilege-helper.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/privilege-helper.sh)。
2. **再部署采集器。** 新节点选「安装采集器」。已有旧版时选「检测版本 → 待升级 → 升级采集器」。普通账号从共享版本升级会保留原文件。新版自检失败时尝试回退。旧版快照和查询回包仍可读取，页面 APT 维护要求插件与采集器同版。
3. **仅在出现「目录待授权」时**，点「查看结果 → 复制授权命令」。管理员核对 Agent UID，在节点的 root SSH 终端执行一行命令。命令会下载权限助手或复制本地文件，核对 SHA-256 后才运行目录授权。看到 `[INFO][COMPLETE]` 后，回到插件点「重试安装」或「重试升级」并确认。安装成功后运行「节点自检 → 检查更新」。

### 独立脚本

- [Privilege Helper](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/privilege-helper.sh) 取代 v0.1.5 的采集器配置脚本。`check [UID]` 只读检查环境，`grant UID` 准备专用目录并设置权限。脚本不下载、不安装、不执行采集器，不修改 sudoers。请勿沿用旧批次的安装命令。
- [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/patchkit-permissions.sh) 用于检查 Agent 身份和 APT 授权，可在部署采集器前运行。
- [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.7/patchkit-apt-policy.sh) 由管理员单独授予或撤销 APT 权限。普通账号请使用「独立脚本」。只有 root Agent 在 APT 节点额外写入 `scripts/apt-policy-v0.1.7.sh`。既有授权继续有效，只读盘点无需授权。

节点需为 Linux x86-64，远程部署需要 `curl`、GNU `coreutils` 和 `flock`，查询更新需要 D-Bus 和 PackageKit 服务。详见[部署、权限与错误排查](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.7/doc/deployment.md)。

发布附件还包含 `release.json`、`THIRD-PARTY-NOTICES.txt` 和未经修改的 PackageKit 1.2.8 源码 `packagekit-source.tar.gz`，可配合本版源码[重新构建采集器](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.7/README.md#开发与验证)。
