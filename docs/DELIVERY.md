# 从分支到主分支

每个功能从最新的 `main` 开一个短期分支，使用 `feat/`、`fix/`、`docs/`、`refactor/`、`chore/`、`ci/`、`test/`、`perf/` 或 `hotfix/`，后缀用英文、数字、点、斜线、下划线或连字符。提交标题和最终 PR 标题采用 Conventional Commits，例如 `fix(editor): preserve the cover on retry`。仓库约定见 [AGENTS.md](../AGENTS.md)。

## 推送与验证

完成[本地验证](../CONTRIBUTING.md)后执行 `git push -u origin HEAD`。`Branch push` 只发送信号，`Open PR` 在默认分支验证来源、分支最新提交、与 main 的差异及已有 PR。已有 PR 会随 push 更新。维护者可直接用 `gh pr create --base main` 补建或提前开草稿。自动建单只处理同仓分支。

| 必需状态          | 如何排查                                                                                                                                                                                                           |
| ----------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `merge-gate`      | 在 CI 中检查 `quality` 的格式、类型及单测，`security` 的高危新增依赖和凭证，`demo` 的演示站测试，`verify` 的集成、真实渲染、构建、浏览器、Docker 及恢复测试。任一失败或跳过均阻止通过。                            |
| `delivery-review` | 在 Delivery review 的 Summary 阅读兼容 OpenAI Chat Completions 的审查模型意见。它只执行基线代码，使用 GitHub 提供的差异。P0、P1、审查不完整和服务错误阻止合并，P2、P3 为建议。确认新提交已经审查，处理未解决讨论。 |

PR 有新提交时重新跑检查。CI 成功后，主分支通过 `workflow_run` 确认当前提交只对应一个面向 `main` 的开放 PR，再触发审查。只改标题或描述时，可重新运行 CI 触发审查。若 GitHub 没有自动触发或需要复核同一提交，可在 `main` 上手动触发，不跳过 CI：

```bash
gh workflow run review.yml --ref main \
  -f pr_number=1 \
  -f head_sha=<当前 PR head SHA> \
  -f base_sha=<当前 PR base SHA>
```

手动入口会再次核对 PR、head/base SHA、同仓库来源和该 head 的成功 CI 运行，并且不会启用自动合并。模型有调用额度与输入限制，包含二进制、过大或缺失差异时请拆分变更并核查。模型结果需要结合测试与人工判断。外部 PR、草稿、破坏性变更、发布和修改未知路径的 PR 均需人工合并。数据库、认证、平台投递、模型调用、部署、工作流等变更也需人工合并。普通文档、测试、样式、部分界面与内容模块的确切范围见[策略](../scripts/delivery-policy.mjs)，重命名同时检查新旧路径。

自动合并仅在同仓普通变更、`AUTO_MERGE=true`、规则已生效且规定的检查通过时执行。合并任务会等待本轮构建，按本次审查的提交号尝试 squash。超时、落后于主分支、存在未解决讨论或保护规则拒绝时，检查 PR 页面，再更新分支或由维护者确认合并。敏感 PR 的人工确认由有写权限的维护者在 GitHub 点击 Squash and merge 完成。个人维护模式不强制第二位 reviewer。

## 首次启用

1. 在仓库设置中允许 Squash Merge，将默认消息标题设为 PR 标题，打开合并后删除源分支。保持 Actions 默认令牌只读，工作流按任务声明权限。为 Delivery review 配置兼容 OpenAI Chat Completions 的审查网关，使用 Repository Variables `REVIEW_BASE_URL`、`REVIEW_MODEL` 和 `delivery` Environment Secret `REVIEW_API_KEY`。`REVIEW_API_KEY` 只发给模型请求，`GH_TOKEN` 只访问 GitHub。`security` 始终通过 npm audit 对比锁文件，新增 high 或 critical 公告会阻止合并。若仓库支持 GitHub Dependency Review，可启用 Dependency graph 并设置仓库变量 `DEPENDENCY_REVIEW=true` 追加平台检查。检查组织的 Actions 限制是否允许所需 Action。
2. 创建名为 `delivery` 的 GitHub Environment，部署分支选 Selected branches and tags，只添加 **branch** `main`。仅通过该环境的 Secrets 设置 `DELIVERY_TOKEN`。使用仅授权本仓库的细粒度令牌，Contents、Pull requests 和 Issues 读写，Checks 与 Metadata 只读。不要将个人 Git 登录凭证上传为仓库密钥。可用 `gh secret set DELIVERY_TOKEN --env delivery` 在本机交互输入，避免出现在命令行或日志中。需要设置期限并定期轮换。
3. 先人工审查并合入引入工作流的 PR。首次合并前 `workflow_run` 审查尚未在主分支生效。此时不要把 `delivery-review` 设为必需。通过一个普通改动验证自动 PR、两个检查及审查结果链接。若没有环境令牌，建单会尝试使用 `GITHUB_TOKEN`，需要仓库允许 Actions 创建 PR，生成的 PR 可能需要人工批准运行。合并和发版需要独立令牌来触发后续工作流。
4. 在 Settings → Rules → Rulesets 核查现有规则。仅在首次设置且两个状态均已产生时，用 `gh api --method POST repos/brucewar/tattoo/rulesets --input .github/main-ruleset.json` 添加[主分支规则](../.github/main-ruleset.json)。已安装时请检查原规则并按 ID 更新，避免重复。两个状态均绑定 GitHub Actions。通过 `gh api repos/brucewar/tattoo/rules/branches/main` 确认后执行 `gh variable set AUTO_MERGE --body true`。关闭自动合并用 `gh variable set AUTO_MERGE --body false`，并取消已经运行的合并任务。
5. 对已有功能 PR 同步最新 `main` 并推送触发新检查。`main` 验证成功后更新 `edge`，版本发布见[发布指南](RELEASE.md)。
