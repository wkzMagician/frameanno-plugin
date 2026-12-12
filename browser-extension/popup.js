import { editWindow, shiftEditTimes, createHandoff, matchesSourcePlatform, materialSlots, referenceFrames } from "./handoff.js";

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
let preparing = false;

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
  const slots = materialSlots(review?.sourceUrl);
  const needsReference = Boolean(slots?.image && mode === "edit" && byId("locatingFrame").options.length);
  byId("materialPanel").hidden = !slots || mode === "markdown";
  byId("applyBtn").hidden = !slots || mode !== "edit";
  byId("applyBtn").textContent = needsReference ? "应用修改 · 指令、视频和定位图" : "应用修改 · 指令和视频";
  byId("materialHint").textContent = slots ? `自动匹配上传位置。若网页提示选择入口，请点击对应位置。视频放入「${slots.video}」。` : "";
  byId("stageVideo").textContent = slots ? `准备${slots.video}` : "准备视频";
  for (const id of ["locatingLabel", "locatingFrame", "stageLocator", "downloadLocator"]) byId(id).hidden = !needsReference;
  if (needsReference) byId("stageLocator").textContent = `准备定位图 · ${slots.image}`;
  updateActions();
}

function updateActions() {
  const empty = !prompt.value.trim();
  byId("applyBtn").disabled = empty || preparing;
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
  byId("locatingFrame").replaceChildren(...(session.annotations || []).flatMap((annotation, index) =>
    annotation.original_image_url ? [new Option(`第 ${index + 1} 条批注 · ${annotation.frame_sec ?? annotation.timestamp_sec} 秒`, String(index))] : [],
  ));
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

async function getHandoffTab() {
  if (sourceTab === null) return (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
  if (review?.sourceTabId === Number(sourceTab)) return chrome.tabs.get(review.sourceTabId).catch(() => null);
  return null;
}

async function fetchMaterial(url, type) {
  const response = await fetch(url, { signal: AbortSignal.timeout(90000) });
  if (!response.ok) throw new Error("素材暂时无法读取，请刷新审阅结果后重试");
  const blob = await response.blob();
  if (!blob.size || (blob.type !== "application/octet-stream" && !blob.type.startsWith(`${type}/`))) {
    throw new Error("素材文件格式不符合上传要求");
  }
  return blob;
}

async function maskBounds(url, canvas, ctx) {
  if (!url) return null;
  const mask = await createImageBitmap(await fetchMaterial(url, "image"));
  try {
    const { width, height } = canvas;
    if (mask.width !== width || mask.height !== height) return null;
    ctx.drawImage(mask, 0, 0);
    const { data } = ctx.getImageData(0, 0, width, height);
    ctx.clearRect(0, 0, width, height);
    let left = width, top = height, right = -1, bottom = -1;
    for (let offset = 0; offset < data.length; offset += 4) {
      if (data[offset] < 128 || data[offset + 3] < 128) continue;
      const pixel = offset / 4;
      const x = pixel % width;
      const y = Math.floor(pixel / width);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x);
      bottom = Math.max(bottom, y);
    }
    return right < 0 ? null : { x: left / width, y: top / height, width: (right - left + 1) / width, height: (bottom - top + 1) / height };
  } finally {
    mask.close();
  }
}

async function createLocator(annotation, mimeType) {
  if (!annotation?.original_image_url) throw new Error("该批注没有可用的原帧");
  const original = await fetchMaterial(annotation.original_image_url, "image");
  const image = await createImageBitmap(original);
  try {
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("浏览器无法生成定位参考图");
    const maskBox = await maskBounds(annotation.mask_image_url, canvas, ctx).catch(() => null);
    const boxes = maskBox ? [maskBox] : (annotation.entities || []).map((entity) => entity.bounds).filter((bounds) =>
      bounds && [bounds.x, bounds.y, bounds.width, bounds.height].every(Number.isFinite),
    );
    if (!boxes.length) {
      const scale = Math.max(1, 300 / Math.min(image.width, image.height));
      canvas.width = Math.ceil(image.width * scale);
      canvas.height = Math.ceil(image.height * scale);
      ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
    } else {
      const left = Math.max(0, Math.floor((Math.min(...boxes.map((b) => b.x)) - 0.12) * image.width));
      const top = Math.max(0, Math.floor((Math.min(...boxes.map((b) => b.y)) - 0.12) * image.height));
      const right = Math.min(image.width, Math.ceil((Math.max(...boxes.map((b) => b.x + b.width)) + 0.12) * image.width));
      const bottom = Math.min(image.height, Math.ceil((Math.max(...boxes.map((b) => b.y + b.height)) + 0.12) * image.height));
      if (right <= left || bottom <= top) throw new Error("无法确定参考图范围");
      const width = right - left;
      const height = bottom - top;
      // 全能参考 rejects images with a short edge below 300 px.
      const scale = Math.max(1, 300 / Math.min(width, height));
      canvas.width = Math.ceil(width * scale);
      canvas.height = Math.ceil(height * scale);
      ctx.drawImage(image, left, top, width, height, 0, 0, canvas.width, canvas.height);
    }
    const blob = await new Promise((resolve) => canvas.toBlob(resolve, mimeType, 0.95));
    if (!blob) throw new Error("无法生成定位参考图");
    return blob;
  } finally {
    image.close();
  }
}

function locatorFilename(mime) {
  return mime === "image/jpeg" ? "frameanno-location.jpg" : "frameanno-location.png";
}

async function downloadLocator() {
  const annotation = session.annotations?.[Number(byId("locatingFrame").value)];
  const mime = materialSlots(review.sourceUrl)?.imageType || "image/png";
  const blob = await createLocator(annotation, mime);
  const url = URL.createObjectURL(blob);
  try {
    await chrome.downloads.download({ url, filename: locatorFilename(mime), saveAs: true });
  } catch (error) {
    URL.revokeObjectURL(url);
    throw error;
  }
}

async function prepareVideo(sessionId) {
  const key = "original:" + sessionId;
  const original = (await chrome.storage.session.get(key))[key];
  if (original) {
    try {
      const blob = await fetchMaterial(original.url, "video");
      if (blob.size === original.size && blob.type === "video/mp4") {
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", await blob.arrayBuffer()));
        if (digest.every((byte, index) => byte === original.digest[index])) {
          return { blob, name: "frameanno-original.mp4" };
        }
      }
    } catch {
      // Signed links can expire before the review is submitted.
    }
  }
  const media = await request("FRAMEANNO_GET_VIDEO", { sessionId });
  return { blob: await fetchMaterial(media.url, "video"), name: "frameanno-review.mp4" };
}

async function fitSmartEdit(video, batch, limit) {
  const { Input, MP4, BlobSource, Output, Mp4OutputFormat, BufferTarget, Conversion } = await import("./mediabunny.mjs");
  const input = new Input({ formats: [MP4], source: new BlobSource(video.blob) });
  try {
    const trim = editWindow(session.annotations, await input.computeDuration(), limit);
    if (!trim) return;
    setStatus(`正在按 ${limit} 秒适配窗口截取 ${trim.start.toFixed(2)}–${trim.end.toFixed(2)} 秒，请保持窗口打开…`);
    const output = new Output({ format: new Mp4OutputFormat(), target: new BufferTarget() });
    const conversion = await Conversion.init({ input, output, trim, tracks: "primary" });
    if (!conversion.isValid || conversion.discardedTracks.some(({ track }) => track.isVideoTrack() || track.isAudioTrack())) {
      throw new Error("浏览器无法完整保留片段的音视频轨道，请使用支持 H.264 和 AAC 的 Chrome。");
    }
    await conversion.execute();
    video.blob = new Blob([output.target.buffer], { type: "video/mp4" });
    batch.trim = trim;
  } finally {
    input.dispose();
  }
}

async function stageMaterial(kind, batch) {
  if (preparing && !batch) return;
  const tab = batch?.tab || await getHandoffTab();
  const slots = materialSlots(review?.sourceUrl);
  const slot = slots?.[kind];
  if (!slot || !tab?.id || !matchesSourcePlatform(review.sourceUrl, tab.url)) {
    throw new Error("请先在该平台的编辑页面打开扩展");
  }
  const sessionId = session.session_id;
  const annotation = session.annotations?.[Number(byId("locatingFrame").value)];
  const transferId = crypto.randomUUID();
  async function send(step, extra) {
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: "FRAMEANNO_STAGE_MATERIAL", pageUrl: tab.url, transferId, step, ...extra,
    });
    if (!result?.ok) throw new Error(result?.error || "网页尚未连接扩展，请刷新后再试");
  }
  preparing = true;
  setStatus(`正在准备${slot}，请保持扩展窗口打开…`);
  try {
    const video = kind === "video" ? await prepareVideo(sessionId) : null;
    if (video && batch && new URL(tab.url).hostname === "jimeng.jianying.com" &&
        /[?&](tool_key=smart_edit|toolId=23143234595852)(&|$)/.test(tab.url)) {
      await fitSmartEdit(video, batch, 30);
    }
    const blob = video?.blob ?? await createLocator(annotation, slots.imageType || "image/png");
    await send("start", {
      kind, slot, size: blob.size, batchId: batch?.id,
      typeOfFile: kind === "video" ? "video/mp4" : blob.type,
      name: video?.name ?? locatorFilename(blob.type),
    });
    // Chrome extension messages use JSON. Transfer small chunks to stay below its message size limit.
    const chunkSize = 512 * 1024;
    for (let offset = 0; offset < blob.size; offset += chunkSize) {
      const part = blob.slice(offset, offset + chunkSize);
      const data = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result.split(",")[1]);
        reader.onerror = reject;
        reader.readAsDataURL(part);
      });
      await send("chunk", { data });
    }
    await send("ready");
    if (batch) return;
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    window.close();
  } finally {
    if (!batch) preparing = false;
  }
}

