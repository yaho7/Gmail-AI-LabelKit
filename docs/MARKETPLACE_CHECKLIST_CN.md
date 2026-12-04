# Google Workspace Marketplace 上架准备清单

本清单用于指导 **AI LabelKit** 从个人测试部署推进至 Google Workspace Marketplace 公开或域内发布。每一项均需在真实 Google Cloud / Gmail 环境中完成核验后再提交审核。

---

## 一、代码与清单核验（已随仓库就绪）

- [x] 单项目纯原生 Google Workspace Add-on 架构（无独立 Worker、无外部服务器、无跨项目桥接）。
- [x] 多用户隔离：`PropertiesService.getUserProperties()` + `LockService.getUserLock()`。
- [x] `src/appsscript.json` 已声明最小 6 项 OAuth Scopes、Gmail API v1 高级服务、`useLocaleFromApp: true` 及 43 个主流服务商官方 HTTPS `urlFetchWhitelist`。
- [x] 独立品牌 Logo（`assets/logo.svg` / `assets/logo.png`，主色 `#2563EB`，无 Google 官方品牌混淆元素）。
- [x] 首次发送邮件数据至第三方 AI 服务前的明确用户授权开关（`aiDataConsent` 严格绑定 `consentedHost`，备用 API 独立授权）。
- [x] API Key 与服务商域名绑定 + `followRedirects: false` 阻止未验证重定向 + UTF-8 字节安全分片存储 + 全量发送前脱敏与日志脱敏。
- [x] 完整停止自动分类、仅删除插件自身定时触发器、清除 API Key、重置配置及清除全部插件用户数据功能（危险操作带二次确认）。
- [x] 本地自动化测试套件（`npm test`）覆盖核心规则、安全加固、UI 完整性、服务商白名单与审计回归验证。

---

## 二、Google Cloud Project (GCP) 与 OAuth 审核准备（需发布者手动完成）

- [ ] **创建标准 GCP 项目并绑定**：在 Apps Script 项目设置中绑定正式 GCP Project Number（不可使用默认隐藏项目）。
- [ ] **启用必需 API**：在 GCP 控制台启用 `Gmail API` 和 `Google Workspace Marketplace SDK`。
- [ ] **托管正式隐私政策与服务条款网页**：基于 [docs/PRIVACY_POLICY_DRAFT.md](PRIVACY_POLICY_DRAFT.md) 完善联系邮箱与域名后，发布到公开 HTTPS 页面（建议使用独立官网或 GitHub Pages），并填入 OAuth 同意屏幕。
- [ ] **托管正式品牌 Logo**：确认 `src/appsscript.json` 中的 `logoUrl` 指向稳定、公网可访问的 HTTPS PNG 图标（推荐独立域名 CDN 或当前 GitHub 仓库已推送的 `assets/logo.png` 原始链接），另备 128×128 / 32×32 / 220×140 商店宣传图。
- [ ] **OAuth App Verification（公开发布必需）**：
  - `https://www.googleapis.com/auth/gmail.modify` 属于 Google **Restricted Scope（受限权限）**（该 Scope 本身支持读写/发信等操作，需在审核说明中准确区分 Scope 范围与插件实际行为：仅用于读取、标签管理、已读、归档与分类整理，从不调用发信、转发或永久删除接口）。
  - 准备权限说明文案与完整演示视频（英文旁白或字幕，清晰展示 OAuth 同意页、仅读取并添加标签、不删除/不发送邮件、隐私授权与清除数据流程）。
  - 明确声明遵守 **Google API Services User Data Policy（含 Limited Use Requirements）**。
- [ ] **CASA Tier 2 安全评估（公开发布必需）**：
  - 公开上架使用 Restricted Scope 的应用需完成年度 CASA Tier 2 评估（通常需在审核进入安全评估阶段后按 Google 指定授权实验室指引完成）。
  - *注*：若仅在企业/学校 Google Workspace 域内选择 **Private（内部应用）** 发布，通常免除公开 OAuth 审核与 CASA 评估。

---

## 三、Google Workspace Marketplace SDK 商店资料

- [ ] 在 Apps Script 中创建**版本化部署（Versioned Deployment）**，记录 Deployment ID。
- [ ] 在 GCP `Google Workspace Marketplace SDK > App Configuration` 填入 Deployment ID、勾选 Gmail Add-on，并核对 6 项 OAuth Scopes 与 `src/appsscript.json` 100% 一致。
- [ ] 在 `Store Listing` 准备中英文标题、简短描述、详细功能介绍、3–5 张真实 Gmail 侧边栏截图（首页、标签管理、基础设置、当前邮件卡片、3 步引导）、支持链接与隐私政策链接。
- [ ] 在 `Pricing` 明确标注为 **Free（免费，用户自带 AI API Key / BYOK）**。

---

## 四、真实 Gmail 环境发布前必测项

以下项目无法仅靠本地 Mock 替代，上架前必须在真实 Gmail（建议同时测试个人 `@gmail.com` 与 Workspace 账号、明亮与深色主题）中逐项验证：

- [ ] 首次打开插件自动识别中文/英文 `userLocale`，3 步引导中未勾选隐私授权或测试连接失败时无法进入下一步。
- [ ] 真实调用至少 2 家 `urlFetchWhitelist` 内服务商（如 OpenAI、DeepSeek 或 Gemini），验证测试连接、获取模型列表与实际分类。
- [ ] 验证更换 Base URL 域名后未重新输入密钥时被正确拦截并弹出提示。
- [ ] 验证真实 Gmail 标签颜色圆点展示、超过 10 个标签时的分页与筛选、以及标签改名后点击「同步标签」映射保持有效。
- [ ] 验证打开已由 Gmail 原生过滤器打标签的邮件时：不自动触发 AI、准确显示原生过滤状态；点击「试运行」不修改邮件也不创建标签；点击「添加 AI/Skip」后能正常跳过。
- [ ] 验证连续运行 24 小时以上的每小时后台触发器：无新邮件时 0 调用，有新邮件时按 60 秒缓冲正常增量分类，且无重复分类与重复触发器。
- [ ] 验证高并发场景（手动点击「立即检查」与后台触发重叠）并发锁正常工作，侧边栏操作不触发 30 秒超时。
- [ ] 验证「停止自动化并删除触发器」「清除全部 API Key」「清除全部插件用户数据」后触发器归零且再次打开回到初始引导页。
