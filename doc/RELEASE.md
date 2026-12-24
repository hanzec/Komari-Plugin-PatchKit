## Komari PatchKit v0.1.8 · 保留真实部署错误原因

本版修复 v0.1.7 部署失败时丢失具体原因、并把已安装节点误显示为需要重新安装的问题。

- **保留真实错误**：协议帧缺失、日志格式异常、版本或部署脚本直接输出错误时，清理并截断原始输出写入执行日志，不再替换成无原因的通用 `DEPLOY_FAILED`。
- **避免误判采集器丢失**：失败任务带有诊断日志时保留节点上次确认的采集器版本和状态；只有安装结果确实无法确认的歧义任务仍标记版本未知。
- **减少脚本误失败**：`--version` 和升级后 `doctor` 的标准错误单独捕获，不再混入 stdout 导致正常版本或自检被误判；失败时仍保留标准错误用于排查。
- **状态自动刷新**：任务运行期间约每 2 秒、空闲时每 5 秒刷新列表；窗口重新聚焦或网络恢复时立即刷新。节点详情、批次结果和日志同步更新。
- **兼容性**：旧版在途批次、无日志的失败回包和 v0.1.2 至 v0.1.7 采集器回包继续可用。插件与采集器版本均为 v0.1.8。

| Agent 身份 | 节点目录 | 权限 |
| --- | --- | --- |
| 普通账号 | `/opt/komari/patchkit/agents/<UID>/` | 本账号专用，目录模式 `0700` |
| root | `/opt/komari/patchkit/` | 共享目录归 root 所有，root Agent 只使用该目录中的采集器 |

### 安装或从旧版升级

1. **先更新服务端插件。** 备份数据，使用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/SHA256SUMS) 校验 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/komari-plugin-patchkit.zip)，在 Komari「插件管理」上传并启用。使用镜像时，先在 `v0.1.8/` 下同步 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-linux-amd64) 和 [privilege-helper.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/privilege-helper.sh)。
2. **再部署采集器。** 新节点选「安装采集器」。已有旧版时选「检测版本 → 待升级 → 升级采集器」。普通账号从共享版本升级会保留原文件。新版自检失败时尝试回退。旧版快照和查询回包仍可读取，页面 APT 维护要求插件与采集器同版。
3. **仅在出现「目录待授权」时**，点「查看结果 → 复制授权命令」。管理员核对 Agent UID，在节点的 root SSH 终端执行一行命令。命令会下载权限助手或复制本地文件，核对 SHA-256 后才运行目录授权。看到 `[INFO][COMPLETE]` 后，回到插件点「重试安装」或「重试升级」并确认。安装成功后运行「节点自检 → 检查更新」。

### 独立脚本

- [Privilege Helper](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/privilege-helper.sh) 取代 v0.1.5 的采集器配置脚本。`check [UID]` 只读检查环境，`grant UID` 准备专用目录并设置权限。脚本不下载、不安装、不执行采集器，不修改 sudoers。请勿沿用旧批次的安装命令。
- [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-permissions.sh) 用于检查 Agent 身份和 APT 授权，可在部署采集器前运行。
- [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.8/patchkit-apt-policy.sh) 由管理员单独授予或撤销 APT 权限。普通账号请使用「独立脚本」。只有 root Agent 在 APT 节点额外写入 `scripts/apt-policy-v0.1.8.sh`。既有授权继续有效，只读盘点无需授权。

节点需为 Linux x86-64，远程部署需要 `curl`、GNU `coreutils` 和 `flock`，查询更新需要 D-Bus 和 PackageKit 服务。详见[部署、权限与错误排查](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.8/doc/deployment.md)。

发布附件还包含 `release.json`、`THIRD-PARTY-NOTICES.txt` 和未经修改的 PackageKit 1.2.8 源码 `packagekit-source.tar.gz`，可配合本版源码[重新构建采集器](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.8/README.md#开发与验证)。
