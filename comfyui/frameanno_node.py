import io
import json
import math
import os
import subprocess
import time
import urllib.error
import urllib.request
from pathlib import Path

import numpy as np
from PIL import Image

try:
    import torch
except ImportError:
    torch = None


def _api_json(base_url: str, api_key: str, path: str, body=None, method: str = "GET", timeout: int = 65):
    url = f"{base_url.rstrip('/')}/api{path}"
    data = json.dumps(body).encode("utf-8") if body is not None else None
    headers = {
        "Authorization": f"Bearer {api_key}",
        "User-Agent": "FrameAnno-ComfyUI/0.1",
    }
    if data is not None:
        headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=headers, method=method)
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return json.loads(raw) if raw else {}


def _probe_duration(video_path: str) -> float:
    try:
        out = subprocess.check_output(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                video_path,
            ],
            stderr=subprocess.DEVNULL,
            timeout=10,
        )
        val = float(out.decode("utf-8").strip())
        if math.isfinite(val) and val > 0:
            return val
    except Exception:
        pass
    return 60.0


def _guess_mime(video_path: str) -> str:
    ext = Path(video_path).suffix.lower()
    if ext == ".mov":
        return "video/quicktime"
    if ext == ".webm":
        return "video/webm"
    return "video/mp4"


def _fetch_pil(url: str) -> Image.Image:
    req = urllib.request.Request(url, headers={"User-Agent": "FrameAnno-ComfyUI/0.1"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return Image.open(io.BytesIO(resp.read()))


class FrameAnnoReviewNode:
    """
    Human-in-the-Loop video review node for ComfyUI.
    Uploads a video to FrameAnno, waits for the user to annotate & click "提交给 AI",
    and outputs (original_images, annotated_images, masks, markdown, manifest_json).
    """

    @classmethod
    def INPUT_TYPES(cls):
        return {
            "required": {
                "video_path": ("STRING", {"default": "", "multiline": False}),
                "frameanno_url": ("STRING", {"default": "https://frameanno.com", "multiline": False}),
                "api_key": ("STRING", {"default": "", "multiline": False}),
            },
            "optional": {
                "title": ("STRING", {"default": "", "multiline": False}),
                "poll_timeout_sec": ("INT", {"default": 600, "min": 30, "max": 3600, "step": 15}),
            },
        }

    RETURN_TYPES = ("IMAGE", "IMAGE", "MASK", "STRING", "STRING")
    RETURN_NAMES = ("original_frames", "annotated_frames", "masks", "review_markdown", "manifest_json")
    FUNCTION = "run_review"
    CATEGORY = "FrameAnno"

    def run_review(self, video_path: str, frameanno_url: str, api_key: str, title: str = "", poll_timeout_sec: int = 600):
        api_key = (api_key or os.environ.get("FRAMEANNO_API_KEY", "")).strip()
        if not api_key:
            raise ValueError("请提供 FrameAnno API Key（或设置环境变量 FRAMEANNO_API_KEY）")
        p = Path(video_path).expanduser().resolve()
        if not p.is_file():
            raise FileNotFoundError(f"找不到视频文件: {p}")
        size = p.stat().st_size
        duration = _probe_duration(str(p))
        project_title = (title or p.stem)[:120]

        started = _api_json(
            frameanno_url,
            api_key,
            "/uploads",
            body={
                "title": project_title,
                "size": size,
                "mime": _guess_mime(str(p)),
                "durationSec": duration,
            },
            method="POST",
        )
        project_id = started["projectId"]
        part_size = int(started["partSize"])
        part_count = int(started["partCount"])

        parts = []
        with open(p, "rb") as f:
            for i in range(part_count):
                chunk = f.read(part_size)
                signed = _api_json(
                    frameanno_url,
                    api_key,
                    f"/uploads/{project_id}/part",
                    body={"partNumber": i + 1},
                    method="POST",
                )
                put_req = urllib.request.Request(signed["url"], data=chunk, method="PUT")
                with urllib.request.urlopen(put_req, timeout=120) as put_resp:
                    etag = put_resp.headers.get("ETag") or put_resp.headers.get("etag")
                    if not etag:
                        raise RuntimeError(f"分片 {i + 1} 未返回 ETag")
                    parts.append({"partNumber": i + 1, "etag": etag})

        _api_json(
            frameanno_url,
            api_key,
            f"/uploads/{project_id}/complete",
            body={"parts": parts},
            method="POST",
        )

        review_url = f"{frameanno_url.rstrip('/')}/#project={project_id}"
        print(f"\n[FrameAnno] 请打开链接进行批注并点击「提交给 AI」:\n  {review_url}\n", flush=True)

        deadline = time.time() + poll_timeout_sec
        session = None
        while time.time() < deadline:
            remaining = max(5, min(45, int(deadline - time.time())))
            session = _api_json(
                frameanno_url,
                api_key,
                f"/v1/sessions/{project_id}?wait={remaining}",
                method="GET",
                timeout=remaining + 15,
            )
            if session.get("review_status") == "submitted":
                break
        if not session or session.get("review_status") != "submitted":
            raise TimeoutError(f"等待 FrameAnno 审阅超时（{poll_timeout_sec}s），链接: {review_url}")

        orig_arrays = []
        anno_arrays = []
        mask_arrays = []
        for row in session.get("annotations", []):
            orig_img = _fetch_pil(row["original_image_url"]).convert("RGB")
            w, h = orig_img.size
            orig_np = np.asarray(orig_img, dtype=np.float32) / 255.0
            orig_arrays.append(orig_np)

            if row.get("annotated_image_url"):
                anno_img = _fetch_pil(row["annotated_image_url"]).convert("RGB").resize((w, h))
                anno_arrays.append(np.asarray(anno_img, dtype=np.float32) / 255.0)
            else:
                anno_arrays.append(orig_np.copy())

            if row.get("mask_image_url"):
                mask_img = _fetch_pil(row["mask_image_url"]).convert("L").resize((w, h))
                mask_arrays.append(np.asarray(mask_img, dtype=np.float32) / 255.0)
            else:
                mask_arrays.append(np.zeros((h, w), dtype=np.float32))

        if not orig_arrays:
            orig_arrays.append(np.zeros((64, 64, 3), dtype=np.float32))
            anno_arrays.append(np.zeros((64, 64, 3), dtype=np.float32))
            mask_arrays.append(np.zeros((64, 64), dtype=np.float32))

        orig_batch = np.stack(orig_arrays, axis=0)
        anno_batch = np.stack(anno_arrays, axis=0)
        mask_batch = np.stack(mask_arrays, axis=0)

        if torch is not None:
            orig_out = torch.from_numpy(orig_batch)
            anno_out = torch.from_numpy(anno_batch)
            mask_out = torch.from_numpy(mask_batch)
        else:
            orig_out, anno_out, mask_out = orig_batch, anno_batch, mask_batch

        return (
            orig_out,
            anno_out,
            mask_out,
            session.get("markdown", ""),
            json.dumps(session, ensure_ascii=False, indent=2),
        )
