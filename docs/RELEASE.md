# Tattoo 版本发布

用 [Release Please manifest](../.release-please-manifest.json) 中的根版本准备发布。当前部署镜像以 `v` 标签指向的提交和 GHCR 的 digest 为准。合并普通 PR 只更新主分支镜像和 `edge`，不会升级已有 NAS。

## 候选期

先按[交付指南](DELIVERY.md)准备仅允许 `main` 的 `delivery` 环境和独立 `DELIVERY_TOKEN`。在 GitHub Actions 的 Prepare release 中选择 main，运行 `rc` 递增候选号，或运行 `stable` 去掉当前候选后缀。也可以选用以下命令之一。

```bash
gh workflow run release-please.yml --ref main -f channel=rc
gh workflow run release-please.yml --ref main -f channel=stable
```

一次只处理一个发布 PR。在 `0.1.0-rc.6` 上选择 `rc` 会准备 `0.1.0-rc.7`。检查 `CHANGELOG.md`、部署文档中的版本示例、数据库升级与回滚说明后，由维护者手动 Squash 合并，保留 `chore: release 版本号` 标题。候选期的普通功能合并不会自动晋级稳定版。

## 稳定版之后

主分支非发版提交触发 Release Please 维护版本 PR。`fix` 通常递增修订号，`feat` 递增次版本号，破坏性变更在 0.x 阶段升次版本，1.x 以后升主版本。版本 PR 不自动合并。发布完成后检查 Actions 中的镜像验证、GitHub Release、变更日志和 `autorelease: pending` 标签清理结果。

## 一致性与发布顺序

- `node scripts/release-version.mjs check` 检查 npm 根包、工作区、内部依赖、锁文件、Compose 的 API 与 Worker、环境示例、安装脚本和镜像验证脚本。标签执行时会额外校验版本匹配。经确认调整 manifest 后，`node scripts/release-version.mjs sync` 可同步这些文件。
- 合入版本 PR 后，主分支 CI 先验证和发布 SHA 镜像，再创建 `v<version>` Git 标签。标签 CI 复用已验证的镜像，按 digest 复验完成才创建 GitHub Release。RC 标为 prerelease，不会移动 `latest`。
- 若发布失败，先核对分支、已存在的 Git 标签、镜像摘要和 Release，再针对失败任务重新执行。不得删除或重新指向已发布的标签。若需要修改代码，提交修复并发布新版本。
- 部署时固定版本或 digest。先备份数据库、素材和主密钥，再一起升级 API 与 Worker。迁移后的回退参考[运行维护](OPERATIONS.md)。
