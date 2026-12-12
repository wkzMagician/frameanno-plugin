const DEFAULT_FRAMEANNO_URL = "https://frameanno.com";
const REVIEW_ALARM = "frameanno-review-status";
const REVIEW_KEY = "frameanno-review:";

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
  if (!res.ok) throw Object.assign(new Error(data.error || `请求失败 (${res.status})`), { status: res.status });
  return data;
}

const EXCLUDED_VIDEO_HOSTS = ["sora.com", "sora.chatgpt.com"];

function isExcludedVideoHost(url) {
  try {
    const hostname = new URL(url).hostname.replace(/\.$/, "");
    return EXCLUDED_VIDEO_HOSTS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`),
    );
  } catch {
    return false;
  }
}

async function getTrackedReviews() {
  const data = await chrome.storage.local.get(null);
  return Object.entries(data).filter(([key]) => key.startsWith(REVIEW_KEY)).map(([, review]) => review);
}

async function updateBadge(baseUrl) {
  const unread = (await getTrackedReviews()).filter((review) => review.baseUrl === baseUrl && review.unread).length;
  await chrome.action.setBadgeText({ text: unread ? String(Math.min(99, unread)) : "" });
}

async function ensureReviewAlarm() {
  if (!(await chrome.alarms.get(REVIEW_ALARM))) {
    await chrome.alarms.create(REVIEW_ALARM, { periodInMinutes: 0.5 });
  }
}

let checkingReviews;
function checkReviews() {
  if (!checkingReviews) {
    checkingReviews = refreshTrackedReviews().finally(() => { checkingReviews = undefined; });
  }
  return checkingReviews;
}

async function refreshTrackedReviews() {
  const { baseUrl, apiKey } = await getConfig();
  const reviews = (await getTrackedReviews()).filter((review) => review.baseUrl === baseUrl);
  if (!reviews.length) return updateBadge(baseUrl);

  const recent = await api(baseUrl, apiKey, "/v1/sessions?limit=100");
  const bySession = new Map(recent.sessions.map((session) => [session.session_id, session]));
  for (const review of reviews) {
    const key = REVIEW_KEY + review.sessionId;
    let session = bySession.get(review.sessionId);
    if (!session) {
      try {
        session = await api(baseUrl, apiKey, `/v1/sessions/${encodeURIComponent(review.sessionId)}`);
      } catch (err) {
        if (err.status === 404 || err.status === 410) await chrome.storage.local.remove(key);
        continue;
      }
    }
    if (session.project_status === "failed") {
      await chrome.storage.local.remove(key);
      continue;
    }
    if (session.review_status !== "submitted") continue;

    const submittedAt = session.submitted_at || "submitted";
    if (review.submittedAt === submittedAt) continue;
    const stored = (await chrome.storage.local.get(key))[key];
    if (!stored || stored.submittedAt === submittedAt) continue;
    const ready = { ...stored, submittedAt, unread: true };
    await chrome.storage.local.set({ [key]: ready });
    await updateBadge(baseUrl);
    if (review.sourceTabId === undefined) continue;
    try {
      const tab = await chrome.tabs.get(review.sourceTabId);
      if (tab.url !== review.sourceUrl) continue;
      await chrome.tabs.sendMessage(tab.id, {
        type: "FRAMEANNO_REVIEW_READY",
        sessionId: review.sessionId,
        title: session.title || review.title,
        count: session.annotation_count ?? session.annotations?.length ?? 0,
      });
    } catch {
      // The badge and the popup retain results if the source tab is closed.
    }
  }
  await updateBadge(baseUrl);
}

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === REVIEW_ALARM) void checkReviews().catch(() => {});
});
chrome.runtime.onStartup.addListener(() => {
  void ensureReviewAlarm();
  void checkReviews().catch(() => {});
});
chrome.runtime.onInstalled.addListener(() => { void ensureReviewAlarm(); });

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === "FRAMEANNO_IMPORT_VIDEO") {
    (async () => {
      if (isExcludedVideoHost(sender.url) || isExcludedVideoHost(msg.url)) {
        throw new Error("此网页视频无法导入");
      }
      if (!/^https?:\/\//i.test(msg.url)) throw new Error("此播放器未提供可直接读取的视频，请下载原片后手动上传");
      const { baseUrl, apiKey } = await getConfig();
      const videoRes = await fetch(msg.url);
      if (isExcludedVideoHost(videoRes.url)) throw new Error("此网页视频无法导入");
      if (!videoRes.ok) throw new Error(`拉取视频失败 (${videoRes.status})`);
      const blob = await videoRes.blob();
      if (/mpegurl|dash\+xml|^text\/|application\/json/i.test(blob.type)) {
        throw new Error("此播放器使用流式或受限视频，请下载原片后手动上传");
      }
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
      if (blob.type === "video/mp4" && blob.size <= 250 * 1024 * 1024) {
        // Keep signed source URLs out of persistent review records.
        try {
          const digest = await crypto.subtle.digest("SHA-256", await blob.arrayBuffer());
          await chrome.storage.session.set({
            ["original:" + started.projectId]: { url: msg.url, size: blob.size, digest: [...new Uint8Array(digest)] },
          });
        } catch {
          // The completed review remains usable through its playback file.
        }
      }
      await chrome.storage.local.set({
        lastImportedSessionId: started.projectId,
        [REVIEW_KEY + started.projectId]: {
          sessionId: started.projectId,
          sourceTabId: sender.tab?.id,
          sourceUrl: sender.tab?.url || sender.url,
          baseUrl,
          title: msg.title || "网页视频",
        },
      });
      await ensureReviewAlarm();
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
      const tracked = (await getTrackedReviews()).filter((review) => review.baseUrl === baseUrl);
      const sessions = data.sessions || [];
      for (const review of tracked.filter((item) => item.unread)) {
        if (!sessions.some((session) => session.session_id === review.sessionId)) {
          sessions.push({ session_id: review.sessionId, title: review.title, review_status: "submitted" });
        }
      }
      sendResponse({
        ok: true,
        sessions,
        tracked,
        lastImportedSessionId: lastImportedSessionId || null,
      });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg?.type === "FRAMEANNO_GET_SESSION") {
    (async () => {
      const { baseUrl, apiKey } = await getConfig();
      const session = await api(baseUrl, apiKey, `/v1/sessions/${encodeURIComponent(msg.sessionId)}`);
      const key = REVIEW_KEY + msg.sessionId;
      const review = (await chrome.storage.local.get(key))[key];
      if (review?.baseUrl === baseUrl && session.review_status === "submitted") {
        await chrome.storage.local.set({ [key]: { ...review, submittedAt: session.submitted_at || "submitted", unread: false } });
        await updateBadge(baseUrl);
      }
      sendResponse({ ok: true, session });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }

  if (msg?.type === "FRAMEANNO_OPEN_RESULT") {
    (async () => {
      const key = REVIEW_KEY + msg.sessionId;
      const review = (await chrome.storage.local.get(key))[key];
      if (!review || review.sourceTabId !== sender.tab?.id || review.sourceUrl !== sender.url) {
        throw new Error("请打开 FrameAnno 扩展查看结果");
      }
      await chrome.storage.session.set({ [`result:${sender.tab.id}`]: msg.sessionId });
      try {
        await chrome.action.openPopup({ windowId: sender.tab.windowId });
      } catch {
        const url = new URL(chrome.runtime.getURL("popup.html"));
        url.searchParams.set("sourceTab", String(sender.tab.id));
        await chrome.windows.create({ url: url.href, type: "popup", width: 410, height: 700 });
      }
      sendResponse({ ok: true });
    })().catch(() => sendResponse({ ok: false }));
    return true;
  }

  if (msg?.type === "FRAMEANNO_GET_VIDEO") {
    (async () => {
      const { baseUrl, apiKey } = await getConfig();
      const media = await api(baseUrl, apiKey, `/projects/${encodeURIComponent(msg.sessionId)}/media`);
      sendResponse({ ok: true, url: media.url });
    })().catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
});
