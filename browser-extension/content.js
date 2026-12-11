(() => {
  const attached = new Map();
  let lastFocusedInput;
  let toastContainer;

  function showToast(text, action) {
    const toast = document.createElement("div");
    toast.setAttribute("role", "status");
    toast.textContent = text;
    Object.assign(toast.style, {
      padding: "10px 14px",
      borderRadius: "10px",
      border: "1px solid rgba(94, 242, 255, 0.5)",
      background: "rgba(11, 14, 21, 0.94)",
      color: "#eef2f8",
      fontSize: "13px",
      fontFamily: "Inter, system-ui, sans-serif",
      boxShadow: "0 8px 28px rgba(0,0,0,0.45)",
      maxWidth: "min(360px, calc(100vw - 36px))",
    });
    if (action) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = action.label;
      button.addEventListener("mousedown", (event) => event.preventDefault());
      button.style.marginInlineStart = "8px";
      button.addEventListener("click", async () => {
        try {
          if (await action.run()) {
            toast.remove();
            return;
          }
        } catch {
          // The toolbar remains available if opening the popup fails.
        }
        button.replaceWith(document.createTextNode(" 请点击工具栏上的 FrameAnno 图标。"));
      });
      const dismiss = document.createElement("button");
      dismiss.type = "button";
      dismiss.textContent = "关闭";
      dismiss.style.marginInlineStart = "5px";
      dismiss.addEventListener("click", () => toast.remove());
      toast.append(button, dismiss);
    }
    if (!toastContainer) {
      toastContainer = document.createElement("div");
      Object.assign(toastContainer.style, {
        position: "fixed",
        right: "18px",
        bottom: "18px",
        zIndex: "2147483647",
        display: "grid",
        gap: "6px",
      });
      document.documentElement.appendChild(toastContainer);
    }
    toastContainer.append(toast);
    if (!action) setTimeout(() => toast.remove(), 4000);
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
    return el.isContentEditable;
  }

  document.addEventListener("focusin", (event) => {
    if (isEditable(event.target)) lastFocusedInput = event.target;
  });

  async function fillEditable(el, text, replace) {
    el.focus();
    if (el.tagName === "TEXTAREA" || el.tagName === "INPUT") {
      const proto =
        el.tagName === "TEXTAREA"
          ? window.HTMLTextAreaElement.prototype
          : window.HTMLInputElement.prototype;
      const setter = Object.getOwnPropertyDescriptor(proto, "value")?.set;
      const value = replace || !el.value ? text : `${el.value}${el.tagName === "INPUT" ? " " : "\n\n"}${text}`;
      if (setter) setter.call(el, value);
      else el.value = value;
      el.dispatchEvent(new InputEvent("input", { bubbles: true, data: text, inputType: "insertText" }));
      el.dispatchEvent(new Event("change", { bubbles: true }));
    } else {
      const original = el.innerText.trim();
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      if (!replace) {
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        let end = null;
        while (walker.nextNode()) end = walker.currentNode;
        if (end) {
          range.setStart(end, end.length);
          range.collapse(true);
        } else {
          range.collapse(false);
        }
      }
      selection?.removeAllRanges();
      selection?.addRange(range);
      const content = !replace && original ? `\n\n${text}` : text;
      // Rich-text editors can use paste to update their own document model.
      const clipboardData = new DataTransfer();
      clipboardData.setData("text/plain", content);
      const paste = new ClipboardEvent("paste", { clipboardData, bubbles: true, cancelable: true });
      if (el.dispatchEvent(paste) && el.innerText.trim() === original) {
        selection?.removeAllRanges();
        selection?.addRange(range);
        document.execCommand("insertText", false, content);
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
      const normalize = (value) => value.replace(/\s+/g, "");
      if (!el.isConnected || normalize(el.innerText) !== normalize(replace ? text : original + text)) {
        throw new Error("平台未保留写入结果");
      }
    }
    const prevOutline = el.style.outline;
    el.style.outline = "2px solid #5ef2ff";
    setTimeout(() => {
      el.style.outline = prevOutline;
    }, 1400);
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "FRAMEANNO_REVIEW_READY") {
      showToast(`批注已完成 · ${msg.title}（${msg.count} 条）`, {
        label: "查看结果",
        run: async () => (await chrome.runtime.sendMessage({ type: "FRAMEANNO_OPEN_RESULT", sessionId: msg.sessionId }))?.ok,
      });
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type !== "FRAMEANNO_FILL_INPUT") return;
    const target = lastFocusedInput || document.activeElement;
    if (msg.pageUrl !== location.href || !isEditable(target) || !isVisible(target)) {
      sendResponse({ ok: false });
      return;
    }
    fillEditable(target, msg.text, msg.replace === true)
      .then(() => {
        showToast("FrameAnno 批注已填入输入框");
        sendResponse({ ok: true });
      })
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  });

  function getVideoSource(video) {
    const src = video.currentSrc || video.src;
    return /^https?:\/\//i.test(src) && !video.mediaKeys && !/\.(?:m3u8|mpd)(?:[?#]|$)/i.test(src) ? src : "";
  }

  let frame;
  function schedulePosition() {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      for (const [video, btn] of attached) {
        const rect = video.getBoundingClientRect();
        const visible = video.isConnected && isVisible(video) && rect.width >= 160 && rect.height >= 90
          && rect.right > 0 && rect.left < innerWidth && rect.bottom > 0 && rect.top < innerHeight;
        btn.hidden = !visible;
        if (!visible) continue;
        const src = getVideoSource(video);
        const label = !src ? "视频需手动上传" : btn.dataset.imported ? "打开 FrameAnno 项目" : "导入 FrameAnno";
        if (!btn.disabled && btn.textContent !== label) btn.textContent = label;
        btn.style.top = `${Math.max(8, Math.min(innerHeight - btn.offsetHeight - 8, rect.top + 8))}px`;
        btn.style.left = `${Math.max(8, Math.min(innerWidth - btn.offsetWidth - 8, rect.left + 8))}px`;
      }
    });
  }

  const resizeObserver = new ResizeObserver(schedulePosition);

  function attachButton(video) {
    if (attached.has(video)) return;

    const btn = document.createElement("button");
    btn.type = "button";
    btn.textContent = "导入 FrameAnno";
    btn.hidden = true;
    Object.assign(btn.style, {
      position: "fixed",
      zIndex: "2147483646",
      padding: "6px 11px",
      borderRadius: "8px",
      border: "1px solid rgba(94, 242, 255, 0.55)",
      background: "rgba(11, 14, 21, 0.88)",
      color: "#eef2f8",
      fontSize: "12px",
      fontFamily: "Inter, system-ui, sans-serif",
      fontWeight: "600",
      whiteSpace: "nowrap",
      cursor: "pointer",
      backdropFilter: "blur(8px)",
      boxShadow: "0 6px 20px rgba(0,0,0,0.5)",
    });

    let imported;
    btn.addEventListener("click", async (e) => {
      e.preventDefault();
      e.stopPropagation();
      const src = getVideoSource(video);
      if (!src) {
        showToast("此播放器未提供可直接读取的视频，请下载原片后在 FrameAnno 上传。");
        return;
      }
      if (imported?.src === src) {
        window.open(imported.url, "_blank", "noopener");
        return;
      }
      btn.disabled = true;
      btn.textContent = "上传中…";
      try {
        const pageVideos = [...document.querySelectorAll("video")];
        const videoTitle = video.getAttribute("aria-label") || video.title ||
          (pageVideos.length > 1 ? `视频 ${pageVideos.indexOf(video) + 1} · ${document.title}` : document.title);
        const res = await chrome.runtime.sendMessage({
          type: "FRAMEANNO_IMPORT_VIDEO",
          url: src,
          title: videoTitle.slice(0, 80) || "网页视频",
          durationSec: Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 30,
        });
        if (!res?.ok) throw new Error(res?.error || "导入失败");
        imported = { src, url: res.url };
      } catch (err) {
        showToast(`导入失败：${err.message || err}`);
      } finally {
        btn.disabled = false;
        if (imported?.src === getVideoSource(video)) btn.dataset.imported = "true";
        schedulePosition();
      }
    });

    for (const event of ["loadstart", "loadedmetadata", "emptied"]) {
      video.addEventListener(event, () => {
        if (imported?.src !== getVideoSource(video)) delete btn.dataset.imported;
        schedulePosition();
      });
    }
    document.documentElement.appendChild(btn);
    attached.set(video, btn);
    resizeObserver.observe(video);
  }

  function scan() {
    for (const [video, btn] of attached) {
      if (video.isConnected) continue;
      resizeObserver.unobserve(video);
      btn.remove();
      attached.delete(video);
    }
    document.querySelectorAll("video").forEach(attachButton);
    schedulePosition();
  }

  chrome.storage.sync.get("frameannoUrl", (data) => {
    try {
      if (new URL(data.frameannoUrl || "https://frameanno.com").origin === location.origin) return;
    } catch {
      // An invalid configuration can be corrected in the popup.
    }
    scan();
    addEventListener("scroll", schedulePosition, { capture: true, passive: true });
    addEventListener("resize", schedulePosition);
    new MutationObserver(scan).observe(document.documentElement, { childList: true, subtree: true });
  });
})();
