import { createHandoff, matchesSourcePlatform, referenceFrames } from "./handoff.js";

const DEFAULT_URL = "https://frameanno.com";
const byId = (id) => document.getElementById(id);
const sessionSelect = byId("sessionSelect");
const formatSelect = byId("formatSelect");
const prompt = byId("prompt");
const status = byId("status");
const sourceTab = new URLSearchParams(location.search).get("sourceTab");
let tracked = [];
let session;
let review;
let loadVersion = 0;

function setStatus(message, error = false) {
  status.style.color = error ? "#ff7a90" : "#5ef2ff";
  status.textContent = message;
}

async function request(type, args) {
  const response = await chrome.runtime.sendMessage({ type, ...args });
  if (!response?.ok) throw new Error(response?.error || "请求未完成，请重试");
  return response;
}

function run(action) {
  return async () => {
    try {
      await action();
    } catch (error) {
      setStatus(error.message, true);
    }
  };
}

async function loadSessions(preferredId = sessionSelect.value) {
  loadVersion++;
  byId("result").hidden = true;
  byId("previewBtn").disabled = true;
  sessionSelect.replaceChildren(new Option("正在加载审阅会话…", ""));
  const data = await request("FRAMEANNO_LIST_SESSIONS");
  tracked = data.tracked || [];
  const unread = tracked.filter((item) => item.unread).map((item) => item.sessionId);
  if (!data.sessions.length) {
    sessionSelect.replaceChildren(new Option("暂无审阅会话", ""));
    return;
  }
  const ids = data.sessions.map((item) => item.session_id);
  sessionSelect.replaceChildren(...data.sessions.map((item) => {
    const label = unread.includes(item.session_id) ? "批注已完成 · 未读" : item.review_status === "submitted" ? "已提交" : "编辑中";
    return new Option(`${label} · ${item.title}`, item.session_id);
  }));
  const [activeTab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const matching = tracked.filter((item) => matchesSourcePlatform(item.sourceUrl, activeTab?.url));
  const onThisTab = matching.filter((item) => item.sourceTabId === activeTab?.id);
  const ordered = [...onThisTab, ...matching];
  const currentId = ordered.find((item) => item.unread && ids.includes(item.sessionId))?.sessionId
    || ordered.find((item) => ids.includes(item.sessionId))?.sessionId;
  sessionSelect.value = [preferredId, currentId, ...unread, data.lastImportedSessionId].find((id) => ids.includes(id)) || ids[0];
  byId("previewBtn").disabled = false;
  if (sessionSelect.value === preferredId || sessionSelect.value === currentId) await loadResult();
}

function renderHandoff() {
  const mode = formatSelect.value;
  const handoff = createHandoff(session, review?.sourceUrl, mode, byId("nextAction").value);
  byId("continuation").hidden = mode !== "extend";
  byId("tailBtn").hidden = mode !== "extend";
  byId("promptLabel").textContent = handoff.label;
  byId("handoffHint").textContent = handoff.hint;
  prompt.value = handoff.prompt;
  updateActions();
}

function updateActions() {
  const empty = !prompt.value.trim();
  for (const id of ["copyBtn", "fillBtn", "replaceBtn"]) byId(id).disabled = empty;
}

async function loadResult() {
  const currentVersion = ++loadVersion;
  const sessionId = sessionSelect.value;
  byId("result").hidden = true;
  setStatus("正在加载批注…");
  const response = await request("FRAMEANNO_GET_SESSION", { sessionId });
  if (currentVersion !== loadVersion || sessionId !== sessionSelect.value) return;
  session = response.session;
  review = tracked.find((item) => item.sessionId === sessionId);
  byId("sourceBtn").hidden = !review?.sourceUrl;
  byId("nextAction").value = "";
  formatSelect.value = "edit";
  renderHandoff();
  const assets = referenceFrames(session.annotations).map((asset) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "secondary";
    button.textContent = asset.label;
    button.addEventListener("click", run(() => chrome.downloads.download({ url: asset.url, saveAs: true })));
    return button;
  });
  byId("assets").replaceChildren(...assets);
  byId("result").hidden = false;
  setStatus(session.review_status === "submitted" ? "批注已完成" : "审阅仍在编辑中，当前显示已保存的批注。");
}

async function copyPrompt() {
  await navigator.clipboard.writeText(prompt.value.trim());
}

