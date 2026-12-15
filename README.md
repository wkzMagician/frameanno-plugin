<p align="center">
  <a href="https://frameanno.com">
    <img src="assets/banner.svg" alt="FrameAnno" width="100%" />
  </a>
</p>

<p align="center">
  <a href="https://frameanno.com"><strong>frameanno.com</strong></a> &nbsp;/&nbsp;
  <a href="https://frameanno.com/docs">Docs</a> &nbsp;/&nbsp;
  <a href="agent/">Agent</a> &nbsp;/&nbsp;
  <a href="mcp/">MCP</a> &nbsp;/&nbsp;
  <a href="comfyui/">ComfyUI</a> &nbsp;/&nbsp;
  <a href="browser-extension/">Extension</a>
</p>

## Modules

| Directory | Description |
| :--- | :--- |
| [`agent/`](agent/) | Claude Code / Codex plugin manifests, MCP configs, and `frameanno` skill |
| [`mcp/`](mcp/) | `frameanno-mcp` MCP server (npm, MIT) |
| [`comfyui/`](comfyui/) | ComfyUI `FrameAnno Video Review` custom node (`IMAGE` / `MASK` / `STRING`) |
| [`browser-extension/`](browser-extension/) | Chrome / Edge extension for Kling, Runway, Sora, and Jimeng |

---

## Quick Start

Generate an API key (`fa_...`) at [frameanno.com](https://frameanno.com) and export `FRAMEANNO_API_KEY`.

### Claude Code

```text
/plugin marketplace add wkzMagician/frameanno-plugin
/plugin install frameanno@frameanno-plugins
```

### Codex

Copy `agent/skills/frameanno` to `~/.codex/skills/frameanno` and add to `~/.codex/config.toml`:

```toml
[mcp_servers.frameanno]
command = "npx"
args = ["-y", "frameanno-mcp"]
env_vars = ["FRAMEANNO_API_KEY"]
tool_timeout_sec = 660
```

### Remote MCP (HTTP)

Endpoint: `https://frameanno.com/api/mcp` with `Authorization: Bearer <FRAMEANNO_API_KEY>`. See [`agent/remote.mcp.json`](agent/remote.mcp.json).

### ComfyUI

Copy [`comfyui/`](comfyui/) to `ComfyUI/custom_nodes/frameanno-comfyui` and restart ComfyUI.

### Browser Extension

Open `chrome://extensions/` (or `edge://extensions/`), enable **Developer mode**, and load [`browser-extension/`](browser-extension/).

---

## License

MIT
