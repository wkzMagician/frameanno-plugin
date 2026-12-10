# FrameAnno Integrations & Plugin

Public distribution of FrameAnno integrations: **Agent plugin (skill + MCP)**, **ComfyUI custom node**, and **Chrome / Edge browser extension**. The hosted application's frontend, backend and deployment source live in a separate private repository.

## Repository Structure

- `agent/` — Agent plugin manifests (`.claude-plugin/`, `.codex-plugin/`), MCP configs (`.mcp.json`, `remote.mcp.json`), and `skills/frameanno/SKILL.md`
- `mcp/` — `frameanno-mcp` MCP server source
- `comfyui/` — ComfyUI custom node (`FrameAnno Video Review`)
- `browser-extension/` — Chrome / Edge extension (`FrameAnno Bridge`)

## Claude Code

Set `FRAMEANNO_API_KEY` in the environment used to launch Claude Code (generate a personal key in [FrameAnno](https://frameanno.com)). Do not commit it to configuration files.

```text
/plugin marketplace add wkzMagician/frameanno-plugin
/plugin install frameanno@frameanno-plugins
```

The plugin includes the `frameanno` skill and starts MCP through `npx -y frameanno-mcp` (Node.js 20+). A local checkout can be tested with `claude --plugin-dir /absolute/path/to/frameanno-plugin/agent`.

## Codex and other clients

The `agent/` directory includes `.codex-plugin/plugin.json`, `.mcp.json` and `skills/frameanno/SKILL.md`. Install through a client that supports this manifest. For manual Codex setup, install `agent/skills/frameanno` under `~/.codex/skills/frameanno` and add:

```toml
[mcp_servers.frameanno]
command = "npx"
args = ["-y", "frameanno-mcp"]
env_vars = ["FRAMEANNO_API_KEY"]
tool_timeout_sec = 660
```

See [MCP setup and tools](mcp/README.md) for general JSON configuration.

## Remote MCP (no local Node.js)

Connect to **https://frameanno.com/api/mcp** using **Streamable HTTP** and the header `Authorization: Bearer <your FrameAnno API key>`. See `remote.mcp.json` for a JSON example; environment interpolation depends on the client. In cloud agents, use their secret/header settings. Self-hosted installations use `<site URL>/api/mcp`.

For Codex:

```toml
[mcp_servers.frameanno]
url = "https://frameanno.com/api/mcp"
bearer_token_env_var = "FRAMEANNO_API_KEY"
tool_timeout_sec = 660
```

Remote MCP provides `list_sessions`, `create_review_session_from_url`, `wait_for_review`, `get_review_result`. It uses URLs for video input and image/mask output; it cannot upload or write local files. Credentials are validated for every HTTP request, including after revocation. No OAuth or legacy SSE endpoint is provided.

## ComfyUI Custom Node

Copy [`comfyui/`](comfyui/) to `ComfyUI/custom_nodes/frameanno-comfyui` and restart ComfyUI. Add the **FrameAnno Video Review (HITL)** node and configure your FrameAnno URL and API key. See [`comfyui/README.md`](comfyui/README.md).

## Browser Extension (Chrome / Edge)

Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**, and load [`browser-extension/`](browser-extension/) as an unpacked extension. See [`browser-extension/README.md`](browser-extension/README.md).

## Development

```sh
cd mcp
npm ci
npm run build
npm login --registry=https://registry.npmjs.org
npm publish --access public
```

The package's `prepack` builds the executable before packing/publishing. Only built MCP files, package documentation and the MIT license are published to npm.
