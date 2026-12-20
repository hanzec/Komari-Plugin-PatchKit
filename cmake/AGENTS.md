# 构建、测试与发布

遵循[仓库指南](../AGENTS.md)。本页也适用于根目录的 CMake、vcpkg 文件和 [GitHub Actions](../.github/workflows/ci-release.yml)。按[验证参考](../.agents/skills/komari-patchkit-develop/references/verification.md)选择构建方式。

- [vcpkg.json](../vcpkg.json) 的 `version-semver` 提供项目版本，插件清单要与之匹配。GoogleTest 由 `tests` 功能引入，保留插件独立构建和关闭 `BUILD_TESTING` 的路径。
- [Build.cmake](Build.cmake) 调用 [Alpine 构建镜像](docker/Dockerfile)。新增构建输入时同时检查 [Docker 上下文](../.dockerignore)、镜像复制步骤和 CMake 依赖。保留 [PackageKit 端口](ports/packagekit-glib2/)的上游校验与源码归档。
- 发布用 musl 静态构建，检查 ELF 无动态加载器和共享库依赖，并在空镜像中验证启动。系统 GLib 开发构建和覆盖率构建均不发布。独立插件 ZIP 不含远程安装所需的二进制摘要。
- [Deployment.cmake](Deployment.cmake) 把同次构建的二进制摘要和版本写入插件。[Package.cmake](Package.cmake) 生成归档、组件说明、元数据与校验清单。发布沿用经验证的整套产物，不能混用不同构建的 ZIP 与 Worker。
- 远程流水线的结果以对应提交实际运行记录为准。标签推送可触发发布。操作前核对用户授权、目标提交、版本、发布说明和已有同名 Release。
