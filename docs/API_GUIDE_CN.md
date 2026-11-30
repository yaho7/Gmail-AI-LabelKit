# OpenAI 兼容 AI API 配置与使用说明

AI LabelKit 统一采用标准 OpenAI-Compatible `/chat/completions` 非流式接口，不绑定任何模型或服务商。

---

## 一、内置主流服务商参考配置

以下服务商的官方 HTTPS 域名均已内置在商店版 `urlFetchWhitelist` 中，可在插件侧边栏直接选择预设并按需修改：

| 服务商 | 推荐 Base URL | 推荐轻量低成本模型示例 | 说明 |
|---|---|---|---|
| **OpenAI** | `https://api.openai.com/v1` | `gpt-4o-mini` | 支持 JSON Mode 与 `/models` |
| **DeepSeek** | `https://api.deepseek.com/v1` | `deepseek-chat` | 性价比高，支持 JSON Mode |
| **Google Gemini** | `https://generativelanguage.googleapis.com/v1beta/openai` | `gemini-2.5-flash` | 使用 Gemini 官方 OpenAI 兼容端点 |
| **OpenRouter** | `https://openrouter.ai/api/v1` | `openai/gpt-4o-mini` | 聚合多家模型 |
| **SiliconFlow（硅基流动）** | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` | 国内访问稳定，低成本 |
| **阿里云百炼（DashScope）** | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` / `qwen-turbo` | 支持兼容模式 |
| **Groq** | `https://api.groq.com/openai/v1` | `llama-3.3-70b-versatile` | 推理延迟极低 |
| **Mistral / Together / Fireworks / xAI / Moonshot / 智谱 / Perplexity** | 各自官方 HTTPS OpenAI 兼容端点 | 按服务商文档填写 Model ID | 均已在白名单内 |
| **New API / One API / 公网 HTTPS Ollama** | `https://your-domain.com/v1` | 手动填写模型 ID | 个人测试部署可直接使用；版本部署需将该域名前缀加入 `urlFetchWhitelist` |

---

## 二、URL 与接口兼容性说明

1. **自动规范化 Base URL**：无论填写 `https://api.openai.com/v1`、`https://api.openai.com/v1/` 还是 `https://api.openai.com/v1/chat/completions`，程序均会自动去重并拼接为合法的 `/chat/completions`，不会出现重复路径错误。
2. **JSON Mode 自动回退**：若开启 JSON Mode 但所用模型/网关返回 `400` 提示不支持 `response_format: json_object`，插件会自动降级为普通纯文本 JSON 请求并从响应中提取合法 JSON，不会直接判为不可用。
3. **模型列表获取失败不影响使用**：部分网关未实现 `GET /models`，此时可直接在 **Model ID** 输入框手动填写模型名称并点击 **测试连接**。
4. **Token 用量透明统计**：
   - 若接口返回 `usage.prompt_tokens` / `completion_tokens` / `total_tokens`，首页精确统计。
   - 若接口未返回 `usage` 字段，首页明确标注 **未知（接口未返回）**，绝不伪造精确数据。

---

## 三、如何把单封邮件成本压到最低？

- 选用轻量级非推理模型（如 `gpt-4o-mini`、`gemini-2.5-flash`、`deepseek-chat`、`qwen-turbo`），无需思维链推理过程。
- 保持默认正文截断上限 **3000 字符**（可在高级设置中调低至 1500–2000 字符进一步省 Token）。
- 仅启用你实际需要的标签（每封邮件仅发送启用标签的描述）。
- 善用 Gmail 原生过滤器处理固定发件人（例如固定账单发件人直接由原生过滤器打标签，AI 侧自动跳过，**0 Token 消耗**）。
- 可在高级设置中设置 **每日 Token 预算上限**，超出后自动停止当日 AI 调用。

---

## 四、备用 API（默认关闭）

- 备用 API 位于 **设置 > 高级设置 > 备用 API 设置**。
- **默认关闭**，必须由用户同时勾选「明确授权在主 API 故障时发送至备用服务商」与「启用备用 API」并配置备用密钥后才会生效。
- 仅在主 API 发生限流（HTTP 429）、网络异常或服务端故障（HTTP 5xx）时触发回退；主 API 返回认证错误（401/403）时不会静默切换。
