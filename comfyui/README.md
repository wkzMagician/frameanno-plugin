# FrameAnno ComfyUI Node

Human-in-the-loop video review node for ComfyUI.

## Install

1. Copy this directory to `ComfyUI/custom_nodes/frameanno-comfyui`.
2. Restart ComfyUI and add **FrameAnno → FrameAnno Video Review (HITL)**.
3. Set your FrameAnno URL (`https://frameanno.com`) and API key (`fa_...`).

## Outputs

- `original_frames` (`IMAGE`)
- `annotated_frames` (`IMAGE`)
- `masks` (`MASK`, binary 0/255)
- `review_markdown` (`STRING`)
- `manifest_json` (`STRING`)
