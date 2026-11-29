# 多地址访问修复验证

日期：2026-11-29（Asia/Shanghai）。范围见[访问地址说明](ACCESS-ADDRESSES.md)和[OpenSpec](../openspec/changes/support-multiple-access-addresses/proposal.md)。

## 本地证据

- 原实现的真实 API 回归先复现第二个入口登录返回 CSRF_REJECTED；修复后同一测试通过。
- 全量单元 374 / 374，通过。覆盖来源解析、直接 LAN 同源、白名单、伪造 Host/转发头拒绝、入口 Cookie 和初始化配置不再强制全局 Cookie 标记。
- 真实 PostgreSQL/API 定点检查 36 / 36，通过。其中多地址 17 项、原账户安全 19 项：两个主机分别登录、host-only Cookie、共享文章修订、单独退出、HTTPS 主来源与 HTTP LAN 并用，以及 TOTP 和会话撤销。
- 全项目类型、格式、OpenSpec 严格校验通过；Linux/amd64 生产镜像构建通过。
- Docker 基础部署与完整备份恢复检查通过，保留密钥、内容与图片，清除旧会话及一次性材料，冻结旧任务。最终配置生成脚本另外在最终镜像内验证 HTTP/HTTPS 两种主来源，不生成强制 Secure 标志。

本地测试使用随机 schema、临时目录和合成凭据；Docker 检查使用隔离项目。没有使用真实模型、微信或 Tavily。Windows 首次类型检查与实际 API 并行时，Prisma 引擎 DLL 被占用；停止测试进程后按顺序复跑类型检查通过，该环境错误未计为通过。

## 发布与部署边界

本地运行不能替代远程发布与 NAS 实机结果。CI、镜像发布、源提交和准确 digest 以[对应标签流水线](https://github.com/brucewar/tattoo/actions?query=branch%3Av0.1.0-rc.3)为准；目标机器的升级报告另行核对。

本修复不迁移数据库、不更改默认转发信任，也不改变资料抓取的私网地址限制。网络端口连接失败和应用来源拒绝分开验收，不将允许局域网来源当作端口转发已配置的证据。
