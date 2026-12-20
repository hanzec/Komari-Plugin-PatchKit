# PatchKit 技能索引

从[仓库指南](../AGENTS.md)确定模块，按需读取[项目开发技能](skills/komari-patchkit-develop/SKILL.md)。技能名为 `$komari-patchkit-develop`。技能随仓库检出，当前会话没有自动列出时，可通过上面的相对路径直接使用。

| 工作 | 参考页 | 可观察的结果 |
| --- | --- | --- |
| 插件配置、节点任务、Worker 分发 | [插件与安装](skills/komari-patchkit-develop/references/plugin.md) | 保存重载后，安装预览、Agent 实际命令和任务记录一致 |
| 包版本、安全标记、超时、兼容协议 | [采集器与协议](skills/komari-patchkit-develop/references/collector.md) | 同一份样例经 C++ 编码、Schema 校验和插件展开后语义一致 |
| CMake、覆盖率、联调和发布 | [验证与产物](skills/komari-patchkit-develop/references/verification.md) | 能说明哪套程序、哪些测试和哪次构建验证了改动 |

目录内长期适用的约束写入就近的 `AGENTS.md`。可复用的定位步骤、故障原因和验证方法写入技能参考页。产品行为、配置说明和 JSON 契约统一维护在[文档中心](../doc/README.md)，避免在技能里重复维护版本号和实测数据。
