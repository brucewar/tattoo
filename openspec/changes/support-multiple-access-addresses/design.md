# 多地址访问设计

主来源和附加来源使用同一严格 HTTP(S) origin 校验，拒绝凭据、路径、查询、片段、通配符和歧义字符，规范化并去重。现有单来源配置保持兼容。

自动局域网路径仅接受规范化的私有/环回 IP 或 localhost，且 Origin 的主机与端口必须等于实际 Host，协议必须等于实际请求协议。校验不进行 DNS 查询，不根据 X-Forwarded-Host、X-Forwarded-Proto 或任意可伪造转发头放行；普通公网域名仍通过显式来源清单信任。main.ts 的 trust proxy=false 保持不变。

所有写请求仍需要 X-Tattoo-Request: 1；空来源、null、畸形或外来来源继续拒绝。前端继续使用相对 /api/v1 与 same-origin credentials，不开放跨站 CORS。私网浏览器入口的允许不影响 SourceReader 的 SSRF 策略。

Cookie 继续使用 HttpOnly、SameSite=Strict、原有 Path 和 host-only 作用域。根据已经通过 Guard 的入口协议选择 Secure，HTTPS 不降级；HTTP LAN 不因主来源是 HTTPS 而无法保存 Cookie。两个主机分别登录，使用不同会话；切换入口不共享 Cookie，也不自动退出另一入口。现有显式 Cookie 安全配置保留兼容。

发布为独立修复镜像。已有 NAS 升级保留原主来源、端口、桥接网络、主密钥与卷，仅更换应用镜像；直接局域网 IP 不需额外登记。公网上的连接拒绝与应用来源拒绝分别记录。
