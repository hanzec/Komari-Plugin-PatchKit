## Komari PatchKit v0.1.3 · APT 维护、进度跟踪与权限检查

在 Komari 后台上传 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/komari-plugin-patchkit.zip)，即可管理 Linux x86-64 节点上的采集器。**请先升级服务端插件，再升级节点采集器。** 新插件兼容旧版回包，旧插件无法解析新版回包。

### 本版变化

- **查看维护进度。** 新增 `patchkit status`。节点详情的「APT 维护」页通过原版 Komari Agent 轮询状态，显示当前阶段、阶段百分比、包名和退出码。在 SSH 终端发起的 PatchKit 维护也能通过「查询状态」接入跟踪。
- **查看历史和日志。** 在「任务历史」筛选 APT 维护，查看服务端保存的结构化事件。节点只保留当前或最近任务的临时状态。每次进度采样会创建一条 Komari 原生任务记录。
- **管理软件包。** Debian / Ubuntu 支持 `patchkit update` 刷新索引、`patchkit upgrade` 升级符合条件的已安装包、`patchkit update <包名>` 升级指定包。页面一次只支持一个节点，写入前要求管理员确认。助手拒绝降级、重装、移除和新增包，单包升级不会连带升级其他包。
- **检查权限。** 未安装采集器也可检测权限。Agent 禁用远程执行时显示灰色，root 身份显示警告，分别检测索引刷新与软件包升级权限。
- **分别授权和撤销。** 安装或升级后可生成[节点授权命令](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/doc/deployment.md#配置和撤销-apt-授权)。管理员在节点上手动执行。允许指定账号免密调用受限助手的固定操作。同一账号下的其他进程也可调用。root 节点可选「仅安装助手」。

**升级软件包会直接应用更改，可能影响运行中的服务。** 请在维护窗口内操作。只读盘点无需安装维护助手。自检、扫描、定时任务、安装和升级采集器均不会自动授予权限或执行系统升级。采集器文件回滚不能撤销系统软件包变更。

### 下载与安装

请使用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/SHA256SUMS) 核对下载文件。GitHub 自动生成的源码压缩包不能作为插件上传。

| 文件 | 用途 |
| --- | --- |
| `komari-plugin-patchkit.zip` | 在 Komari 1.7.0 的「插件管理」上传并启用 |
| [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.3/patchkit-linux-amd64) | Linux x86-64 全静态采集器，远程安装时由节点自动下载 |
| `packagekit-source.tar.gz` | 未经修改的 PackageKit 1.2.8 上游源码，可配合本版本的 `src/collector/` 与 `cmake/ports/` 重新链接采集器 |
| `SHA256SUMS` | 发布文件校验清单 |
| `release.json`、`THIRD-PARTY-NOTICES.txt` | 协议、版本和第三方组件说明 |

已有部署请先暂停定时扫描，备份插件数据和旧采集器。在「插件管理」上传同次构建的 `komari-plugin-patchkit.zip`，确认权限后启用。

**远程安装和升级。** 节点默认从本次 GitHub Release 下载采集器，也可[配置 HTTPS 镜像](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/doc/deployment.md#配置下载镜像)。镜像必须提供本次发布的原始二进制文件。Agent 需以 root 身份运行并允许远程任务，节点需提供 `curl`、GNU `coreutils` 和 `flock`，升级还需目标目录支持硬链接。

首次安装或同版重装点「安装采集器」。已有 v0.1.1 或 v0.1.2 的节点先点「检测版本」，用「待升级」筛选旧版，勾选后点「升级采集器」，核对目标并确认。仍在使用 v0.1.0 旧路径的节点需首次安装到新路径。升级出现超时或回滚异常时，先核对原生任务和节点文件，按[升级与回滚](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/doc/deployment.md#升级与回滚)处理。

**手动安装。** 将 `patchkit-linux-amd64` 和 `SHA256SUMS` 复制到测试节点，确认目标目录及上级目录由 root 管理、非符号链接且普通用户不可写，再由管理员在文件所在目录以 root 身份执行以下命令。

```sh
set -e
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
install -d -o root -g root -m 0755 /opt/komari/patchkit
install -o root -g root -m 0755 patchkit-linux-amd64 /opt/komari/patchkit/patchkit.new
mv -Tf /opt/komari/patchkit/patchkit.new /opt/komari/patchkit/patchkit
```

进入 **插件设置 → Komari PatchKit → 打开补丁管理**，勾选节点，点击 **节点自检**。通过后再点击「检查更新」，核对结果并按需恢复定时扫描。

**为什么 `--version` 正常但自检失败？** 查看版本仅验证采集器能启动。自检会发起真实查询。收到 `BUS_UNAVAILABLE` 时检查系统总线和 Agent 访问权限，收到 `SERVICE_UNAVAILABLE` 时检查节点是否安装了 PackageKit，以及 D-Bus 能否激活该服务。

[部署与卸载说明](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/doc/deployment.md) · [构建与重新链接](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/README.md#开发与验证) · [验收记录](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.3/doc/acceptance.md)
