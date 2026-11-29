# Tattoo Logo 提案 v1

方向：**叠印 T**。厚实的 T 字轮廓与右侧负形切口，呼应 Tattoo 的“留下印记”，也连接资料整理、编辑与作品定稿。

![Tattoo Logo 提案](./tattoo-logo-proposal.png)

## 文件

- `tattoo-logo-proposal.png`：主字标组合、深底反白和图标应用的整体提案。
- `tattoo-mark-concept.png`：独立符号的透明背景 PNG 概念稿。
- `prompts.json`：内置 image_gen 生成与修订所用的提示词。

## 视觉原则

- 一个厚实轮廓、一处负形变化，保持 T 的可识别度。
- 深墨绿 `#263D31`、纸白 `#F4F6F5`，字标圆点辅以鼠尾草绿 `#648976`；这些值是后续正式制作的目标色。
- 符号与 `Tattoo.` 字标组合用于宽幅空间，独立符号用于图标。

## 状态

2026-11-29，用户确认正式接入。保留本目录的原始栅格提案作为方向参考；应用使用按同一宽 T、圆角与右侧切口重建的[单色 SVG](../../../apps/web/src/assets/tattoo-mark.svg)，通过共享 Brand 接入登录、启动和桌面/手机导航，深色界面反白。

[SVG favicon](../../../apps/web/public/favicon.svg)采用墨绿底、纸白图形，并提供 16/32px PNG 与 180px Apple touch icon。执行 `node scripts/generate-brand-icons.mjs` 从 SVG 母版生成图标，需要已安装项目的 Playwright Chromium。图标地址跟随 Vite 基础路径，兼容 Pages 演示。
