# Komari PatchKit 文档

| 目标 | 入口 |
| --- | --- |
| 安装插件、配置下载镜像、部署节点或排查错误 | [部署与运维](deployment.md) |
| 校验 Privilege Helper、权限检测和 APT 授权脚本，查看步骤日志与错误 | [独立脚本和日志](deployment.md#独立脚本和日志) |
| 普通 Agent 提示「目录待授权」 | [设置目录权限后回到插件重试](deployment.md#普通账号的-agent) |
| 查看受影响的服务名、来源和检测限制 | [待重启服务](deployment.md#查看待重启服务) |
| 检查 Agent 远程执行、root 身份和 APT 授权 | [执行权限检测](deployment.md#执行权限检测) |
| 刷新索引、升级已安装包、单独授权或撤销 | [APT 维护命令](deployment.md#apt-维护命令)、[配置和撤销 APT 授权](deployment.md#配置和撤销-apt-授权) |
| 跟踪维护进度、查看执行日志 | [页面与 SSH 操作](deployment.md#跟踪进度与查看日志)、[状态 JSON](protocol.md#apt-任务进度查询) |
| 检测采集器版本、批量或自动升级、恢复旧版本 | [升级与回滚](deployment.md#升级与回滚) |
| 了解 HTTP、任务状态、回包字段和兼容性 | [内部接口与采集器协议](protocol.md) |
| 对照不同版本的 JSON | [样例索引](protocol.md#json-文档与样例)、[JSON Schema](result.schema.json)、[示例文件](examples/) |
| 构建、测试与覆盖率 | [开发与验证](../README.md#开发与验证)、[验收记录](acceptance.md) |
| 查看版本变动与发布产物 | [版本说明](RELEASE.md) |
| 在仓库里开发 | [协作指南](../AGENTS.md)、[技能索引](../.agents/README.md) |
