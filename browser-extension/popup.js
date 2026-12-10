const DEFAULT_URL = "https://frameanno.com";
const urlInput = document.getElementById("url");
const keyInput = document.getElementById("key");
const statusEl = document.getElementById("status");
const sessionSelect = document.getElementById("sessionSelect");
const formatSelect = document.getElementById("formatSelect");
const fillBtn = document.getElementById("fillBtn");
const refreshBtn = document.getElementById("refreshBtn");

function setStatus(msg, isError = false) {
  statusEl.style.color = isError ? "#ff7a90" : "#5ef2ff";
  statusEl.textContent = msg;
}

async function loadSessions() {
  sessionSelect.innerHTML = `<option value="">加载最近批注中…</option>`;
  fillBtn.disabled = true;
  const res = await chrome.runtime.sendMessage({ type: "FRAMEANNO_LIST_SESSIONS" });
  if (!res?.ok) {
    sessionSelect.innerHTML = `<option value="">${res?.error || "请先填写 API Key"}</option>`;
    return;
  }
  const sessions = res.sessions || [];
  if (!sessions.length) {
    sessionSelect.innerHTML = `<option value="">暂无批注会话</option>`;
    return;
  }
  sessionSelect.innerHTML = "";
  let defaultId = res.lastImportedSessionId || "";
  if (!sessions.some((s) => s.session_id === defaultId)) {
    const submitted = sessions.find((s) => s.review_status === "submitted");
    defaultId = (submitted || sessions[0]).session_id;
  }
  for (const s of sessions) {
    const opt = document.createElement("option");
    opt.value = s.session_id;
    const tag = s.review_status === "submitted" ? "[已提交]" : "[编辑中]";
    opt.textContent = `${tag} ${s.title} (${s.annotation_count}条)`;
    if (s.session_id === defaultId) opt.selected = true;
    sessionSelect.appendChild(opt);
  }
  fillBtn.disabled = false;
}

chrome.storage.sync.get(["frameannoUrl", "frameannoApiKey"], (data) => {
  urlInput.value = data.frameannoUrl || "";
  if (data.frameannoApiKey) {
    keyInput.value = data.frameannoApiKey;
    void loadSessions();
  }
});

document.getElementById("save").addEventListener("click", async () => {
  const rawUrl = urlInput.value.trim().replace(/\/+$/, "");
  const frameannoUrl = rawUrl || DEFAULT_URL;
  const frameannoApiKey = keyInput.value.trim();
  await chrome.storage.sync.set({ frameannoUrl, frameannoApiKey });
  setStatus("已保存");
  if (frameannoApiKey) void loadSessions();
});

refreshBtn.addEventListener("click", () => {
  setStatus("");
  void loadSessions();
});

fillBtn.addEventListener("click", async () => {
  const sessionId = sessionSelect.value;
  if (!sessionId) return;
  fillBtn.disabled = true;
  setStatus("正在拉取批注内容…");
  try {
    const res = await chrome.runtime.sendMessage({
      type: "FRAMEANNO_GET_SESSION",
      sessionId,
    });
    if (!res?.ok) throw new Error(res?.error || "拉取批注失败");
    const mode = formatSelect?.value || "prompt";
    const promptText = (res.session?.prompt_text || "").trim();
    const markdown = (res.session?.markdown || "").trim();
    const content = mode === "prompt" ? (promptText || markdown) : markdown;
    if (!content) throw new Error("该会话暂无可回填的批注内容");

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) throw new Error("未找到当前活动标签页");

    try {
      const fillRes = await chrome.tabs.sendMessage(tab.id, {
        type: "FRAMEANNO_FILL_INPUT",
        text: content,
      });
      if (fillRes?.ok) {
        setStatus(mode === "prompt" && promptText ? "精简 Prompt 已填入当前输入框！" : "完整 Markdown 已填入当前输入框！");
      } else {
        await navigator.clipboard.writeText(content);
        setStatus("当前页未找到输入框，已自动复制到剪贴板");
      }
    } catch {
      await navigator.clipboard.writeText(content);
      setStatus("当前页不支持注入，已自动复制到剪贴板");
    }
  } catch (err) {
    setStatus(err.message || String(err), true);
  } finally {
    fillBtn.disabled = false;
  }
});
