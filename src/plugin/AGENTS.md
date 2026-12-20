# Komari 插件

遵循[仓库指南](../../AGENTS.md)。改动前沿[开发技能的插件参考](../../.agents/skills/komari-patchkit-develop/references/plugin.md)找到对应状态和测试。

- [清单](komari-plugin.json)注册 `patchkit`、原生托管设置和管理页。[script.ts](script.ts) 是宿主全局入口，负责注册路由、调度和卸载。服务端运行在 Komari 的 JavaScript 环境中，管理页运行在浏览器中。
- [api.ts](lib/api.ts) 负责 HTTP 输入和响应，[identity.js](lib/identity.js) 校验管理员会话、来源、CSRF 和实时节点范围。同步更新 [HTTP 类型](lib/contracts.d.ts) 与[宿主类型](lib/host.d.ts)。浏览器不得直接提交命令、安装位置、下载地址或摘要。
- [engine.js](lib/engine.js) 拥有批次、节点锁和调度状态，[store.js](lib/store.js) 拥有持久化校验和恢复。重载后沿用已提交批次的命令，发送结果不明时不得自动重发。失败、跳过、超时均不覆盖成功快照。
- 采集器返回的错误文本和标准错误不直接显示给用户。通过已知错误码映射文案，动态文本用 DOM 文本节点插入。页面显示的下载地址来自服务端，安装时仍由服务端选择和校验。
- 新增运行时文件时同步 [CMake 的编译依赖和 ZIP 清单](CMakeLists.txt)。仅编译 TypeScript 不会自动把新模块放进 ZIP。
