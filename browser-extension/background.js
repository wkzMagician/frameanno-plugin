const DEFAULT_FRAMEANNO_URL = "https://frameanno.com";

async function getConfig() {
  const { frameannoUrl, frameannoApiKey } = await chrome.storage.sync.get([
    "frameannoUrl",
    "frameannoApiKey",
  ]);
  const baseUrl = (frameannoUrl || DEFAULT_FRAMEANNO_URL).trim().replace(/\/+$/, "");
  const apiKey = (frameannoApiKey || "").trim();
  if (!apiKey) {
    throw new Error("请先点击扩展图标填写 FrameAnno API Key（fa_...）");
  }
  return { baseUrl, apiKey };
}

async function api(baseUrl, apiKey, path, { method = "GET", body } = {}) {
  const res = await fetch(`${baseUrl}/api${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `请求失败 (${res.status})`);
  return data;
}

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
  if (msg?.type === "FRAMEANNO_IMPORT_VIDEO") {
    (async () => {
      const { baseUrl, apiKey } = await getConfig();
      const videoRes = await fetch(msg.url);
      if (!videoRes.ok) throw new Error(`拉取视频失败 (${videoRes.status})`);
      const blob = await videoRes.blob();
      const mime = ["video/mp4", "video/quicktime", "video/webm"].includes(blob.type)
        ? blob.type
        : "video/mp4";

      const started = await api(baseUrl, apiKey, "/uploads", {
        method: "POST",
        body: {
          title: msg.title || "网页视频",
          size: blob.size,
          mime,
          durationSec: msg.durationSec || 30,
        },
      });

      const parts = [];
      for (let i = 0; i < started.partCount; i++) {
        const chunk = blob.slice(i * started.partSize, Math.min(blob.size, (i + 1) * started.partSize));
        const signed = await api(baseUrl, apiKey, `/uploads/${started.projectId}/part`, {
          method: "POST",
          body: { partNumber: i + 1 },
        });
        const putRes = await fetch(signed.url, { method: "PUT", body: chunk });
        if (!putRes.ok) throw new Error(`分片 ${i + 1} 上传失败`);
        const etag = putRes.headers.get("etag") || putRes.headers.get("ETag");
        if (!etag) throw new Error("对象存储未返回 ETag");
        parts.push({ partNumber: i + 1, etag });
      }

      await api(baseUrl, apiKey, `/uploads/${started.projectId}/complete`, {
        method: "POST",
        body: { parts },
      });
      await chrome.storage.local.set({ lastImportedSessionId: started.projectId });
      const targetUrl = `${baseUrl}/#project=${started.projectId}`;
      await chrome.tabs.create({ url: targetUrl });
      sendResponse({ ok: true, url: targetUrl, sessionId: started.projectId });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg?.type === "FRAMEANNO_LIST_SESSIONS") {
    (async () => {
      const { baseUrl, apiKey } = await getConfig();
      const data = await api(baseUrl, apiKey, "/v1/sessions?limit=8");
      const { lastImportedSessionId } = await chrome.storage.local.get(["lastImportedSessionId"]);
      sendResponse({
        ok: true,
        sessions: data.sessions || [],
        lastImportedSessionId: lastImportedSessionId || null,
      });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg?.type === "FRAMEANNO_GET_SESSION") {
    (async () => {
      const { baseUrl, apiKey } = await getConfig();
      const session = await api(baseUrl, apiKey, `/v1/sessions/${encodeURIComponent(msg.sessionId)}`);
      sendResponse({ ok: true, session });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
});
