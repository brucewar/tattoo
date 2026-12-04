# GitHub Pages 在线演示

演示地址：<https://brucewar.cn/tattoo/>。[GitHub Pages 入口](https://brucewar.github.io/tattoo/)会跳转到该地址，沿用账号已有域名并强制 HTTPS。

演示复用正式版工作台，在构建时选择 `demo` 模式。无需 API、数据库、登录或任何服务凭证。

## 可以体验什么

- 预置文章的富文本编辑、新建文章、保存独立修订、查看历史与微信预览。
- 本地图片与封面，演示单张上限为 2 MiB，受浏览器存储容量限制。
- 主题创作、文章生成、改写和图片候选的采用流程。所有 AI 结果均为固定本地示例，不代表真实模型能力。
- 将已保存的修订导出为小红书、知乎或掘金素材包，也可以用示例知乎账号预览文章、配图与发表设置。
- [打开抖音视频样片](https://brucewar.cn/tattoo/?demo=douyin)，或在任意文章点击「制作抖音视频」，即可播放、下载《月升时的两个景别》并查看两镜的定稿文案、口播和画面提示。样片使用本地模拟方舟片段和实际合成的中文配音。
- 资料、投递记录、公众号、模型与账户安全的界面。演示版关闭联网采集、对外投递、凭证保存及安全设置修改。

演示文章、修订、任务和图片仅保存在当前浏览器的 `localStorage` 中，刷新后保留，不会上传或跨设备同步。清理浏览器站点数据或使用“重置演示”可恢复预置数据。存储被禁用或写满时会提示保存失败；未明确保存的编辑不会保留。微信预览中的正文图片显示占位说明，编辑器与知乎预览可以查看本地图片。

## 启用 GitHub Pages

1. 将本次变更提交并推送到 GitHub 的 `main` 分支。
2. 打开仓库 **Settings → Pages → Build and deployment**，将 **Source** 选择为 **GitHub Actions**。
3. 在 **Actions → GitHub Pages demo** 中选择 **Run workflow**，或再向 `main` 推送前端相关修改。
4. 等待 `build` 与 `deploy` 成功；部署任务会显示最终 URL。

工作流只用 `GITHUB_TOKEN`，无需设置 Secret；不安装数据库、不生成 Prisma 客户端，也不构建后端。PR 只构建并运行演示检查，不发布。部署仅允许 `main`，首次部署如果受环境保护规则限制，需按仓库现有规则处理。

默认地址为 `https://<owner>.github.io/<repository>/`，构建时由 `TATTOO_PAGES_BASE` 指定仓库子路径。若使用 `<owner>.github.io` 仓库或自定义域名根路径，请将工作流中的该值改为 `/`。代码部署沿用 GitHub 官方 [Pages 自定义工作流](https://docs.github.com/en/pages/getting-started-with-github-pages/using-custom-workflows-with-github-pages)和 [Vite 静态部署](https://vite.dev/guide/static-deploy#github-pages)约定。

## 本地开发与预览

需要 Node.js 22.15+（22.x）和 npm 10/11：

```bash
npm ci
npm run dev:demo
```

打开终端中的地址即可，不必启动后端。检查静态产物：

```bash
npm run build:demo
npm run preview:demo
```

默认使用相对资源路径，产物位于 `apps/web/dist-demo`。正常的 `npm run build` 仍生成正式版 `apps/web/dist`，使用真实同源 API，不注入示例数据。

模拟 `/tattoo/` 子路径的构建与浏览器检查（PowerShell）：

```powershell
$env:TATTOO_PAGES_BASE = '/tattoo/'
npm run build:demo
npx playwright install chromium
npx playwright test --config playwright.demo.config.ts
```

`npx vitest run tests/unit/demo.test.ts` 可检查演示数据适配器。浏览器检查覆盖子路径访问、保存刷新、修订历史、微信预览、桌面及手机导航和本地数据读取，也会下载小红书、知乎和掘金的素材包，解压比对文案与图片，并验证平台改写和缺图重试。

要复核已部署的版本，可在 PowerShell 运行以下命令。测试使用独立的浏览器会话在演示站保存示例修订并下载文件。

```powershell
$env:TATTOO_DEMO_URL = 'https://brucewar.cn/tattoo/'
npx playwright test --config playwright.demo.config.ts tests/demo/platform-export.spec.ts
Remove-Item Env:TATTOO_DEMO_URL
```

2026-11-28 本地验证：全部 294 项单元测试、2 项演示浏览器检查、正式与演示前端构建通过；已检查桌面与手机截图，确认子路径的主题脚本和资源无 404，正式构建不含演示数据适配器。

2026-11-28 远程验证：演示实现提交 `2ce0141` 已推送到 `main`，[Pages 工作流](https://github.com/brucewar/tattoo/actions/runs/46133009147)构建、2 项浏览器检查与部署全部成功。两个公网入口均返回 HTTP 200，主题脚本、应用脚本与样式均正常加载；最终域名额外通过 1 项线上浏览器验收，覆盖编辑保存、刷新持久化、修订历史、微信预览、管理页与手机导航，未出现资源 404、页面脚本错误或后端 API 请求。
