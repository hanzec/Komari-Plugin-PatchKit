# 采集器与协议

先看[原生模块指南](../../../../src/collector/AGENTS.md)。以下路径相对仓库根目录。

## 从症状定位

| 症状 | 先核对 | 验证位置 |
| --- | --- | --- |
| Agent 无有效回包 | 核对架构、安装位置、执行权限和同一身份下的 `--version`。自检另需访问系统总线和 PackageKit | `tests/cli.cmake`、`tests/integration.py` |
| 自检把失败报成零更新 | 在 `backend.cpp` 区分总线、服务属性、角色、授权和事务退出码。自检也要实际查询更新 | `tests/backend_test.cpp` |
| 重复包、漏版本或错误的安全分类 | 对照原始包 ID、架构、仓库与后端信息枚举。检查 `Inventory` 的去重范围和逐批合并 | `tests/native_test.cpp`、`doc/examples/` |
| 命令超时或泄露诊断信息 | 观察退出码、协议行数和两条输出流。分别模拟正常取消、取消后报错、查询无响应 | `tests/cli_test.cpp` |
| 明细变少或快照无法读取 | 区分采集器主动截断、Agent 合并日志超限和服务端快照校验。核对该批次保存的上限 | `tests/protocol.test.js`、`tests/plugin.test.js` |

可选查询失败时保留已得到的候选包和成功批次。整次查询取消时向上报告取消。异步回调可能晚于查询预算，不能引用已经销毁的调用栈对象。用真实 GLib 结果对象和测试链接器替身覆盖故障路径。

## 跨端契约

1. 从[协议说明](../../../../doc/protocol.md)和 [JSON Schema](../../../../doc/result.schema.json)确认版本、动作、成功及错误字段。同步 `doc/examples/` 的适用样例，保持文档和测试共用同一份输入。
2. 对照 `src/collector/protocol.cpp`、`src/plugin/lib/protocol.js` 和 `contracts.d.ts`。传输记录可以精简，已展开的 HTTP 与快照结构有各自的兼容要求。旧回包按原版本解析。缺少安全标记只代表分类未知。
3. 按压缩前 UTF-8 字节计算协议头、JSON 和行尾。验证恰好放下、超出一字节、多字节字符、重复 ID 以及总计和已保留行数的关系。不要对已展开的本地快照重新施加回包限制。
4. 检查 `tests/schema.test.js` 的接收与拒绝样例，以及插件读取旧磁盘数据的行为。协议支持范围变化时同步 `cmake/Package.cmake` 生成的元数据。
