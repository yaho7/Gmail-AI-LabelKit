# Google Apps Script 权限、安全架构与平台限制说明

## 一、OAuth 最小权限清单

`src/appsscript.json` 仅申请以下 6 项最小必要权限：

| OAuth Scope | 用途说明 | 为什么不能再缩减 |
|---|---|---|
| `https://www.googleapis.com/auth/gmail.addons.execute` | 运行 Gmail 原生侧边栏插件 | Google Workspace Add-on 必需 |
| `https://www.googleapis.com/auth/gmail.addons.current.message.metadata` | 打开邮件时获取当前邮件 ID 及发件人/主题 | 支持“打开邮件立即手动分类” |
| `https://www.googleapis.com/auth/gmail.modify` | 增量读取 History、读取邮件正文、创建/同步标签、为邮件添加标签及按用户规则修改已读/归档/系统分类 | 后台定时分类与标签操作必需。注：Google 的 `gmail.modify` OAuth 权限范围本身支持读取、撰写与发送邮件，但**本插件代码仅调用读取与标签修改接口，从不调用发送、转发或永久删除邮件接口** |
| `https://www.googleapis.com/auth/script.external_request` | 通过 `UrlFetchApp` 请求用户配置的 HTTPS AI API | 调用 OpenAI 兼容接口必需 |
| `https://www.googleapis.com/auth/script.scriptapp` | 创建与清理每小时定时触发器 | 后台自动化运行必需 |
| `https://www.googleapis.com/auth/script.locale` | 读取用户 Gmail 语言设置 | 实现首次打开自动匹配中英文界面与标签语言 |

**刻意未申请的更宽泛或无关权限**：
- ❌ `https://mail.google.com/`（完全邮箱控制/永久删除）
- ❌ `https://www.googleapis.com/auth/gmail.send`（独立发信权限；插件代码亦从不调用发信 API）
- ❌ `https://www.googleapis.com/auth/gmail.settings.basic`（修改 Gmail 原生过滤器）
- ❌ `https://www.googleapis.com/auth/drive`（Google Drive 文件访问）

---

## 二、核心安全与隐私机制

1. **多用户数据完全隔离与密钥域名绑定**：
   - 所有配置、状态、去重记录、日志和 API Key 均存储在当前用户的 `PropertiesService.getUserProperties()` 中，不同商店用户之间天然隔离，开发者无法查看任何用户的密钥或邮件。
   - API Key 保存时严格绑定到当前配置的 HTTPS 服务商域名（`host`），界面仅脱敏展示（如 `sk-ab****1234`）且永不回填明文；当 Base URL 更换到新域名（包括通过导入配置修改）时，插件拒绝向新域名发送旧密钥，必须由用户重新确认输入。
   - **配置导出/导入采用严格字段白名单**，不会导出 API Key，导入时亦不会继承自动运行状态或第三方授权记录，并按当前邮箱标签名称重新匹配。
2. **严格 HTTPS、SSRF 缓解与禁止未验证重定向**：
   - `Security.assertHttpsUrl` 强制要求 `https://`，拒绝 URL 内嵌凭据（`user:pass@`）、控制字符以及常见内网/保留 IP（`localhost`、私有 IPv4、CGNAT、云元数据 IP、IPv6 链路本地/ULA）。商店版本另受 `appsscript.json` 的 `urlFetchWhitelist` 域名白名单约束。
   - 所有 `UrlFetchApp.fetch` 请求均显式设置 `followRedirects: false`，遇到 301/302/303/307/308 重定向立即阻断，防止 Authorization 头随重定向泄露。
3. **第三方 AI 数据发送前明确用户授权与域名绑定**：
   - 首次引导步骤 1 必须明确勾选同意将精简邮件文本发往自行配置的 AI 服务商域名（`consentedHost`），并通过有效 JSON 输出的连接测试后才允许启用自动分类；切换至新服务商域名或未授权状态下，`Classifier` 拒绝向第三方 AI 上传邮件数据（本地 OTP 安全规则仍可零上传工作）。备用 API 亦须单独授权并绑定域名。
4. **敏感邮件本地保护与发送前全量脱敏（尽力而为规则防护）**：
   - 在正文清洗与截断**之前**先对原始邮件内容、主题与会话上下文执行本地规则识别：常见验证码（OTP / 2FA）、密码重置链接、异常登录安全告警尽量在本地直接归入“账号安全”标签（若已启用）或跳过，避免上传至第三方 AI。
   - 对主题、正文、会话上下文、附件文件名以及最终发送给 AI 的完整 payload 均执行本地脱敏替换（验证码、认证 URL 参数、常见密钥/令牌、卡号）。由于基于规则与正则匹配，不能保证覆盖所有未知格式的敏感文本，建议仍为高敏邮箱/发件人配置排除规则或 `AI/Skip`。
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
     - `StateManager` 内置按 UTF-8 字节长度（上限 7.5 KB，严守 Unicode 字符边界）自动分片存储，具备总存储容量感知与低优先级数据清理，并对关键配置/队列保留损坏恢复备份；
     - `Scheduler` 设有 240 秒单次安全保护、AI 调用前剩余时间预算检查、`LockService.getUserLock()` 统一可重入并发锁以及每日运行时间统计，接近阈值时自动降频或暂停当日后台任务。当 History ID 过期时，采用先记录恢复起点、再在可配置上限内分页补偿扫描的策略，并在超出补偿上限时明确记录截断告警。
4. **商店版本化部署的 `urlFetchWhitelist` 限制**：
   - Google 要求发布到 Marketplace 的 Add-on 必须列出明确的 HTTPS 域名前缀，不允许通配符域名。
   - **应对方案**：商店通用版基于 `models.dev` 同步预置 43 个主流 OpenAI 兼容服务商的官方 HTTPS 前缀；使用私有自建网关的用户可通过个人测试部署或自行在 `appsscript.json` 追加网关域名前缀使用。
