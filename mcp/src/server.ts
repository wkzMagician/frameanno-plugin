import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { open, stat, mkdir, writeFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { waitForReview, requireCallbackSecret } from "./wait.js";
import type { LocalCallbacks } from "./local-webhook.js";

const execFileAsync = promisify(execFile);

export interface FrameAnnoOptions {
  baseUrl: string;
  apiKey: string;
  apiUrl?: string;
  localFiles?: boolean;
  callbacks?: LocalCallbacks;
}

export function createFrameAnnoServer(options: FrameAnnoOptions): McpServer {
const BASE_URL = options.baseUrl.replace(/\/+$/, "");
const API_KEY = options.apiKey.trim();
const API_URL = (options.apiUrl || `${BASE_URL}/api`).replace(/\/+$/, "");
const localFiles = options.localFiles !== false;

function requireKey(): string {
  if (!API_KEY) {
    throw new Error(
      "缺少环境变量 FRAMEANNO_API_KEY。请在 FrameAnno 网页右上角「API Key」中生成以 fa_ 开头的密钥并配置到 MCP 环境变量。",
    );
  }
  return API_KEY;
}

async function api<T = any>(path: string, init: RequestInit = {}): Promise<T> {
  const key = requireKey();
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    headers: {
      Authorization: `Bearer ${key}`,
      ...(init.body ? { "Content-Type": "application/json" } : {}),
      ...(init.headers || {}),
    },
  });
  const text = await res.text();
  let data: any = {};
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { error: text };
  }
  if (!res.ok) {
    throw new Error(data?.error || `FrameAnno API 错误 (${res.status})`);
  }
  return data as T;
}

function guessMime(filePath: string): "video/mp4" | "video/quicktime" | "video/webm" {
  const ext = extname(filePath).toLowerCase();
  if (ext === ".mov") return "video/quicktime";
  if (ext === ".webm") return "video/webm";
  if (ext === ".mp4") return "video/mp4";
  throw new Error(`不支持的视频格式 "${ext}"，仅支持 .mp4 / .mov / .webm`);
}

async function probeDuration(filePath: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync("ffprobe", [
      "-v",
      "error",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      filePath,
    ]);
    const sec = Number(stdout.trim());
    return Number.isFinite(sec) && sec > 0 ? sec : null;
  } catch {
    return null;
  }
}

