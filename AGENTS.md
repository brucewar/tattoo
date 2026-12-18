# Tattoo 交付约定

- `push` 包含本地检查、在单独的功能分支提交、推送、确认已创建或复用面向 `main` 的 PR，跟踪 CI 和审查结果。若没有自动建单，使用 `gh pr list` 核实后执行 `gh pr create`。报告 PR 链接、检查状态和未验证项。
- 使用 `feat/`、`fix/`、`docs/`、`refactor/`、`chore/`、`ci/`、`test/`、`perf/` 或 `hotfix/` 加简短英文名。一个 PR 只解决一个问题。PR 标题遵循 Conventional Commits。
- 检查实际 diff。只暂存本次变更，保留无关工作，避免提交凭证、本机交接记录、私有部署配置和生成产物。
- `review` 检查实际差异、回归和测试覆盖。`fix ci` 先读失败日志，再修复并更新原 PR。`status` 分开报告 PR、检查、版本镜像和实际部署状态。
- `merge` 要求核对最新提交、必需检查和未解决讨论。敏感变更需维护者明确确认该 PR 后再 squash 合并。禁止用管理员绕过检查。
- `release rc` 准备下一个候选版本 PR，`release` 准备正式版本 PR。发布需维护者明确确认。使用 [交付指南](docs/DELIVERY.md) 和 [发布指南](docs/RELEASE.md)。真实模型计费请求、微信写入、NAS 升级均需单独授权。