async function fillPrompt(replace) {
  const text = prompt.value.trim();
  if (!text) return;
  const tab = sourceTab === null
    ? (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    : review?.sourceTabId === Number(sourceTab)
      ? await chrome.tabs.get(review.sourceTabId).catch(() => null)
      : null;
  if (formatSelect.value !== "markdown" && review?.sourceUrl && !matchesSourcePlatform(review.sourceUrl, tab?.url)) {
    await copyPrompt();
    setStatus("指令已复制。请回到来源平台，选中视频的编辑输入框后粘贴。");
    return;
  }
  if (replace && !window.confirm("替换已选中输入框的全部文字？")) return;
  let result;
  try {
    result = tab?.id && await chrome.tabs.sendMessage(tab.id, {
      type: "FRAMEANNO_FILL_INPUT",
      pageUrl: tab.url,
      text,
      replace,
    });
  } catch {
    // Copying gives the user a manual path on pages that cannot receive messages.
  }
  if (result?.ok) {
    window.close();
  } else {
    await copyPrompt();
    setStatus(`${result?.error || "请先点击平台的提示词输入框"}。指令已复制，请在输入框按 Ctrl+V。`, true);
  }
}

async function returnToSource() {
  let tab;
  if (review.sourceTabId !== undefined) tab = await chrome.tabs.get(review.sourceTabId).catch(() => null);
  if (tab?.url === review.sourceUrl) {
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
  } else {
    await chrome.tabs.create({ url: review.sourceUrl });
  }
}

async function downloadTailFrame() {
  const { url } = await request("FRAMEANNO_GET_VIDEO", { sessionId: session.session_id });
  const timeout = AbortSignal.timeout(60000);
  const response = await fetch(url, { signal: timeout });
  if (!response.ok) throw new Error("无法读取审阅视频");
  const objectUrl = URL.createObjectURL(await response.blob());
  const video = document.createElement("video");
  const event = (name) => new Promise((resolve, reject) => {
    const events = new AbortController();
    const finish = (error) => {
      events.abort();
      timeout.removeEventListener("abort", onTimeout);
      if (error) reject(error);
      else resolve();
    };
    const onTimeout = () => finish(new Error("提取尾帧超时，可下载视频后手动截图"));
    if (timeout.aborted) return onTimeout();
    const options = { signal: events.signal };
    timeout.addEventListener("abort", onTimeout);
    video.addEventListener(name, () => finish(), options);
    video.addEventListener("error", () => finish(new Error("无法解码审阅视频")), options);
  });
  try {
    const loaded = event("loadeddata");
    video.src = objectUrl;
    await loaded;
    const lastFrame = Math.max(0, video.duration - 0.001);
    if (!Number.isFinite(lastFrame)) throw new Error("无法确定视频时长");
    if (lastFrame > 0) {
      const seeked = event("seeked");
      video.currentTime = lastFrame;
      await seeked;
    }
    const canvas = document.createElement("canvas");
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    canvas.getContext("2d").drawImage(video, 0, 0);
    await chrome.downloads.download({ url: canvas.toDataURL("image/png"), filename: "frameanno-last-frame.png", saveAs: true });
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(objectUrl);
  }
}

byId("save").addEventListener("click", run(async () => {
  const frameannoUrl = new URL(byId("url").value.trim() || DEFAULT_URL);
  if (!/^https?:$/.test(frameannoUrl.protocol) || frameannoUrl.search || frameannoUrl.hash || frameannoUrl.username || frameannoUrl.password) {
    throw new Error("请输入有效的 FrameAnno 站点地址");
  }
  const frameannoApiKey = byId("key").value.trim();
  if (!frameannoApiKey) throw new Error("请填写 FrameAnno API Key");
  await chrome.storage.sync.set({ frameannoUrl: frameannoUrl.href.replace(/\/+$/, ""), frameannoApiKey });
  await loadSessions("");
  setStatus("已连接 FrameAnno");
}));

byId("refreshBtn").addEventListener("click", run(() => loadSessions()));
sessionSelect.addEventListener("change", () => { loadVersion++; byId("result").hidden = true; });
byId("previewBtn").addEventListener("click", run(loadResult));
formatSelect.addEventListener("change", renderHandoff);
byId("nextAction").addEventListener("input", renderHandoff);
prompt.addEventListener("input", updateActions);
byId("copyBtn").addEventListener("click", run(async () => { await copyPrompt(); setStatus("指令已复制"); }));
byId("fillBtn").addEventListener("click", run(() => fillPrompt(false)));
byId("replaceBtn").addEventListener("click", run(() => fillPrompt(true)));
byId("sourceBtn").addEventListener("click", run(returnToSource));
byId("reviewBtn").addEventListener("click", run(() => chrome.tabs.create({ url: session.review_url })));
byId("videoBtn").addEventListener("click", run(async () => {
  setStatus("正在获取视频下载地址…");
  const { url } = await request("FRAMEANNO_GET_VIDEO", { sessionId: session.session_id });
  await chrome.downloads.download({ url, saveAs: true });
  setStatus("已提交视频下载");
}));
byId("tailBtn").addEventListener("click", run(async () => {
  const button = byId("tailBtn");
  button.disabled = true;
  setStatus("正在从审阅视频提取尾帧，请保持弹窗打开…");
  try {
    await downloadTailFrame();
    setStatus("已提交尾帧下载");
  } finally {
    button.disabled = false;
  }
}));

void run(async () => {
  const config = await chrome.storage.sync.get(["frameannoUrl", "frameannoApiKey"]);
  byId("url").value = config.frameannoUrl || DEFAULT_URL;
  byId("key").value = config.frameannoApiKey || "";
  if (!config.frameannoApiKey) {
    sessionSelect.replaceChildren(new Option("请先连接 FrameAnno", ""));
    return;
  }
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const key = `result:${sourceTab ?? tab?.id}`;
  const target = (await chrome.storage.session.get(key))[key];
  if (target) await chrome.storage.session.remove(key);
  await loadSessions(target);
})();
