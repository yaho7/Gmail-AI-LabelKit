# AI LabelKit

**Smart Labels. Clean Inbox.**

[English README](README.md) | [安装部署指南](docs/DEPLOYMENT_CN.md) | [商店上架清单](docs/MARKETPLACE_CHECKLIST_CN.md) | [隐私政策草案](docs/PRIVACY_POLICY_DRAFT.md)

**AI LabelKit – Smart Email Labeling** 是一款轻量化、低成本、面向 **Google Workspace Marketplace 通用上架** 的 **Gmail 纯原生 AI 语义标签插件**。

只需部署 **1 个 Google Apps Script 项目**，完全运行在 Google 云端，无需自建服务器、无需独立 Worker、无需外部数据库，作为 Gmail 原生过滤器的智能语义补充工具长期自动运行。

## 核心特性

- **原生极简 UI/UX 2.0（`CardService`）**：
  - 独立品牌标识（主色 `#2563EB`，兼顾 Gmail 明亮与深色主题，[assets/logo.svg](assets/logo.svg) / [assets/logo.png](assets/logo.png)）。
  - **首页**：轻量仪表盘，展示真实运行状态（正常运行 / 已暂停 / 未配置 / API 异常 / 密钥域名变更 / 待授权 / 额度不足）、频率、上次运行、下次预计时间（估算）、今日统计与最近记录。
  - **标签页**：同步 Gmail 现有标签及实际标签颜色，支持按启用状态筛选与分页浏览、独立详情卡片编辑，以及独立的模式/推荐配置卡片。
  - **设置页**：基础设置极简聚焦（Base URL、脱敏且绑定域名的 API Key、Model ID、测试连接、获取模型、频率、语言），7 项高级工具（历史整理、Token 用量与预算、隐私与安全、运行日志、备用 API、导入导出、重置与清除数据）均采用独立二级卡片。
  - **当前邮件上下文卡片**：打开邮件绝不自动调用 AI；清晰展示已有标签、原生过滤器状态、最近分类结果与是否需回复/行动，支持立即分类/重新分析、零副作用试运行及一键添加 `AI/Skip` 排除标签。
- **生产级可靠性与安全加固**：
  - **可恢复 History API 分页与背压队列**：仅在全部分页完成且新增 Message ID 持久化后才提交 `historyId`，队列满载或执行超时时绝不静默丢弃邮件。
  - **交互与后台双时间预算**：侧边栏交互操作控制在 18 秒安全预算内，后台每小时触发器使用 240 秒预算，所有分类入口统一实施 `LockService.getUserLock()` 并发锁与 Message ID 去重。
  - **严格 AI 输出校验**：要求全部安全判断字段存在且类型正确；字段缺失、解析异常或包含未知标签 ID 时强制降级为仅分类，严禁自动已读与归档。
  - **密钥域名绑定与防重定向**：API Key 与服务商域名绑定（更换域名须重新确认密钥），所有请求禁用未验证 HTTP 重定向（`followRedirects: false`），强化防 SSRF 校验与日志脱敏。
  - **明确第三方 AI 数据授权与完整清除能力**：发送邮件语义至第三方 AI 前必须经过用户明确授权；提供停止自动分类、删除定时触发器、清除全部 API Key、重置配置及彻底清空插件用户数据功能（危险操作需二次确认）。
  - **零副作用试运行**：试运行模式绝不修改 Gmail 邮件，也绝不创建任何 Gmail 标签。
- **完整中英文 i18n**：自动识别 Gmail 语言，界面、默认标签名称、语义描述及 AI 分类依据与用户语言一致。

## 本地自动化测试与 CI

零外部 npm 依赖（需 Node.js >= 18），仓库已配置 [GitHub Actions CI](.github/workflows/ci.yml) 在 Node 20/22 自动运行 manifest 校验与 32 项自动化测试：

```bash
npm test
```

## 文档导航

- [安装部署与商店上架教程](docs/DEPLOYMENT_CN.md)
- [Google Workspace Marketplace 上架准备清单](docs/MARKETPLACE_CHECKLIST_CN.md)
- [隐私政策草案（中英文）](docs/PRIVACY_POLICY_DRAFT.md)
- [权限、安全与平台限制说明](docs/PERMISSIONS_AND_SECURITY_CN.md)
- [OpenAI 兼容 API 配置与服务商说明](docs/API_GUIDE_CN.md)
- [常见错误与排查方法](docs/TROUBLESHOOTING_CN.md)
- [更新日志](CHANGELOG.md)
