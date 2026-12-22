## Komari PatchKit v0.1.5 · 待重启服务、单行配置命令和权限日志

**勾选节点并点击「检查更新」**，即可在节点详情查看待重启的服务名。节点清单支持按「有待重启服务」筛选，历史记录保留每次扫描的结果。定时扫描也会刷新清单。检测使用 needrestart 或 DNF 的 needs-restarting，权限受限、缺少工具、超时和截断都有提示。详见[查看待重启服务](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.5/doc/deployment.md#查看待重启服务)。检测不会重启服务。

本版在 GitHub Release 和完整插件 ZIP 的 `scripts/` 目录中提供三个独立脚本。管理员可以先在节点上检查 Agent 的权限，再按需安装采集器或配置 APT 授权。

| 下载 | 执行身份 | 用途 |
| --- | --- | --- |
| [patchkit-permissions.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-permissions.sh) | Agent 实际运行账号 | 检查执行身份、sudo 和 APT 权限，无需预装采集器 |
| [patchkit-worker-setup.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-worker-setup.sh) | 节点管理员 | 安装、升级采集器，或离线修复摘要一致的同版文件 |
| [patchkit-apt-policy.sh](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-apt-policy.sh) | 节点管理员 | 安装维护助手，按账号、按操作授予或撤销权限 |

### 安装或升级

1. **先更新服务端插件。** 备份数据后，用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/SHA256SUMS) 校验 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/komari-plugin-patchkit.zip)，在 Komari 后台「插件管理」上传并启用。新版兼容旧回包与快照，旧插件无法解析 v0.1.5 采集器回包。
2. **再更新节点。** 首次使用点「安装采集器」。已有 v0.1.1 至 v0.1.4 时，点「检测版本 → 待升级 → 升级采集器」。通过页面执行 APT 维护时，插件与采集器须同版。
3. **Agent 无需提权。** 出现蓝色「待配置采集器」时，点「查看结果 → 复制配置命令」，由管理员在对应节点的 SSH 终端执行一行命令。默认使用 `curl` 下载本版配置脚本，核对 SHA-256 后才执行。也可以使用已下载的本地脚本。旧命令已失效时请重新提交批次。完成后返回页面检测版本并运行节点自检。

在 APT 节点上，部署脚本将授权管理脚本写入 `/opt/komari/patchkit/scripts/apt-policy-v0.1.5.sh`。维护助手的路径不变，已有授权继续有效。采集器安装与升级不会修改 sudoers，也不会升级系统软件包。

### 在终端使用脚本

下载所需脚本与同版校验清单，核对文件后再执行。以下示例在 Agent 实际运行账号下检查权限。

```sh
grep '  patchkit-permissions[.]sh$' SHA256SUMS | sha256sum -c - &&
    sh ./patchkit-permissions.sh
```

管理员校验其余脚本后，可在文件所在目录按需执行。

| 操作 | 示例命令 |
| --- | --- |
| 首次安装或重装同版 | `sudo /bin/sh ./patchkit-worker-setup.sh` |
| 从 v0.1.4 升级 | `sudo /bin/sh ./patchkit-worker-setup.sh --from 0.1.4` |
| 仅授权刷新 APT 索引，需将 `komari-agent` 换成实际账号 | `sudo /bin/sh ./patchkit-apt-policy.sh komari-agent grant update` |

终端的标准错误按步骤显示 `[PatchKit][INFO][步骤]` 和 `[PatchKit][ERROR][错误码]`。失败时返回非零退出码并说明原因。标准输出保留结果或完成摘要，Agent 远程回包仍为单行。详见[校验、运行和保存日志](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.5/doc/deployment.md#独立脚本和日志)。

节点需为 Linux x86-64。查询更新需要 D-Bus 和 PackageKit 服务。通过脚本部署 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.5/patchkit-linux-amd64) 时需提供 `curl`、GNU `coreutils` 和 `flock`。使用[自定义镜像](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.5/doc/deployment.md#配置下载镜像)时，在 `v0.1.5/` 目录同步 `patchkit-linux-amd64` 和 `patchkit-worker-setup.sh`。只读查询无需[授予 APT 权限](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.5/doc/deployment.md#配置和撤销-apt-授权)。

发布附件还包含 `release.json`、`THIRD-PARTY-NOTICES.txt` 和未经修改的 PackageKit 1.2.8 源码 `packagekit-source.tar.gz`，可配合本版源码[重新构建采集器](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.5/README.md#开发与验证)。
