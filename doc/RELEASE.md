## Komari PatchKit v0.1.4 · 普通账号的 Agent 可通过管理员命令部署采集器

**Komari Agent 无需 root 权限。** 使用普通账号的节点，在安装或升级采集器时会显示蓝色「待配置采集器」。管理员可从批次结果、节点详情或任务历史复制 SSH 配置命令。

### 从 v0.1.3 升级

1. 暂停定时扫描，等待在途任务结束并备份插件数据和采集器。**先升级服务端插件，再升级节点采集器。** v0.1.4 能读取旧版回包和快照，v0.1.3 插件无法解析 v0.1.4 采集器的回包。更新插件后，旧版采集器仍可检测版本、运行自检和只读扫描。通过插件执行 APT 维护时，采集器须与插件版本一致。
2. 在 Komari 后台「插件管理」上传 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/komari-plugin-patchkit.zip)，上传前请用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/SHA256SUMS) 核对文件。确认权限后启用。进入「插件设置 → Komari PatchKit → 打开补丁管理」。
3. 首次部署或同版重装点 **安装采集器**。已安装 v0.1.1 至 v0.1.3 的节点先点 **检测版本**，再点 **待升级 → 升级采集器**。若之前因普通账号收到 `DEPLOY_PERMISSION`，请重新提交对应操作。旧记录保持不变。
4. 显示「待配置采集器」时，点 **查看结果 → 复制配置命令**。由 root 或有 sudo 权限的管理员核对目标节点、版本及下载地址，在该节点的 SSH 终端一次性粘贴完整的多行命令。
5. 终端显示 `PATCHKIT-DEPLOY/1 OK` 或 `PATCHKIT-UPGRADE/1 OK` 和摘要后，回到插件页点 **检测版本 → 节点自检**。SSH 结果不会自动回传至原批次。通过后再点「检查更新」，核对结果并按需恢复定时扫描。

### 权限和升级行为

- 普通账号的 Agent 返回「待配置采集器」时，不下载文件、不写入目录、不请求提权。插件单独统计待配置的节点，并暂停对同一目标版本的自动升级重试。
- [管理员配置命令](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#普通账号的-agent)沿用本批次的下载源、版本和 SHA-256。采集器归 `root:root` 所有，文件和专用目录权限均为 `0755`。同版重装时，已有文件与目标摘要一致即可离线修复执行权限。
- root Agent 仍可直接部署，页面保留高权限警告。安装路径所有者异常、目录可被普通账号写入或存在符号链接时，脚本仍会拒绝操作。升级后自检失败会尝试恢复旧文件，详见[升级与回滚](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#升级与回滚)。
- 部署采集器不会修改 sudoers 或升级系统软件包。只读盘点无需 APT 授权。Debian / Ubuntu 节点需要维护软件包时，可另行[配置和撤销 APT 授权](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#配置和撤销-apt-授权)。

### 下载与运行条件

请使用同一版本的插件、采集器和校验清单。GitHub 自动生成的源码压缩包不能作为插件上传。

| 文件 | 用途 |
| --- | --- |
| `komari-plugin-patchkit.zip` | 在 Komari 1.7.0 的「插件管理」上传并启用 |
| [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.4/patchkit-linux-amd64) | Linux x86-64 全静态采集器，安装或升级时由节点下载 |
| `packagekit-source.tar.gz` | 未经修改的 PackageKit 1.2.8 上游源码，可配合本版本的 `src/collector/` 与 `cmake/ports/` 重新链接采集器 |
| `SHA256SUMS` | 发布文件校验清单 |
| `release.json`、`THIRD-PARTY-NOTICES.txt` | 协议、版本和第三方组件说明 |

远程安装和升级要求 Agent 允许远程任务。节点需提供 `curl`、GNU `coreutils` 和 `flock`，升级还要求目标目录支持硬链接。默认下载源为本次 GitHub Release，也可[配置 HTTPS 镜像](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#配置下载镜像)。镜像须提供本次发布的原始二进制文件。

远程执行禁用时，可由节点管理员[手动部署采集器](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#手动部署)。仍在使用 v0.1.0 旧路径的节点，请先[迁移到新路径](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md#4-存储升级和退出)。

查询更新需要节点提供系统 D-Bus、PackageKit 服务及发行版后端。`--version` 通过只说明采集器能够启动。自检报 `BUS_UNAVAILABLE` 时检查系统总线和 Agent 访问权限，报 `SERVICE_UNAVAILABLE` 时检查 PackageKit 安装和服务状态。

[部署与卸载说明](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/deployment.md) · [构建与重新链接](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/README.md#开发与验证) · [验收记录](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.4/doc/acceptance.md)
