# Linux 采集器

遵循[仓库指南](../../AGENTS.md)。修改原生代码时参照[采集器开发与回包验证](../../.agents/skills/komari-patchkit-develop/references/collector.md)。

- 使用 C++17、CLI11、spdlog 和 nlohmann/json。[main.cpp](main.cpp) 连接真实查询入口，[cli.cpp](cli.cpp) 管理参数、超时和输出，[backend.cpp](backend.cpp) 调用 PackageKit，[protocol.cpp](protocol.cpp) 汇总并编码结果。
- 标准输出只写一条协议记录，日志走标准错误。Agent 会合并两者，远程查询不开详细日志。使用稳定错误码，不把本地异常、仓库凭据或原始 D-Bus 消息放入回包。
- 按完整包 ID 去重，按包名与架构关联已安装版本，重启提示按完整 ID 关联。只将后端明确标记的包计入安全更新。保留未知状态和可选信息缺失的语义。
- 采集器全静态链接客户端。实际查询依赖节点的系统总线、PackageKit 服务和发行版后端。不要把服务不可用或无权查询转成零更新。
- 新增生产目标时核对 [CMake](CMakeLists.txt) 和[覆盖率配置](../../cmake/Coverage.cmake)。测试替身、缩短的超时和链接器拦截仅在测试中启用。
