## Komari PatchKit v0.1.2 · 全静态采集器与版本管理

在 Komari 后台上传 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/komari-plugin-patchkit.zip)，即可管理 Linux x86-64 节点上的采集器。**请先升级服务端插件，再升级节点采集器。** 新插件兼容旧版回包，旧插件无法解析新版回包。

### 本版变化

- Linux x86-64 采集器使用 Alpine 3.22 的 musl 工具链，将 GLib、GObject、GIO 和 PackageKit 客户端静态链接进可执行文件。采集器自身无需节点提供动态加载器或共享库。
- 构建时使用 `readelf` 检查可执行文件，拒绝依赖动态加载器或共享库的产物。Docker 构建还会在 `scratch` 镜像里运行 `--version`。
- 采集器用 `PATCHKIT/2` 回传单行 JSON，每个包只发送 `id`、`installed`、`security` 和 `restart`。传输沿用 Komari 原生 gzip。插件还原明细后以 JSON 保存，管理页与历史查询继续使用原有字段。
- 插件设置新增「单节点回包上限」，默认 4096 KiB，可设为 64–8192 KiB。明细超限时仍返回完整统计。修改上限不会改变在途任务或历史快照。
- 采集器版本管理支持检测版本、筛选待升级节点和批量升级。目标为当前插件的配套版本。升级后自动自检，失败时尝试回滚。节点「任务历史」可单独查看升级记录。
- 「自动升级采集器」默认关闭。管理员开启后，已启用定时扫描的在线节点在定时扫描成功后才会自动升级旧采集器。升级失败后暂停该节点对同一版本的自动重试。不会自动首次安装、降级或更新 Komari Agent。
- 插件设置新增「Worker 二进制下载地址前缀」，默认使用本项目 GitHub Releases。可选择 HTTPS 镜像。确认安装或升级前可查看完整地址，节点仍会校验内置的 SHA-256 和版本号。
- 新版插件仍能读取 `PATCHKIT/1` 回包和旧版快照。
- 管理页分别提示采集器启动、系统 D-Bus 连接和 PackageKit 服务状态读取失败。更新查询仍需要节点提供系统 D-Bus、PackageKit 服务及发行版后端。

### 下载与安装

请使用 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/SHA256SUMS) 核对下载文件。GitHub 自动生成的源码压缩包不能作为插件上传。

| 文件 | 用途 |
| --- | --- |
| `komari-plugin-patchkit.zip` | 在 Komari 1.7.0 的「插件管理」上传并启用 |
| [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.2/patchkit-linux-amd64) | Linux x86-64 全静态采集器，远程安装时由节点自动下载 |
| `packagekit-source.tar.gz` | 未经修改的 PackageKit 1.2.8 上游源码，可配合本版本的 `src/collector/` 与 `cmake/ports/` 重新链接采集器 |
| `SHA256SUMS` | 发布文件校验清单 |
| `release.json`、`THIRD-PARTY-NOTICES.txt` | 协议、版本和第三方组件说明 |

已有部署请先暂停定时扫描，备份插件数据和旧采集器。在「插件管理」上传同次构建的 `komari-plugin-patchkit.zip`，确认权限后启用。

**远程安装和升级。** 节点默认从本次 GitHub Release 下载采集器，也可[配置 HTTPS 镜像](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.2/doc/deployment.md#配置下载镜像)。镜像必须提供本次发布的原始二进制文件。Agent 需以 root 身份运行并允许远程任务，节点需提供 `curl`、GNU `coreutils` 和 `flock`，升级还需目标目录支持硬链接。

首次安装或同版重装点「安装采集器」。已有 v0.1.1 的节点先点「检测版本」，用「待升级」筛选旧版，勾选后点「升级采集器」，核对目标并确认。仍在使用 v0.1.0 旧路径的节点需首次安装到新路径。升级出现超时或回滚异常时，先核对原生任务和节点文件，按[升级与回滚](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.2/doc/deployment.md#升级与回滚)处理。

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

[部署与卸载说明](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.2/doc/deployment.md) · [构建与重新链接](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.2/README.md#开发与验证) · [验收记录](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.2/doc/acceptance.md)
