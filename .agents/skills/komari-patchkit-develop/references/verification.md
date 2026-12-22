# 验证与产物

以下命令从仓库根目录执行。以[构建指南](../../../../cmake/AGENTS.md)、[项目预设](../../../../CMakePresets.json)和[工作流](../../../../.github/workflows/ci-release.yml)为准。按改动选择需要的步骤。

## 插件与表单

在独立构建目录运行 CMake，避免覆盖完整构建生成的 ZIP。适用于已安装 CMake、Ninja、Node.js 和 npm 的主机。

```sh
cmake --preset plugin -B build/plugin-dev -DPATCHKIT_DIST=build/plugin-dev/dist
cmake --build build/plugin-dev --target plugin
ctest --test-dir build/plugin-dev --output-on-failure
```

检查 ZIP 根目录的清单、入口、运行时模块和页面。插件独立构建缺少 Worker 摘要，远程安装成功路径会跳过。验证镜像安装或摘要绑定时使用完整构建。

## 采集器与覆盖率

```sh
cmake -P cmake/Build.cmake
cmake -DPATCHKIT_COVERAGE=ON -P cmake/Build.cmake
```

第一条通过 Docker 构建并测试静态产物，第二条独立生成 `build/coverage/index.html` 和 `summary.json`。原生开发环境已配置时，可按[开发与验证](../../../../README.md#开发与验证)使用对应构建目录的 CTest。增加用例时检查未命中分支对应的用户行为，避免仅验证构建脚本的文本。

- CTest 中的插件条目包含多项 Node 测试，报告数量时不要和 GoogleTest 重复相加。
- 确认报告包含 `src/collector/` 的所有生产实现文件。强制退出的子进程不会刷新 gcov 计数，独立断言其退出码与唯一回包。
- 维护旧 Python 参考实现的对照用例时运行 `python -B -m unittest discover -s tests`。节点运行的是原生采集器。

## 远程安装与发布

1. 比对插件清单、`release.json`、Worker 的 `--version` 和 `SHA256SUMS`。查验 ZIP 内 `lib/deployment.js` 的摘要是否等于实际文件的 SHA-256。完整构建时，检查 `patchkit-permissions.sh`、`privilege-helper.sh` 和 `patchkit-apt-policy.sh` 都列入发布清单，与 ZIP 的 `scripts/` 下同名文件逐字节一致。只改下载源也不能混用不同构建的二进制。
2. 需要联调时使用工作流中指定并校验过的原版 Komari Server 和 Agent。按[集成测试说明](../../../../README.md#远程扫描集成测试)运行 `tests/integration.py`。它会创建临时 Docker 节点，访问发行版软件源并模拟附件下载。若任务关注证书或重定向，另用隔离的 HTTPS 镜像验证真实 curl，并说明区别。
3. 变更[节点脚本](../../../../doc/deployment.md#独立脚本和日志)时，在隔离节点上检查标准输出、标准错误和退出码。核对步骤日志、失败原因和回滚结果。用 `python -B tests/privilege_helper.py` 检查离线授权、目录边界与幂等性。APT 授权与撤销再运行 `python -B tests/apt_maintenance.py`。
4. 仅在发布任务中核对目标标签、提交、对应工作流和附件。覆盖率报告单独上传。版本标签推送会触发 GitHub Release，已有同名版本时先核实状态，避免覆盖历史版本。