async function downloadFile(url: string, targetPath: string) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`下载图片失败 (${res.status}): ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(targetPath, buf);
}

const callbackFields = {
  callback_url: z.string().url().max(500).optional().describe("可选：公网 Webhook 接收地址；配置时必须同时提供 callback_secret"),
  callback_secret: z.string().min(8).max(128).optional().describe("可选：Webhook HMAC 签名密钥（8–128 位），默认不配置回调"),
  ...(options.callbacks ? {
    auto_callback: z.boolean().optional().describe("自动用 cloudflared 启动临时公网回调；提供 callback_url 时使用指定地址"),
  } : {}),
};

async function createWithCallback<T extends { session_id: string }>(
  input: { callback_url?: string; callback_secret?: string; auto_callback?: boolean },
  signal: AbortSignal,
  create: (callbackUrl?: string, callbackSecret?: string) => Promise<T>,
) {
  const { callback_url, callback_secret, auto_callback } = input;
  requireCallbackSecret(callback_url, callback_secret);
  if (!auto_callback || callback_url) return create(callback_url, callback_secret);
  if (!options.callbacks) throw new Error("自动回调需要本地 FrameAnno MCP。");
  if (callback_secret) throw new Error("auto_callback 会自动生成密钥，请省略 callback_secret。");
  requireKey();
  const lease = await options.callbacks.prepare(signal);
  try {
    const data = await create(lease.url, lease.secret);
    return { ...data, local_callback_status: lease.bind(data.session_id) };
  } catch (error) {
    lease.close();
    throw error;
  }
}

const nextStep = "必须在 agent 对话中保留并展示 review_url；已订阅设备也会收到推送。随后只调用一次 wait_for_review（默认总等待 10 分钟）。超时或取消后保留会话，用户可把成功页的继续提示发回原对话，再调用 get_review_result 继续原任务。Webhook 是否能自动恢复 agent 由接收方及 harness 决定。";

const server = new McpServer({
  name: "frameanno",
  version: "0.1.0",
});

server.tool(
  "list_sessions",
  "列出当前 FrameAnno 账号下的视频审阅会话（包含用户在网页端手动上传并批注的项目）。",
  {
    review_status: z
      .enum(["editing", "submitted"])
      .optional()
      .describe("可选：按审阅状态筛选（editing 或 submitted）"),
    limit: z
      .number()
      .int()
      .min(1)
      .max(100)
      .default(20)
      .describe("返回条数上限（默认 20，最大 100）"),
  },
  async ({ review_status, limit }) => {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (review_status) qs.set("review_status", review_status);
    const data = await api<any>(`/v1/sessions?${qs.toString()}`);
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  },
);

server.tool(
  "create_review_session_from_url",
  "通过公网视频 URL 单步创建 FrameAnno 审阅会话，返回可供用户在电脑或 iPad 打开批注的链接。",
  {
    video_url: z.string().url().describe("公网可访问的视频直链（支持 .mp4 / .mov / .webm）"),
    title: z.string().optional().describe("可选：项目标题"),
    ...callbackFields,
  },
  async ({ video_url, title, ...callback }, { signal }) => {
    const data = await createWithCallback(callback, signal, (callback_url, callback_secret) => api<{ session_id: string }>("/v1/sessions", {
      method: "POST",
      signal,
      body: JSON.stringify({
        video_url,
        callback_url,
        callback_secret,
        ...(title ? { title: title.slice(0, 120) } : {}),
      }),
    }));
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(
            {
              ...data,
              next_step:
                nextStep,
            },
            null,
            2,
          ),
        },
      ],
    };
  },
);

if (localFiles) server.tool(
  "create_review_session",
  "上传本地视频到 FrameAnno 创建审阅会话，返回可供用户在电脑或 iPad 打开批注的链接。",
  {
    video_path: z.string().min(1).describe("本地视频文件的绝对路径（支持 .mp4 / .mov / .webm）"),
    title: z.string().optional().describe("项目标题，默认使用文件名"),
    ...callbackFields,
    duration_sec: z
      .number()
      .positive()
      .optional()
      .describe("视频时长（秒）。如未传将尝试调用 ffprobe 自动读取"),
  },
  async ({ video_path, title, duration_sec, ...callback }, { signal }) => {
    const absPath = resolve(video_path);
    const info = await stat(absPath);
    if (!info.isFile() || info.size <= 0) {
      throw new Error(`找不到有效视频文件：${absPath}`);
    }
    const mime = guessMime(absPath);
    const duration = duration_sec ?? (await probeDuration(absPath)) ?? 60;
    const projectTitle =
      (title || basename(absPath).replace(/\.[^.]+$/, "")).slice(0, 120) || "视频批注";

    const data = await createWithCallback(callback, signal, async (callbackUrl, callbackSecret) => {
      const projectId = await uploadVideo(absPath, {
        title: projectTitle, size: info.size, mime, durationSec: duration, callbackUrl, callbackSecret,
      }, signal);
      return {
        session_id: projectId,
        title: projectTitle,
        review_url: `${BASE_URL}/#project=${projectId}`,
        status: "processing",
        next_step: nextStep,
      };
    });
    return { content: [{ type: "text", text: JSON.stringify(data, null, 2) }] };
  },
);

async function uploadVideo(absPath: string, upload: {
  title: string;
  size: number;
  mime: ReturnType<typeof guessMime>;
  durationSec: number;
  callbackUrl?: string;
  callbackSecret?: string;
}, signal: AbortSignal): Promise<string> {
    const started = await api<{
      projectId: string;
      partSize: number;
      partCount: number;
    }>("/uploads", {
      method: "POST",
      signal,
      body: JSON.stringify(upload),
    });

    const fh = await open(absPath, "r");
    const parts: { partNumber: number; etag: string }[] = [];
    try {
      for (let i = 0; i < started.partCount; i++) {
        const offset = i * started.partSize;
        const length = Math.min(started.partSize, upload.size - offset);
        const buf = Buffer.allocUnsafe(length);
        await fh.read(buf, 0, length, offset);

        const signed = await api<{ url: string }>(`/uploads/${started.projectId}/part`, {
          method: "POST",
          signal,
          body: JSON.stringify({ partNumber: i + 1 }),
        });
        const putRes = await fetch(signed.url, {
          method: "PUT",
          signal,
          body: buf,
        });
        if (!putRes.ok) {
          throw new Error(`分片 ${i + 1} 上传失败 (${putRes.status})`);
        }
        const etag = putRes.headers.get("etag") || putRes.headers.get("ETag") || "";
        if (!etag) throw new Error(`对象存储未返回分片 ${i + 1} ETag`);
        parts.push({ partNumber: i + 1, etag });
      }
    } finally {
      await fh.close();
    }

    await api(`/uploads/${started.projectId}/complete`, {
      method: "POST",
      signal,
      body: JSON.stringify({ parts }),
    });
    return started.projectId;
}