async function applyChanges() {
  if (preparing) return;
  preparing = true;
  const controls = [...document.querySelectorAll("button,select,textarea")].filter(control => !control.disabled);
  controls.forEach(control => { control.disabled = true; });
  let batch;
  try {
    const tab = await getHandoffTab();
    if (!tab?.id || !matchesSourcePlatform(review.sourceUrl, tab.url)) throw new Error("请先打开来源平台编辑页");
    batch = { tab, id: crypto.randomUUID() };
    await stageMaterial("video", batch);
    let text = shiftEditTimes(prompt.value.trim(), batch.trim?.start ?? 0);
    if (!byId("stageLocator").hidden) {
      await stageMaterial("image", batch);
      const frame = session.annotations[Number(byId("locatingFrame").value)];
      const seconds = Number((Number(frame.frame_sec ?? frame.timestamp_sec) - (batch.trim?.start ?? 0)).toFixed(3));
      const timed = Number.isFinite(seconds);
      const guidance = /\p{Script=Han}/u.test(text)
        ? `参考图仅用于定位${timed ? `第 ${seconds} 秒的` : ""}修改区域，保持原视频构图。`
        : `Use the reference image only to locate the edit${timed ? ` at ${seconds}s` : ""}. Preserve the original framing.`;
      text += `\n\n${guidance}`;
    }
    const result = await chrome.tabs.sendMessage(tab.id, {
      type: "FRAMEANNO_FILL_INPUT", pageUrl: tab.url, autoPrompt: true,
      batchId: batch.id, trim: batch.trim, text, replace: false,
    });
    if (!result?.ok) throw new Error(result?.error || "请点击平台的提示词输入框，再应用修改");
    await chrome.tabs.update(tab.id, { active: true });
    await chrome.windows.update(tab.windowId, { focused: true });
    window.close();
  } catch (error) {
    if (batch) await chrome.tabs.sendMessage(batch.tab.id, {
      type: "FRAMEANNO_CANCEL_BATCH", batchId: batch.id,
    }).catch(() => {});
    throw error;
  } finally {
    preparing = false;
    controls.forEach(control => { control.disabled = false; });
    updateActions();
  }
}

async function fillPrompt(replace) {
  const text = prompt.value.trim();
  if (!text) return;
  const tab = await getHandoffTab();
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
      autoPrompt: !replace && formatSelect.value !== "markdown" && Boolean(materialSlots(review?.sourceUrl)),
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
byId("applyBtn").addEventListener("click", run(applyChanges));
byId("fillBtn").addEventListener("click", run(() => fillPrompt(false)));
byId("replaceBtn").addEventListener("click", run(() => fillPrompt(true)));
byId("stageVideo").addEventListener("click", run(() => stageMaterial("video")));
byId("stageLocator").addEventListener("click", run(() => stageMaterial("image")));
byId("downloadLocator").addEventListener("click", run(downloadLocator));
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
