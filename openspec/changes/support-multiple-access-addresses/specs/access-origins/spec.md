## ADDED Requirements

### Requirement: 同时支持局域网与已配置域名

系统 SHALL 允许管理员通过直接局域网入口及已配置的域名入口分别登录与操作，无需切换唯一来源配置。

#### Scenario: 私有 IP 直接访问

- **WHEN** 浏览器通过私有或环回 IP、localhost 访问，写请求的规范 Origin 与实际 Host、端口、协议一致且带有客户端标记
- **THEN** 来源校验允许请求，后续仍按既有身份和业务规则处理

#### Scenario: 域名或反向代理访问

- **WHEN** 写请求来自主来源或经严格校验的显式附加来源，且带有客户端标记
- **THEN** 允许来源校验，不要求管理员停用局域网入口

### Requirement: 保留来源校验边界

系统 SHALL 拒绝不满足可信来源或直接局域网同源条件的写请求。

#### Scenario: 伪造与缺失来源

- **WHEN** 来源为空、null、畸形、外来域名，或仅通过伪造转发头将不同 Host 伪装成局域网来源
- **THEN** 返回 CSRF_REJECTED，不能通过任意 Host、私网段泛化、缺少客户端标记或转发头绕过

#### Scenario: 非法来源配置

- **WHEN** 配置中包含凭据、路径、查询、片段、通配符或歧义字符
- **THEN** 拒绝启动且不输出配置中的秘密值；未配置附加来源的旧部署仍能启动

### Requirement: 各入口维持安全且独立的会话

系统 SHALL 保留 host-only、HttpOnly、SameSite Cookie，并按可信入口协议处理 Secure。

#### Scenario: HTTPS 域名与 HTTP 局域网并用

- **WHEN** 管理员分别从 HTTPS 域名与 HTTP LAN 登录
- **THEN** HTTPS Cookie 保持 Secure，HTTP LAN 能建立自己的会话，退出一方不自动退出另一方

#### Scenario: 共享内容与既有安全功能

- **WHEN** 两个入口的已认证会话读取和保存同一文章
- **THEN** 使用同一数据库和修订规则，保持 TOTP、会话撤销和远程写入确认行为
