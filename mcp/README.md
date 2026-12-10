# frameanno-mcp

FrameAnno 的轻量开源 MCP Server（MIT），用于把本地 AI Agent（Claude Code、Cursor、Antigravity 等）与 FrameAnno 逐帧视频批注台连接成一个 Human-in-the-Loop 审阅闭环。

## 配置方式

1. 在 FrameAnno 网页右上角点击 **API Key** 图标，生成以 `fa_` 开头的个人密钥。
2. 在 MCP 客户端配置中添加：

```json
{
  "mcpServers": {
    "frameanno": {
      "command": "npx",
      "args": ["-y", "frameanno-mcp"],
      "env": {
        "FRAMEANNO_API_KEY": "fa_你的_API_Key",
        "FRAMEANNO_URL": "https://你的FrameAnno地址"
      }
    }
  }
}
```

## 提供的工具

- **`list_sessions(review_status?, limit?)`**：列出当前账号下的审阅会话（包含用户在网页端手动上传并批注的项目）。
- **`create_review_session(video_path, title?, duration_sec?, callback_url?, callback_secret?)`**：将本地 `.mp4 / .mov / .webm` 分片上传到 FrameAnno，返回审阅链接与 `session_id`。
- **`create_review_session_from_url(video_url, title?, callback_url?, callback_secret?)`**：通过公网视频 URL 单步导入创建审阅会话。
- **`wait_for_review(session_id, timeout_sec?)`**：只调用一次，默认总等待 600 秒（最大 600）；内部每段 HTTP 长轮询最多 60 秒，等待用户在网页或 iPad 上完成圈画并点击「提交给 AI」。
- **`get_review_result(session_id, download_dir?)`**：拉取结构化批注 JSON、实体归一化坐标、Markdown 说明以及原图 / 带编号标注图 / 二值 Mask；传入 `download_dir` 时自动落盘到本地目录。

## 远程 MCP（无需本地 Node.js）

云端 Agent 使用 Streamable HTTP 连接 `https://frameanno.com/api/mcp`，请求头配置 `Authorization: Bearer fa_你的_API_Key`。自建站点使用 `<站点 URL>/api/mcp`。

远程提供 `list_sessions`、`create_review_session_from_url`、`wait_for_review`、`get_review_result`。视频通过公网 URL 输入，图片和 Mask 通过签名 URL 输出；不提供本地上传工具和 `download_dir`。每个 HTTP 请求独立验证密钥，无需保存 MCP Session ID。

## 插件（skill + MCP）

公开仓库：[wkzMagician/frameanno-plugin](https://github.com/wkzMagician/frameanno-plugin)。包含 Claude Code marketplace、Codex 插件清单和 `frameanno` skill。应用源码保存在独立私有仓库。

## 本地开发与发布

```bash
cd mcp
npm install
npm run build
# 发布到 npm
npm login --registry=https://registry.npmjs.org
npm publish --access public
```


## 等待与恢复约定

创建后必须在 agent 对话里保留并展示 `review_url`，设备推送仅为补充。随后只调用一次 `wait_for_review`，默认总等待 10 分钟。用户提交后返回批注结果，开启自动回调时也会在剩余时间内等待本机验签。超时会返回 `wait_status: timed_out`；如果 harness 取消调用，结果消息可能被 harness 丢弃，但不会删除服务端会话或批注。不要自动反复调用等待。用户可将 FrameAnno 提交成功页的「复制继续提示」发回原对话，再调用 `get_review_result(session_id)` 继续原任务。会话仍遵守项目原有保留期。

两个创建工具的 `callback_url` 和 `callback_secret` 均为可选，默认不配置。提供 URL 时必须同时提供 8–128 位密钥；本地上传透传为 `/uploads` 的 `callbackUrl` / `callbackSecret`，URL 导入使用 `/v1/sessions` 的同名 snake_case 参数。提交后服务端向公网接收端发送 HMAC-SHA256 签名 Webhook。是否能自动恢复 agent，由接收方及其 harness 决定。

### 本地 MCP 自动回调

安装 `cloudflared` 并加入 `PATH`，也可通过 `FRAMEANNO_CLOUDFLARED_PATH` 指定可执行文件路径。用本地 stdio MCP 调用任一创建工具时传 `auto_callback: true`，本地 MCP 会启动临时 Cloudflare Quick Tunnel，为该会话生成回调地址和签名密钥。已填写的 `callback_url` 优先使用。

创建会话后，接收端最多等待 15 分钟。请在这期间保持本地 MCP 运行。`wait_for_review` 和 `get_review_result` 返回的 `local_callback_status: verified` 表示本机已验签，`pending` 表示还没收到有效回调，`expired` 表示接收期已结束，`unavailable` 表示隧道已中断。审阅提交状态单独通过 `review_status` 表示。当前进程会短期保留这些接收状态。远程 `/api/mcp` 使用调用方提供的公网回调地址。

## Harness 超时

外层 MCP 调用需要比 600 秒更长的超时，建议 660 秒（包含通信余量）。内部 60 秒分段不会重置 harness 的总调用计时。

- Claude Code：在对应 `.mcp.json` 服务器条目设置 `"timeout": 660000`（毫秒）。
- Antigravity：在对应 `mcp_config.json` 服务器条目设置 `"timeoutSeconds": 660`。
- Codex：在 `[mcp_servers.frameanno]` 中设置 `tool_timeout_sec = 660`。
- Cursor：公开文档尚未建立可依赖的 10 分钟配置保证，需在实际版本验证；提前停止时使用继续提示恢复。

客户端的超时配置可能随版本变化；若提前停止，使用提交成功页的继续提示恢复。
