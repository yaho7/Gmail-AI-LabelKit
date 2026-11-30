# Google Apps Script 权限、安全架构与平台限制说明

## 一、OAuth 最小权限清单

`src/appsscript.json` 仅申请以下 6 项最小必要权限：

| OAuth Scope | 用途说明 | 为什么不能再缩减 |
|---|---|---|
| `https://www.googleapis.com/auth/gmail.addons.execute` | 运行 Gmail 原生侧边栏插件 | Google Workspace Add-on 必需 |
| `https://www.googleapis.com/auth/gmail.addons.current.message.metadata` | 打开邮件时获取当前邮件 ID 及发件人/主题 | 支持“打开邮件立即手动分类” |
| `https://www.googleapis.com/auth/gmail.modify` | 增量读取 History、读取邮件正文、创建/同步标签、为单封邮件添加标签或修改已读/归档 | 后台定时分类与标签操作必需；且该权限**不含**永久删除邮件、发送邮件、修改 Gmail 过滤器能力 |
| `https://www.googleapis.com/auth/script.external_request` | 通过 `UrlFetchApp` 请求用户配置的 HTTPS AI API | 调用 OpenAI 兼容接口必需 |
| `https://www.googleapis.com/auth/script.scriptapp` | 创建与清理每小时定时触发器 | 后台自动化运行必需 |
| `https://www.googleapis.com/auth/script.locale` | 读取用户 Gmail 语言设置 | 实现首次打开自动匹配中英文界面与标签语言 |

**刻意未申请的高危权限**：
- ❌ `https://mail.google.com/`（完全邮箱控制/永久删除）
- ❌ `https://www.googleapis.com/auth/gmail.send`（发送/转发邮件）
- ❌ `https://www.googleapis.com/auth/gmail.settings.basic`（修改 Gmail 原生过滤器）
- ❌ `https://www.googleapis.com/auth/drive`（Google Drive 文件访问）

---

## 二、核心安全与隐私机制

1. **多用户数据完全隔离与密钥域名绑定**：
   - 所有配置、状态、去重记录、日志和 API Key 均存储在当前用户的 `PropertiesService.getUserProperties()` 中，不同商店用户之间天然隔离，开发者无法查看任何用户的密钥或邮件。
   - API Key 保存时严格绑定到当前配置的 HTTPS 服务商域名（`host`），界面仅脱敏展示（如 `sk-ab****1234`）且永不回填明文；当 Base URL 更换到新域名（包括通过导入配置修改）时，插件拒绝向新域名发送旧密钥，必须由用户重新确认输入。
   - **配置导出功能递归剔除所有敏感字段**，绝不会导出 API Key。
2. **严格 HTTPS、防 SSRF 与禁止未验证重定向**：
   - `Security.assertHttpsUrl` 强制要求 `https://`，禁止 URL 内嵌凭据（`user:pass@`）、控制字符以及 `localhost` / IPv4 内网与 CGNAT（`100.64.0.0/10`）/ 云元数据 IP / IPv6 链路本地与 ULA 地址。
   - 所有 `UrlFetchApp.fetch` 请求均显式设置 `followRedirects: false`，遇到 301/302/303/307/308 重定向立即阻断，防止 Authorization 头随重定向泄露。
3. **第三方 AI 数据发送前明确用户授权**：
   - 首次引导步骤 1 必须明确勾选同意将精简邮件文本发往自行配置的 AI 服务商，并通过连接测试后才允许启用自动分类；未授权状态下 `Classifier` 拒绝向任何第三方 AI 上传邮件数据（本地 OTP 安全规则仍可零上传工作）。
4. **敏感邮件本地保护与脱敏**：
   - 默认开启本地规则识别：验证码（OTP / 2FA）、密码重置链接、异常登录安全告警在本地直接归入“账号安全”标签（若已启用）或跳过，**正文不上传第三方 AI 服务商**。
   - 即使普通邮件包含局部验证码、令牌链接、密钥字符串或银行卡号，发送前也会进行本地脱敏替换。
5. **Prompt Injection 防护、严格输出校验与规则引擎最终裁决**：
   - 所有来自邮件的发件人、主题、正文、附件文件名均被包裹在不可信数据定界符内，并中和逃逸标签。
   - AI 仅输出分类 JSON 建议，无权直接操作 Gmail。所有安全判断字段（`priority`、`requires_action`、`requires_reply`、`requires_attention`、`uncertain`、`reason`、`label_ids`）必须全部存在且类型正确；字段缺失、类型错误、解析失败或返回任意未知标签 ID 时，强制降级为仅分类，禁止自动已读与归档。
6. **不上传附件内容、日志脱敏与完整数据清除**：
   - 仅提取附件文件名，绝不下载或上传附件字节内容。
   - 运行日志仅保存脱敏后的元信息与分类结果（自动脱敏 `Bearer`、`sk-`、`sk-or-v1-`、`gsk_`、`AIza`、`ghp_`、`api_key=`、`token=` 等凭据），绝不保存邮件正文、完整 Prompt 或密钥，并按保留天数与条数上限自动清理。
   - 提供「停止自动分类并删除触发器」「清除全部 API Key」「重置配置」「清除全部插件用户数据」完整生命周期控制（危险操作需显式确认）。

---

## 三、Google 平台实际限制与工程应对（如实说明）

1. **Google Workspace Add-on 定时触发器最小间隔为 1 小时**：
   - 官方 `ClockTriggerBuilder` 在 Workspace Add-on 中仅支持 `everyHours(n)`（最小每 1 小时一次），不支持分钟级定时触发。
   - **应对方案**：后台采用每小时自动分类（可选 1/2/4/6/12/24 小时），并在用户打开邮件时提供侧边栏“立即 AI 分类此邮件”与首页“立即检查新邮件”入口，兼顾即时需求与单项目极简架构。
2. **Google 未提供原生过滤器执行完成回调事件**：
   - **应对方案**：自动检查对新邮件实施默认 **60 秒缓冲窗口**（注意：这并非 Google 官方承诺的过滤器完成保证时间，而是降低竞态概率的工程缓冲），并在调用 AI 前与写入 Gmail 前两次读取实时标签状态；同时提供 `AI/Skip` 标签供原生过滤器显式排除。
3. **Apps Script 每日触发器运行时间与 Properties 存储限额**：
   - 个人 `@gmail.com` 账号每日触发器总运行额度为 **90 分钟**（Workspace 账号为 **6 小时**），单次执行上限 **6 分钟**；`PropertiesService` 单键上限 **9 KB**、单库上限 **500 KB**。
   - **应对方案**：
     - `StateManager` 内置 7 KB 自动分片存储，并对已处理 Message ID 与日志做条数/天数上限自动清理；
     - `Scheduler` 设有 240 秒单次安全保护、`LockService.getUserLock()` 并发锁以及每日运行时间统计，接近阈值时自动降频或暂停当日后台任务。
4. **商店版本化部署的 `urlFetchWhitelist` 限制**：
   - Google 要求发布到 Marketplace 的 Add-on 必须列出明确的 HTTPS 域名前缀，不允许通配符域名。
   - **应对方案**：商店通用版预置 14 家主流 OpenAI 兼容服务商的官方 HTTPS 前缀；使用私有自建网关（New API / One API / 私有 Ollama）的用户可通过个人测试部署或自行在 `appsscript.json` 追加网关域名前缀使用。
