# AI LabelKit（AI 邮件标签助手）

**Your Mail. Your Rules. Your AI.**

[English README](README.md) | [安装部署与上架指南](docs/DEPLOYMENT_CN.md)

**AI LabelKit – Smart Email Labeling** 是一款轻量化、低成本、面向 **Google Workspace Marketplace 通用上架** 的 **Gmail 纯原生 AI 语义标签插件**。

只需部署 **1 个 Google Apps Script 项目**，完全运行在 Google 云端，无需自建服务器、无需跨项目通信、无需额外软件订阅，通过大语言模型理解邮件语义，作为 Gmail 原生过滤器的智能补充工具。

## 核心能力

- **纯原生 Gmail 侧边栏插件**：使用 Google `CardService` 构建，仅保留「首页 / 标签 / 设置」三个简洁页面，首次安装 3 步完成配置。
- **单项目云端运行（每小时自动分类）**：严格遵循 Google Workspace Add-on 官方触发器规范，默认每 1 小时通过 Gmail History API 增量检测新邮件（可选 1/2/4/6/12/24 小时）；无新邮件时 **0 次 AI 调用**。
- **打开邮件即刻手动分类**：在 Gmail 中打开任意邮件时，侧边栏自动展示当前邮件卡片，支持一键立即分类或试运行预览。
- **一键历史邮件批量分类**：支持按时间范围、标签、搜索条件与数量上限手动分批分类，支持试运行、暂停/恢复与失败重试，默认仅打标签不改动已读与归档状态。
- **通用 OpenAI 兼容 API**：不绑定模型与服务商，支持 OpenAI、DeepSeek、Google Gemini、OpenRouter、SiliconFlow、阿里云百炼、Groq 等主流兼容接口，内置预设、测试连接、模型列表获取与 JSON Mode 自动兼容回退。
- **完整中英文 i18n 与语言联动标签**：自动识别用户 Gmail 语言（简体中文 / English），初始化默认标签及语义描述与用户语言一致；切换语言后默认标签名称、描述及 AI 分类理由同步本地化。
- **Gmail 原生过滤器优先 + 程序规则引擎兜底**：
  - 默认 60 秒处理缓冲 + 调用 AI 前/执行前双重状态校验。
  - 自动跳过已有用户内容标签、已归档、垃圾箱/垃圾邮件、`AI/Skip` 及已处理邮件；不会因 `IMPORTANT` / `UNREAD` / `CATEGORY_*` 等系统标签误判。
  - 每个标签支持「仅分类（默认）/ 静默通知 / 自动处理」三级，多标签冲突自动取最保守策略；涉及安全、付款到期、故障告警、截止日期、需回复/需行动或判断不确定时强制保留收件箱。
  - 验证码与密码重置等敏感邮件支持本地识别，不上传正文至第三方 AI。
  - 绝不删除、发送、转发邮件，不删除用户原有标签，不修改原生过滤器，不将已归档邮件放回收件箱。
- **Token 成本优化与透明统计**：自动清理 HTML、引用回复、签名、营销页脚及长追踪参数，仅传启用标签与附件文件名；如实区分 API 返回的精确 Token 与未知用量，绝不伪造统计。

## 为什么采用单项目每小时架构？

Google Workspace Add-on 官方限制可安装定时触发器的最小频率为 **每 1 小时一次（`everyHours(1)`）**。采用纯原生单项目架构后：

- 彻底取消独立后台 Worker、跨项目通信、Web App 暴露和多余权限；
- 直接使用 `PropertiesService.getUserProperties()` 与 `LockService.getUserLock()` 实现多用户天然隔离，完全符合 Google Workspace Marketplace 商店上架架构规范；
- 日常后台每小时自动整理，紧急邮件打开即可在侧边栏一键立即分类，兼顾极简部署、低额度消耗与商店通用性。

## 本地自动化测试

无需安装第三方 npm 依赖（需 Node.js >= 18）：

```bash
npm test
```

## 完整文档

- [安装部署、个人测试与商店上架教程](docs/DEPLOYMENT_CN.md)
- [Google Apps Script 权限、安全与平台限制说明](docs/PERMISSIONS_AND_SECURITY_CN.md)
- [OpenAI 兼容 API 配置与服务商说明](docs/API_GUIDE_CN.md)
- [常见错误与排查方法](docs/TROUBLESHOOTING_CN.md)
- [更新日志](CHANGELOG.md)
