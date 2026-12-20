## Komari PatchKit v0.1.1 · 原生 C++ 采集器与远程部署

管理员可以通过 Komari 原版 Agent 在选定的 Linux 节点安装采集器，执行自检和更新查询。支持手动与定时扫描、安全标记、包版本对照、失败诊断和历史快照。定时任务默认关闭。插件不安装系统补丁，也不重启节点。

### 从 v0.1.0 升级

- 采集器改用 C++17，静态链接 `packagekit-glib2` 客户端，直接调用节点的 PackageKit 服务。运行时无需 Python、PyGObject 或 GI 类型库。
- 插件入口和 HTTP 接口采用 TypeScript，其他脚本继续使用 JavaScript。CMake 统一编译和打包，通过 Komari 后台上传 ZIP 的步骤保持不变。
- **安装路径改为 `/opt/komari/patchkit/patchkit`。** 升级前暂停定时扫描，备份插件数据与采集器。先升级插件，再逐台将采集器部署到新路径。新版插件可以解析 v0.1.0 和 v0.1.1 的 `PATCHKIT/1` 回包，但不再查找旧目录或回退到 `patchkit.pyz`。

### 下载与安装

| 文件 | 用途 |
| --- | --- |
| `komari-plugin-patchkit.zip` | 在 Komari 1.7.0 的「插件管理」上传并启用 |
| `patchkit-linux-amd64` | Linux x86-64 原生采集器，构建基线为 Rocky Linux 9 |
| `packagekit-source.tar.gz` | 未经修改的 PackageKit 1.2.8 上游源码，可配合本版本的 `src/collector/` 与 `cmake/ports/` 重新链接采集器 |
| `SHA256SUMS` | 发布文件校验清单 |
| `release.json`、`THIRD-PARTY-NOTICES.txt` | 协议、版本和第三方组件说明 |

在「插件管理」上传本次发布的 `komari-plugin-patchkit.zip`，确认权限后启用。进入 **插件设置 → Komari PatchKit → 打开补丁管理**。查询需要节点的系统 D-Bus、PackageKit 服务、发行版后端和 GLib 运行库。

**远程安装** 需要 Linux x86-64 节点上的 Agent 以 root 身份运行，节点具备 `curl` 和 `coreutils` 且可访问 GitHub Releases。勾选一台测试机，点「安装采集器」，核对目标后点「确认安装」。插件通过 `admin:exec` 让节点下载本次发布的采集器，比对插件内置的 SHA-256 和采集器版本后原子替换目标文件。安装不修改 PackageKit、依赖、Agent 或权限策略。

**手动安装** 适用于非 root Agent 或无法访问 GitHub 的节点。将本次发布的采集器和可信校验清单复制到节点，确认目标目录及上级目录由 root 管理、非符号链接且普通用户不可写，再由管理员以 root 身份执行以下命令。

```sh
set -e
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
install -d -o root -g root -m 0755 /opt/komari/patchkit
install -o root -g root -m 0755 patchkit-linux-amd64 /opt/komari/patchkit/patchkit.new
mv -Tf /opt/komari/patchkit/patchkit.new /opt/komari/patchkit/patchkit
```

两种方式安装完成后，都要在补丁管理页点击 **节点自检**。通过后再点击「检查更新」，核对结果并按需恢复定时扫描。

请先在目标环境验证 Agent 身份、系统总线和 PackageKit 后端权限。安全分类来自发行版后端，未标记的包也可能包含安全修复。

[部署与卸载说明](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.1/docs/deployment.md) · [构建与重新链接](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.1/README.md#开发与验证) · [验收记录](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.1/docs/acceptance.md)
