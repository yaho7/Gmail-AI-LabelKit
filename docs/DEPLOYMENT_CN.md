# AI LabelKit 安装部署与上架商店教程

本教程涵盖两种完整场景：
1. **个人安装 / 测试部署（免费、5 分钟上手，支持任意自定义 HTTPS AI 接口）**
2. **Google Workspace Marketplace 通用商店上架部署（面向公开发布或企业域内分发）**

---

## 一、准备工作

1. 一个 Google 账号（个人 `@gmail.com` 或 Google Workspace 企业账号均可）。
2. 一个 OpenAI 兼容的 AI API 密钥（如 OpenAI、DeepSeek、Google Gemini、OpenRouter、SiliconFlow、阿里云百炼、Groq 等）。
3. 可选：如需命令行推送代码，可安装 Node.js >= 18 和 `@google/clasp`。

---

## 二、方式 A：网页端手动部署（最简单，适合个人安装测试）

### 第 1 步：创建 Apps Script 项目

1. 打开 [Google Apps Script](https://script.google.com/)，点击 **新建项目**。
2. 将项目重命名为 `AI LabelKit`。
3. 点击左侧 **项目设置（齿轮图标）**，勾选 **在编辑器中显示“appsscript.json”清单文件**。

### 第 2 步：启用 Gmail API 高级服务

1. 点击编辑器左侧 **服务（+）**。
2. 在列表中选择 **Gmail API**，标识符保持默认 `Gmail`，版本选择 `v1`，点击 **添加**。

### 第 3 步：复制源代码

1. 将本仓库 `src/appsscript.json` 的内容完整覆盖到编辑器中的 `appsscript.json`。
   - **提示（个人自建网关用户）**：如果你使用自建 New API / One API / 公网 HTTPS Ollama，可在测试部署阶段删除 `urlFetchWhitelist` 字段，或将你的网关域名（如 `"https://your-gateway.example.com/"`）加入 `urlFetchWhitelist`。
2. 在编辑器中依次创建以下 `.gs` 文件，并将本仓库 `src/` 目录下对应文件内容复制进去：
   - `Code.gs`
   - `I18n.gs`
   - `UITheme.gs`
   - `HomeUI.gs`
   - `LabelsUI.gs`
   - `SettingsUI.gs`
   - `Scheduler.gs`
   - `GmailService.gs`
   - `AIService.gs`
   - `Classifier.gs`
   - `LabelManager.gs`
   - `MailPreprocessor.gs`
   - `RuleEngine.gs`
   - `ConfigManager.gs`
   - `Security.gs`
   - `StateManager.gs`
   - `UsageManager.gs`
   - `Logger.gs`
3. 点击顶部 **保存（Ctrl/Cmd + S）**。

### 第 4 步：测试部署并安装到自己的 Gmail

1. 点击右上角 **部署 > 测试部署**。
2. 在弹出窗口中，确认应用类型为 **Google Workspace 插件**，点击 **安装**。
3. 刷新你的 [Gmail 网页版](https://mail.google.com/)。
4. 在右侧边栏找到 **AI LabelKit** 图标并点击。
5. 首次打开会弹出权限授权提示，点击 **授权访问** 并同意所需权限（个人未验证应用可能显示“Google 未验证此应用”，点击左下角 **高级 > 转至 AI LabelKit** 即可）。

---

## 三、方式 B：使用 clasp 本地开发与部署

```bash
# 1. 安装 clasp 并登录 Google 账号
npm install -g @google/clasp
clasp login

# 2. 在项目根目录创建新的 Apps Script 项目（注意：clasp create 会覆盖默认 appsscript.json，建议先备份 src/appsscript.json，创建后再恢复并推送）
cp src/appsscript.json /tmp/appsscript.json.bak
clasp create --type standalone --title "AI LabelKit" --rootDir ./src
cp /tmp/appsscript.json.bak src/appsscript.json

# 3. 推送全部代码与 manifest 到 Google 云端（强制覆盖远端默认 manifest）
clasp push -f

# 4. 打开 Apps Script 编辑器执行测试部署或版本部署
clasp open
```

---

## 四、首次使用 3 步向导（在 Gmail 侧边栏内完成）

1. **第 1 步：连接 AI**
   - 确认界面语言（默认自动匹配你的 Gmail 语言，可手动切换简体中文 / English）。
   - 选择 AI 服务商预设或手动填写 HTTPS Base URL、API Key 与 Model ID。
   - 点击 **测试连接并继续**。
2. **第 2 步：初始化标签**
   - 默认推荐 **混合模式（Hybrid）**，自动读取你现有的 Gmail 标签并推荐相似映射，同时列出建议补充的通用标签（按你所选语言生成中文、英文或双语名称）。
   - 勾选确认需要创建的标签后点击 **确认标签方案并继续**。
3. **第 3 步：启动自动分类**
   - 点击 **启动自动分类**。
   - 插件会记录当前邮箱的 `historyId` 作为增量起点（**不会自动扫描历史邮件**），并创建每 1 小时运行一次的原生后台触发器，所有标签默认均为 **仅分类**。

---

## 五、上架 Google Workspace Marketplace（通用商店版发布流程）

本项目的单项目架构、`UserProperties` 多用户隔离、`urlFetchWhitelist` 白名单与双语 i18n 均已按商店发布规范设计。上架商店需完成以下官方流程：

### 1. 绑定标准 Google Cloud Project (GCP)

1. 在 [Google Cloud Console](https://console.cloud.google.com/) 创建正式 GCP 项目。
2. 在 GCP 项目中启用以下 API：
   - **Gmail API**
   - **Google Workspace Marketplace SDK**
3. 在 Apps Script 编辑器 **项目设置 > Google Cloud Platform (GCP) 项目** 中点击 **更改项目**，填入你的 GCP 项目编号（Project Number）。

### 2. 配置 OAuth 同意屏幕（OAuth Consent Screen）

1. 在 GCP 控制台进入 **APIs & Services > OAuth consent screen**。
2. 填写应用名称（`AI LabelKit – Smart Email Labeling`）、支持邮箱、开发者联系信息、隐私政策 URL、服务条款 URL 与应用图标。
3. 添加本插件 `src/appsscript.json` 中声明的 6 个最小 OAuth Scopes。

### 3. 检查 `urlFetchWhitelist` 与版本化部署

- Google Workspace Add-on 创建**版本化部署（Versioned Deployment）**时，必须显式声明 `urlFetchWhitelist`（且仅支持明确的 `https://domain/` 前缀，不支持通配符）。
- 本仓库 `src/appsscript.json` 已预置 OpenAI、DeepSeek、Google Gemini、OpenRouter、SiliconFlow、阿里云百炼、Groq、Mistral、Together、Fireworks、xAI、Moonshot、智谱、Perplexity 的官方 HTTPS 前缀。
- 在 Apps Script 编辑器中点击 **部署 > 新建部署 > Google Workspace 插件**，填写版本号 `v0.1.0` 并复制 **Deployment ID**。

### 4. 配置 Google Workspace Marketplace SDK

1. 在 GCP 控制台打开 **Google Workspace Marketplace SDK > App Configuration**：
   - Visibility：选择 **Public**（公开发布）或 **Private**（仅限组织域内使用）。
   - Integrations：勾选 **Google Workspace Add-on**，填入上一步的 **Deployment ID**。
   - OAuth Scopes：与 `appsscript.json` 保持完全一致。
2. 在 **Store Listing** 页面填写中英文商店简介、产品截图（Home / Labels / Settings / Contextual 卡片）、隐私政策与支持链接。

### 5. OAuth 审核与限制级权限说明（重要）

- 本插件需要 `https://www.googleapis.com/auth/gmail.modify` 权限以读取邮件并添加标签 / 标记已读 / 归档。
- 根据 Google 官方政策，`gmail.modify` 属于 **Restricted Scope（受限权限）**：
  - **组织内部私有发布（Private / Domain-only）**：通常无需公开 OAuth 审核与 CASA 评估，管理员可直接域内安装。
  - **面向公众上架 Marketplace（Public）**：必须通过 Google OAuth App Verification（需提交权限用途演示视频、隐私政策）以及年度 **CASA Tier 2** 安全评估。