server.tool(
  "wait_for_review",
  "只调用一次：等待用户提交审阅，默认总等待 10 分钟，内部每段最多 60 秒。取消或超时保留会话和结果，之后用 get_review_result 查询；不要自动重复调用等待。",
  {
    session_id: z.string().uuid().describe("create_review_session 返回的 session_id"),
    timeout_sec: z.number().int().min(1).max(600).default(600)
      .describe("总等待秒数（默认 600，最大 600）；harness 的 MCP 调用超时需大于此值"),
  },
  async ({ session_id, timeout_sec }, extra) => {
    const deadline = Date.now() + timeout_sec * 1000;
    try {
      const data = await waitForReview<any>(
        (seconds, signal) => api(`/v1/sessions/${session_id}?wait=${seconds}`, { signal }),
        timeout_sec,
        extra.signal,
      );
      const localCallbackStatus = data.review_status === "submitted"
        ? await options.callbacks?.wait(session_id, deadline - Date.now(), extra.signal)
        : options.callbacks?.status(session_id);
      return { content: [{ type: "text", text: JSON.stringify({
        ...data,
        local_callback_status: localCallbackStatus,
        wait_status: data.review_status === "submitted" ? "submitted" : "timed_out",
        ...(data.review_status !== "submitted" ? { message: "等待超时，会话和结果已保留。请勿自动重复等待；用户完成后将继续提示发回原对话，再调用 get_review_result。" } : {}),
      }, null, 2) }] };
    } catch (error) {
      if (!extra.signal.aborted && !(error instanceof Error && error.name === "TimeoutError")) throw error;
      return { content: [{ type: "text", text: JSON.stringify({
        session_id,
        local_callback_status: options.callbacks?.status(session_id),
        wait_status: extra.signal.aborted ? "cancelled" : "timed_out",
        message: "等待已结束，会话和结果仍保留。用户提交后调用 get_review_result 继续原任务。",
      }) }] };
    }
  },
);

server.tool(
  "get_review_result",
  localFiles
    ? "获取审阅会话的完整批注 JSON 与 Markdown；如传入 download_dir，会自动把原图、带编号标注图和二值 Mask 下载到本地目录。"
    : "获取审阅会话的完整批注 JSON、Markdown 及原图、标注图、二值 Mask 的签名 URL。",
  {
    session_id: z.string().uuid().describe("审阅会话 ID"),
    ...(localFiles ? { download_dir: z
      .string()
      .optional()
      .describe("可选：将原图/标注图/Mask 及 manifest.json 下载到此本地目录") } : {}),
  },
  async ({ session_id, download_dir }) => {
    if (download_dir && !localFiles) throw new Error("远程 MCP 不支持 download_dir；请使用返回的图片 URL。");
    const data = await api<any>(`/v1/sessions/${session_id}`);
    const localCallbackStatus = options.callbacks?.status(session_id);
    if (localCallbackStatus) data.local_callback_status = localCallbackStatus;
    if (download_dir) {
      const outDir = resolve(download_dir);
      await mkdir(outDir, { recursive: true });
      for (const a of data.annotations || []) {
        const prefix = String(a.index).padStart(3, "0");
        if (a.original_image_url) {
          const p = join(outDir, `${prefix}_original.png`);
          await downloadFile(a.original_image_url, p);
          a.original_local_path = p;
        }
        if (a.annotated_image_url) {
          const p = join(outDir, `${prefix}_annotated.png`);
          await downloadFile(a.annotated_image_url, p);
          a.annotated_local_path = p;
        }
        if (a.mask_image_url) {
          const p = join(outDir, `${prefix}_mask.png`);
          await downloadFile(a.mask_image_url, p);
          a.mask_local_path = p;
        }
      }
      const mdPath = join(outDir, "review.md");
      const jsonPath = join(outDir, "manifest.json");
      await writeFile(mdPath, data.markdown || "", "utf8");
      await writeFile(jsonPath, JSON.stringify(data, null, 2), "utf8");
      data.local_files = { dir: outDir, markdown: mdPath, manifest: jsonPath };
    }
    return {
      content: [
        {
          type: "text",
          text: JSON.stringify(data, null, 2),
        },
      ],
    };
  },
);

return server;
}
