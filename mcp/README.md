# frameanno-mcp

Lightweight MCP server for [FrameAnno](https://frameanno.com) (MIT).

## Setup

```json
{
  "mcpServers": {
    "frameanno": {
      "command": "npx",
      "args": ["-y", "frameanno-mcp"],
      "env": {
        "FRAMEANNO_API_KEY": "fa_your_api_key",
        "FRAMEANNO_URL": "https://frameanno.com"
      }
    }
  }
}
```

## Tools

| Tool | Description |
| :--- | :--- |
| `list_sessions` | List review sessions |
| `create_review_session` | Upload a local `.mp4 / .mov / .webm` video |
| `create_review_session_from_url` | Import a video from a public URL |
| `wait_for_review` | Wait for review submission (default 600s, single call) |
| `get_review_result` | Fetch JSON, Markdown, and optional local image/mask download |

## Remote MCP (Streamable HTTP)

Connect to `https://frameanno.com/api/mcp` with `Authorization: Bearer <FRAMEANNO_API_KEY>`. Supports URL-based sessions (`list_sessions`, `create_review_session_from_url`, `wait_for_review`, `get_review_result`).

## Client Timeout (Recommended: 660s)

- **Claude Code**: `"timeout": 660000`
- **Antigravity**: `"timeoutSeconds": 660`
- **Codex**: `tool_timeout_sec = 660`

## Development

```bash
cd mcp
npm ci && npm run build
npm publish --access public
```
