# FrameAnno ComfyUI Custom Node

将 FrameAnno 接入 ComfyUI 工作流作为人工审阅（Human-in-the-Loop）节点：运行到该节点时自动上传视频并打印批注链接，你在电脑或 iPad 标完并点「提交给 AI」后，节点自动将拉回的原图、标注图、严格二值 `MASK` 张量与修改说明传给下游 Inpainting / V2V 节点。

## 安装

将本目录复制到 `ComfyUI/custom_nodes/frameanno-comfyui`，重启 ComfyUI 即可在节点菜单 **FrameAnno → FrameAnno Video Review (HITL)** 中找到。
