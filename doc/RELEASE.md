## Komari PatchKit v0.1.14

插件列表现在提供简体中文和英文简介，并显示作者 `hanzec` 和 [GitHub 项目地址](https://github.com/hanzec/Komari-Plugin-PatchKit)。安装路径和授权命令已从简介中移除。

- **简体中文**　定时检查 Linux 软件包更新，管理 APT/DNF 升级，查看待重启服务。
- **English**　Schedule Linux package update checks, manage APT/DNF upgrades, and see which services need restarting.

本次更新仅涉及插件信息和配套版本号。扫描、升级和权限策略沿用 v0.1.13。

### 安装与升级

1. 下载 [插件 ZIP](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.14/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.14/SHA256SUMS)。核对 SHA-256 后，在 Komari「插件管理」中上传并启用插件。
2. 低于目标版本的采集器会在定时扫描成功后自动升级。也可在节点详情里选择「升级采集器」。使用自定义镜像时，请先将 [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.14/patchkit-linux-amd64) 同步到镜像的 `v0.1.14/` 目录。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.14/doc/deployment.md)。本次发布还提供 `release.json`、`THIRD-PARTY-NOTICES.txt` 和未经修改的 PackageKit 1.2.8 源码 `packagekit-source.tar.gz`。
