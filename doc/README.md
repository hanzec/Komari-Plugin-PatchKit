# Komari PatchKit 文档

| 目标 | 入口 |
| --- | --- |
| 安装插件、配置下载镜像、部署节点或排查错误 | [部署与运维](deployment.md) |
| 查看 APT/DNF 维护、root `deploy` hooks 和权限要求 | [软件包维护](deployment.md#软件包维护apt--dnf) |
| 查看受影响的服务名、来源和检测限制 | [待重启服务](deployment.md#查看待重启服务) |
| 刷新索引、升级已安装包、升级单包 | [软件包维护](deployment.md#软件包维护apt--dnf)、[状态 JSON](protocol.md#软件包维护任务进度查询) |
| 跟踪维护进度、查看执行日志 | [页面与 SSH 操作](deployment.md#运行与日志) |
| 检测采集器版本、升级或自动升级 | [升级](deployment.md#升级) |
| 了解 HTTP、任务状态、回包字段和兼容性 | [内部接口与采集器协议](protocol.md) |
| 对照不同版本的 JSON | [样例索引](protocol.md#json-文档与样例)、[JSON Schema](result.schema.json)、[示例文件](examples/) |
| 构建、测试与覆盖率 | [开发与验证](../README.md#开发与验证)、[验收记录](acceptance.md) |
| 查看版本变动与发布产物 | [版本说明](RELEASE.md) |
| 在仓库里开发 | [协作指南](../AGENTS.md)、[技能索引](../.agents/README.md) |
