(() => {
  const attached = new WeakSet();

  function showToast(text) {
    const toast = document.createElement("div");
    toast.textContent = text;
    Object.assign(toast.style, {
      position: "fixed",
      right: "18px",
      bottom: "18px",
      zIndex: "2147483647",
      padding: "10px 14px",
      borderRadius: "10px",
      border: "1px solid rgba(94, 242, 255, 0.5)",
      background: "rgba(11, 14, 21, 0.94)",
      color: "#eef2f8",
      fontSize: "13px",
      fontFamily: "Inter, system-ui, sans-serif",
      boxShadow: "0 8px 28px rgba(0,0,0,0.45)",
    });
    document.documentElement.appendChild(toast);
    setTimeout(() => toast.remove(), 2600);
  }

  function isVisible(el) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width >= 40 && r.height >= 20;
  }

  function isEditable(el) {
    if (!el || el.disabled || el.readOnly) return false;
    if (el.tagName === "TEXTAREA") return true;
    if (el.tagName === "INPUT") {
      const t = (el.type || "text").toLowerCase();
      return t === "text" || t === "search";
    }
    return el.isContentEditable || el.getAttribute("role") === "textbox";
  }

  function findBestPromptInput() {
    const active = document.activeElement;
    if (isEditable(active) && isVisible(active)) return active;

    const candidates = Array.from(
      document.querySelectorAll('textarea, [contenteditable="true"], [role="textbox"]'),
    ).filter((el) => isEditable(el) && isVisible(el));
    if (!candidates.length) return null;

    const keywords = /prompt|提示|描述|输入|修改|生成|message|ask|chat|指令/i;
    let best = candidates[0];
    let bestScore = -1;
    for (const el of candidates) {
      const r = el.getBoundingClientRect();
      let score = Math.min(r.width, 800) * 0.5 + Math.min(r.height, 300);
      if (el.tagName === "TEXTAREA") score += 120;
      const hint = `${el.getAttribute("placeholder") || ""} ${el.getAttribute("aria-label") || ""} ${el.dataset?.placeholder || ""}`;
      if (keywords.test(hint)) score += 300;
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    return best;
  }

  function fillEditable(el, text) {
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const proto =
        el.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      if (setter) setter.call(el, text);
      else el.value = text;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection?.removeAllRanges();
      selection?.addRange(range);
      const inserted = document.execCommand("insertText", false, text);
      if (!inserted) {
        el.textContent = text;
        el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      }
    }
    const prevOutline = el.style.outline;
    el.style.outline = "2px solid #5ef2ff";
    setTimeout(() => {
      el.style.outline = prevOutline;
    }, 1400);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type !== "FRAMEANNO_FILL_INPUT") return;
    const target = findBestPromptInput();
    if (!target) {
      sendResponse({ ok: false, reason: "no_input_found" });
      return;
    }
    try {
      fillEditable(target, msg.text || "");
      showToast("FrameAnno 批注已填入输入框");
      sendResponse({ ok: true });
    } catch (err) {
      sendResponse({ ok: false, error: err?.message || String(err) });
    }
  });

  function attachButton(video) {
    if (attached.has(video)) return;
    attached.add(video);

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "FrameAnno 批注";
    Object.assign(btn.style, {
      position: "fixed",
      zIndex: "2147483646",
      display: "none",
      padding: "6px 11px",
      borderRadius: "8px",
      border: "1px solid rgba(94, 242, 255, 0.55)",
      background: "rgba(11, 14, 21, 0.88)",
      color: "#eef2f8",
      fontSize: "12px",
      fontFamily: "Inter, system-ui, sans-serif",
      fontWeight: "600",
      cursor: "pointer",
      backdropFilter: "blur(8px)",
      boxShadow: "0 6px 20px rgba(0,0,0,0.5)",
    });

    let hideTimer = null;
    const position = () => {
      const r = video.getBoundingClientRect();
      if (r.width < 160 || r.height < 90 || r.bottom < 0 || r.top > window.innerHeight) {
        btn.style.display = "none";
        return;
      }
      btn.style.top = `${Math.max(8, r.top + 10)}px`;
      btn.style.left = `${Math.max(8, r.right - 126)}px`;
      btn.style.display = "block";
    };
    const scheduleHide = () => {
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        btn.style.display = "none";
      }, 300);
    };

    video.addEventListener("mouseenter", () => {
      clearTimeout(hideTimer);
      position();
    });
    video.addEventListener("mouseleave", scheduleHide);
    btn.addEventListener("mouseenter", () => clearTimeout(hideTimer));
    btn.addEventListener("mouseleave", scheduleHide);

    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const src = video.currentSrc || video.src;
      if (!src) {
        alert("未检测到可直接读取的视频地址");
        return;
      }
      btn.disabled = true;
      btn.textContent = "上传中…";
      try {
        const res = await chrome.runtime.sendMessage({
          type: "FRAMEANNO_IMPORT_VIDEO",
          url: src,
          title: document.title.slice(0, 80) || "网页视频",
          durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 30,
        });
        if (!res?.ok) throw new Error(res?.error || "导入失败");
      } catch (err) {
        alert(`FrameAnno 导入失败：${err.message || err}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "FrameAnno 批注";
      }
    });

    document.documentElement.appendChild(btn);
  }

  function scan() {
    document.querySelectorAll("video").forEach(attachButton);
  }

  scan();
  new MutationObserver(scan).observe(document.documentElement, {
    childList: true,
    subtree: true,
  });
})();
