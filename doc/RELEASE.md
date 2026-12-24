## Komari PatchKit v0.1.9

本版支持 APT 与 DNF/DNF5 的只读扫描、刷新索引和软件包升级；安装采集器不再提权，维护权限只在用户点击刷新或升级时检查。

- **统一目录**：采集器二进制位于 `/opt/komari/patchkit-agent`（与 Komari Agent 可执行文件同级），脚本和运行数据位于 `/opt/komari/patchkit/`。
- **短下载安装**：控制面板点击安装或升级时，如果本地已有同版本二进制则直接跳过；否则用一条短命令下载、校验 SHA-256 与版本并原子替换。全程以 Agent 当前账号运行，不需要 root、不写 sudoers、不安装提权脚本。
- **APT / DNF 维护**：支持刷新索引、升级全部软件包和升级指定软件包。只读盘点继续通过 PackageKit 使用 `apt`、`aptcc`、`dnf`、`dnf5` 后端；Rocky/RHEL 上的 `yum` 通常指向 DNF，扫描同样支持。
- **按需授权**：安装、版本检测、自检和扫描不提示提权。点击刷新/升级时才检查对应包管理器的 sudo 权限；缺少时面板返回 `PERMISSION_REQUIRED` 并显示 root 命令：
  ```sh
  /usr/bin/sudo /opt/komari/patchkit-agent deploy
  ```
  `deploy` 以 `/opt/komari/patchkit-agent` 的属主作为目标 Agent 账号，自动检测或安装 `apt`/`dnf` 维护 hooks，在 `/opt/komari/patchkit/` 写入 root 所有的 `apt-maintenance`、`dnf-maintenance` 和 `run/`，并写入仅允许 `update`、`upgrade`、`upgrade-package` 三个 helper 动作的 `/etc/sudoers.d/komari-patchkit-<账号>-apt|dnf`。Agent 以 root 运行时不需要 `deploy` 或 sudo。
- **状态与日志**：维护状态保存在 `/opt/komari/patchkit/run/status`（root 所有，Agent 只读），阶段事件和进度在面板展示；不保存软件源 URL、完整包管理器输出或未受限日志。
- **无回滚**：采集器安装、升级和维护 hooks 均不创建备份、不自动回滚；升级失败或校验失败时保留原采集器二进制。
- **清理旧入口**：移除 `privilege-helper.sh`、`apt-policy.sh`、`worker-setup`、目录待授权和主动权限检测界面；旧的历史任务记录仍可读取。

### 安装

1. 下载 [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.9/komari-plugin-patchkit.zip) 和 [SHA256SUMS](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.9/SHA256SUMS)，核对 SHA-256 后在 Komari「插件管理」上传并启用。
2. 节点为 Linux x86-64，提供 `curl`、GNU `coreutils`、`sha256sum`、`mktemp` 和系统 D-Bus / PackageKit；Agent 允许远程任务，运行 Agent 的账号可写 `/opt/komari`。
3. 在补丁管理页勾选节点并点「安装采集器」，完成后运行「节点自检」。
4. 需要刷新索引或升级软件包时，按面板提示由节点管理员以 root 执行 `deploy` 命令安装对应 hooks。

完整说明见[节点部署与运维](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.9/doc/deployment.md)。

### 发布附件

- [komari-plugin-patchkit.zip](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.9/komari-plugin-patchkit.zip)
- [patchkit-linux-amd64](https://github.com/hanzec/Komari-Plugin-PatchKit/releases/download/v0.1.9/patchkit-linux-amd64)
- `packagekit-source.tar.gz`：未经修改的 PackageKit 1.2.8 上游源码，用于按 [采集器源码](https://github.com/hanzec/Komari-Plugin-PatchKit/blob/v0.1.9/src/collector/) 重新链接
- `release.json`、`THIRD-PARTY-NOTICES.txt`、`SHA256SUMS`
