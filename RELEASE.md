## Komari PatchKit v0.1.0 · 只读补丁盘点

通过 Komari 原版 Agent 查询 Linux 更新。支持批量自检、手动与定时扫描、安全标记、包版本对照、失败诊断和历史快照。定时任务默认关闭。本版没有安装或重启操作。

### 下载与安装

| 文件 | 用途 |
| --- | --- |
| `komari-plugin-patchkit.zip` | 在 Komari 1.7.0 的「插件管理」上传并启用 |
| `patchkit-linux-amd64` | Linux x86-64 节点的 PyInstaller 单文件采集器，内置 Python 和 PyGObject |
| `patchkit.pyz` | 可选兼容包，依赖系统 Python 和 gi |
| `SHA256SUMS` | 发布文件校验清单 |
| `release.json`、`THIRD-PARTY-NOTICES.txt` | 协议、版本和第三方组件说明 |

在已准备好 PackageKit、GI 运行库、PackageKitGlib 1.0 类型库和系统 D-Bus 的 Linux x86-64 测试机上，核对文件来源后执行以下命令。安装文件时需要 root 权限。

```sh
set -e
grep '  patchkit-linux-amd64$' SHA256SUMS | sha256sum -c -
install -d -o root -g root -m 0755 /opt/komari-patchkit
install -o root -g root -m 0755 patchkit-linux-amd64 /opt/komari-patchkit/patchkit
```

用 Agent 服务用户执行 `/opt/komari-patchkit/patchkit doctor`。然后在 **插件设置 → Komari PatchKit → 打开补丁管理** 勾选节点并点击「检查更新」。插件优先使用可执行的单文件采集器，找不到可执行文件时才调用同目录下的 `patchkit.pyz`。

已用原版 Server 和 Agent 1.7.0 在 Ubuntu 24.04 与 Rocky Linux 9 容器联调。原生宿主机仍需按实际环境验证。安全分类来自发行版后端，未标记的包也可能包含安全修复。

[部署与卸载说明](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.0/deploy/README.md) · [验收记录](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.0/tests/acceptance.md)
