(() => {
  const attached = new Map();
  let lastFocusedInput;
  let toastContainer;
  let material;
  const pending = [];
  let materialNotice;
  let materialTimeout;

  let uploadObserver;
  let selectedSlot;
  function clearMaterial() {
    uploadObserver?.disconnect();
    selectedSlot = undefined;
    pending.length = 0;
    if (location.hostname === "jimeng.jianying.com") document.dispatchEvent(new Event("frameanno:disarm"));
    clearTimeout(materialTimeout);
    materialNotice?.remove();
    materialNotice = undefined;
    material = undefined;
  }

    const labels = {
      "待编辑视频": /^(待编辑视频|编辑视频|上传待编辑视频|Base video|Edit video)$/i,
      "全能参考图片": /^(全能参考图片|全能参考|参考图片|Reference image)$/i,
      "从本地上传": /^从本地上传$/,
    "参考内容": /^(上传参考内容|参考内容|Reference content)$/i,
      "Runway 原片": /^(Add Source Video|Upload video|Select video|上传视频)$/i,
    };
  function inEditStudio() {
    return Boolean(document.querySelector('button[aria-label="Add Source Video"]')) || /edit-studio/i.test(location.pathname) ||
      [...document.querySelectorAll('h1,h2,[aria-selected="true"],[aria-current="page"]')]
        .some(el => isVisible(el) && /^edit studio$/i.test(el.innerText.trim()));
  }

  document.addEventListener("click", (event) => {
    if (!material?.file || !event.isTrusted) return;
    const label = labels[material.slot];
    const matches = event.composedPath().slice(0, 5).some(el =>
      [el.ariaLabel, el.title, el.innerText].some(text => label?.test(text?.trim())));

    selectedSlot = matches ? material : undefined;
    const current = selectedSlot;
    setTimeout(() => { if (selectedSlot === current) selectedSlot = undefined; }, 1500);
  }, true);
  document.addEventListener("frameanno:picker", supplyMaterial, true);
  document.addEventListener("click", supplyMaterial, true);
  function supplyMaterial(event) {
    const input = event.type === "frameanno:picker" ? event.relatedTarget : event.target;
    if (!material?.file || input?.tagName !== "INPUT" || input.type !== "file" || input.disabled) return;
    if (material.pageUrl !== location.href) return clearMaterial();
    if (selectedSlot !== material) {
      if (!event.isTrusted || event.type === "frameanno:picker") return;
      const container = input.closest?.('label,button,[role="button"],[data-upload]');
      const label = labels[material.slot];
      if (![input.ariaLabel, input.title, container?.ariaLabel, container?.innerText]
        .some(text => label?.test(text?.trim()))) return;
    }
    if (material.slot === "Runway 原片" && !inEditStudio()) return;
    const accepted = input.accept.toLowerCase().split(",").map((part) => part.trim()).filter(Boolean);
    const file = material.file;
    if (accepted.length && !accepted.some((part) => part === file.type || (part === "image/jpg" && file.type === "image/jpeg") ||
      (part.endsWith("/*") && file.type.startsWith(part.slice(0, -1))) ||
      (part.startsWith(".") && (file.name.endsWith(part) || (part === ".jpeg" && file.type === "image/jpeg"))))) return;

    event.preventDefault();
    event.stopImmediatePropagation();
    const transfer = new DataTransfer();
    transfer.items.add(file);
    input.files = transfer.files;
    if (material.name === "frameanno-review.mp4") showToast("原片不可用，已使用 FrameAnno 转码审阅版。");
    const deferred = material.deferred;
    const next = pending.shift();
    clearMaterial();
    input.dispatchEvent(new Event("input", { bubbles: true, composed: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
    if (deferred) return waitForEditor(deferred, next);
    if (next) {
      material = next;
      queueMicrotask(() => { if (material === next) offerMaterial(); });
      return;
    }
    showToast("素材已交给上传控件，请核对平台的素材缩略图或上传状态。");
  }

  function dropFiles(target, files) {
    const dataTransfer = new DataTransfer();
    for (const file of files) dataTransfer.items.add(file);
    const options = { dataTransfer, bubbles: true, cancelable: true };
    target.dispatchEvent(new DragEvent("dragenter", options));
    const allowed = !target.dispatchEvent(new DragEvent("dragover", options));
    if (allowed && !target.dispatchEvent(new DragEvent("drop", options))) return true;
    target.dispatchEvent(new DragEvent("dragleave", options));
    return false;
  }

  function matchUpload() {
    const label = labels[material.slot];
    if (!label) return;
    if (material.slot === "Runway 原片" && !inEditStudio()) return;
    const candidates = [...(document.querySelectorAll?.('input[type="file"]') || [])].filter((input) => {
      if (input.disabled || input.files.length || !input.accept) return false;
      const container = input.closest('label,button,[role="button"],[data-upload]') || input.parentElement;
      if (!container?.getClientRects().length || container.querySelectorAll('input[type="file"]').length !== 1) return false;
      if (!isVisible(container) && !isVisible(input)) return false;
      return [input.ariaLabel, container.ariaLabel, container.innerText].some((text) => label.test(text?.trim()));
    });
    if (!candidates.length && location.hostname === "jimeng.jianying.com" &&
        material.batchId && ["从本地上传", "参考内容"].includes(material.slot) && !material.pickerAttempted) {
      const selector = smartEdit() ? 'button,[role="button"]' : ':is(button,[role="button"])[aria-label="参考内容"]';
      const buttons = [...document.querySelectorAll(selector)]
        .filter(button => !smartEdit() || label.test(button.ariaLabel || button.innerText?.trim()))
        .filter(button => !button.disabled && button.ariaDisabled !== "true" && button.getAttribute("aria-busy") !== "true" && isVisible(button, 16));
      if (buttons.length === 1) {
        const current = material;
        current.pickerAttempted = true;
        if (smartEdit() && current.slot === "参考内容") {
          if (dropFiles(buttons[0], [current.file])) {
            clearMaterial();
            return showToast("已向即梦发送定位图，请核对缩略图");
          }
        }
        selectedSlot = current;
        document.dispatchEvent(new Event("frameanno:arm"));
        try {
          buttons[0].click();
        } finally {
          setTimeout(() => { if (selectedSlot === current) selectedSlot = undefined; }, 1000);
        }
      }
      return;
    }
    if (candidates.length === 1) {
      selectedSlot = material;
      supplyMaterial({ target: candidates[0], preventDefault() {}, stopImmediatePropagation() {} });
      selectedSlot = undefined;
    }
  }

  function stageMaterial(msg) {
    if (msg.pageUrl !== location.href) throw new Error("页面已切换，请重新打开扩展");
    if (msg.step === "start") {
      if (!Number.isSafeInteger(msg.size) || msg.size < 1 || msg.size > 250 * 1024 * 1024) {
        throw new Error("素材超过扩展可传输的大小，请下载后上传");
      }
      const allowedTypes = msg.kind === "image" ? ["image/png", "image/jpeg"] : msg.kind === "video" ? ["video/mp4"] : [];
      if (!allowedTypes.includes(msg.typeOfFile)) throw new Error("不支持的素材类型");
      if (msg.batchId && msg.kind === "image") {
        if (pending.length !== 1 || pending[0].batchId !== msg.batchId) throw new Error("视频准备已过期，请重试");
        clearTimeout(materialTimeout);
      } else {
        clearMaterial();
      }
      material = { ...msg, chunks: [], received: 0 };
      materialTimeout = setTimeout(clearMaterial, 120000);
      return;
    }
    if (!material || material.transferId !== msg.transferId || material.file) throw new Error("素材传输已失效");
    if (msg.step === "chunk") {
      const bytes = Uint8Array.from(atob(msg.data), (char) => char.charCodeAt(0));
      if (material.received + bytes.length > material.size) throw new Error("素材数据不完整");
      material.chunks.push(bytes);
      material.received += bytes.length;
      return;
    }
    if (msg.step !== "ready" || material.received !== material.size) throw new Error("素材数据不完整");
    material.file = new File(material.chunks, material.name, { type: material.typeOfFile });
    material.chunks = [];
    if (material.batchId) {
      pending.push(material);
      material = undefined;
      return;
    }
    offerMaterial();
  }

  function offerMaterial() {
    if (material.pageUrl !== location.href) return clearMaterial();
    const offered = material;
    matchUpload();
    if (material !== offered) return;
    if (material.batchId) {
      uploadObserver = new MutationObserver(() => {
        if (material?.file && material.pageUrl === location.href) matchUpload();
      });
      uploadObserver.observe(document.documentElement, { childList: true, subtree: true });
    }
    if (location.hostname === "jimeng.jianying.com") document.dispatchEvent(new Event("frameanno:arm"));
    clearTimeout(materialTimeout);
    materialTimeout = setTimeout(clearMaterial, 120000);
    materialNotice = showToast(`素材已准备。点击平台的「${material.slot}」上传入口。`, {
      label: "取消传入",
      run: () => { clearMaterial(); return true; },
      onDismiss: clearMaterial,
    });
  }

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
      Object.assign(button.style, {
        padding: "4px 9px",
        borderRadius: "6px",
        border: "1px solid rgba(255,255,255,0.6)",
        background: "#eef3fb",
        color: "#090d16",
        fontSize: "12px",
        fontWeight: "600",
        cursor: "pointer",
      });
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
      Object.assign(dismiss.style, {
        marginInlineStart: "6px",
        padding: "4px 8px",
        borderRadius: "6px",
        border: "1px solid rgba(255,255,255,0.16)",
        background: "transparent",
        color: "#939fb3",
        fontSize: "12px",
        cursor: "pointer",
      });
      dismiss.addEventListener("click", () => {
        action.onDismiss?.();
        toast.remove();
      });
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
    return toast;
  }

  function isVisible(el, minWidth = 40) {
    if (!el || !el.isConnected) return false;
    const style = window.getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden" || Number(style.opacity) === 0) {
      return false;
    }
    const r = el.getBoundingClientRect();
    return r.width >= minWidth && r.height >= 20;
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

  function smartEdit() {
    return location.hostname === "jimeng.jianying.com" && /[?&](tool_key=smart_edit|toolId=23143234595852)(&|$)/.test(location.href);
  }

  function smartButton(name) {
    return [...document.querySelectorAll('button,[role="button"]')].find(button =>
      (button.ariaLabel || button.innerText?.trim()) === name && isVisible(button, 16));
  }

  function smartEditor() {
    let parent = smartButton("上传参考内容")?.parentElement;
    while (parent && parent !== document.body) {
      const editors = [...parent.querySelectorAll('textarea,[contenteditable="true"],[contenteditable="plaintext-only"]')]
        .filter(el => isEditable(el) && isVisible(el) && !/搜索|search/i.test(`${el.placeholder} ${el.ariaLabel}`));
      if (editors.length) return editors.length === 1 ? editors[0] : undefined;
      parent = parent.parentElement;
    }
  }

  function waitForEditor(msg, next) {
    const waiting = { batchId: msg.batchId };
    const upload = smartButton("从本地上传");
    material = waiting;
    const check = () => {
      if (material !== waiting) return;
      if (location.href !== msg.pageUrl) return clearMaterial();
      const editor = smartEditor();
      if (!editor) {
        const retry = smartButton("从本地上传");
        if (retry && retry !== upload) {
          clearMaterial();
          showToast("即梦已返回上传页，请检查视频后重新应用修改。");
        }
        return;
      }
      uploadObserver.disconnect();
      fillEditable(editor, msg.text, false).then(() => {
        if (material !== waiting) return;
        clearMaterial();
        if (!next) return showToast("已填入智能编辑指令");
        material = next;
        offerMaterial();
      }).catch(() => {
        if (material !== waiting) return;
        clearMaterial();
        showToast("即梦未保留指令，请重新应用修改");
      });
    };
    uploadObserver = new MutationObserver(check);
    uploadObserver.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
    materialTimeout = setTimeout(() => {
      clearMaterial();
      showToast("等待即梦编辑器超时，请检查视频上传状态后重新应用修改");
    }, 120000);
    check();
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === "FRAMEANNO_CANCEL_BATCH" && msg.batchId) {
      if (material?.batchId === msg.batchId || pending[0]?.batchId === msg.batchId) clearMaterial();
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === "FRAMEANNO_STAGE_MATERIAL") {
      try {
        stageMaterial(msg);
        sendResponse({ ok: true });
      } catch (error) {
        sendResponse({ ok: false, error: error.message });
      }
      return;
    }
    if (msg?.type === "FRAMEANNO_REVIEW_READY") {
      showToast(`批注已完成：${msg.title}（${msg.count} 条）`, {
        label: "查看结果",
        run: async () => (await chrome.runtime.sendMessage({ type: "FRAMEANNO_OPEN_RESULT", sessionId: msg.sessionId }))?.ok,
      });
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type !== "FRAMEANNO_FILL_INPUT") return;
    if (msg.batchId && pending[0]?.batchId !== msg.batchId) {
      sendResponse({ ok: false, error: "素材已过期，请重新应用" });
      return;
    }
    let target = lastFocusedInput || document.activeElement;
    if (smartEdit() && msg.pageUrl === location.href && msg.batchId && smartButton("从本地上传")) {
      material = pending.shift();
      material.slot = "从本地上传";
      material.deferred = msg;
      offerMaterial();
      sendResponse({ ok: true });
      return;
    }
    if (smartEdit() && msg.trim) {
      sendResponse({ ok: false, error: "请返回即梦智能编辑上传页，以便载入与批注时间对应的片段。" });
      return;
    }
    if (smartEdit() && msg.autoPrompt) {
      target = smartEditor();
      if (target && msg.batchId && pending[0]?.kind === "video") pending.shift();
    } else if (msg.autoPrompt) {
      const editors = [...document.querySelectorAll('textarea,[contenteditable="true"],[contenteditable="plaintext-only"]')];
      const prompts = editors.filter((editor) => {
        if (!isEditable(editor) || !isVisible(editor)) return false;
        const hints = [editor.ariaLabel, editor.placeholder, editor.dataset.placeholder, editor.getAttribute("aria-placeholder"), editor.getAttribute("aria-label")].join(" ");
        return /提示词|描述.*(?:画面|视频|修改|想要|创意)|prompt|describe.*(?:video|scene|edit)/i.test(hints);
      });
      const selected = prompts.includes(target) || (!prompts.length && editors.includes(target) && !/搜索|search/i.test([target.placeholder, target.ariaLabel, target.dataset.placeholder].join(" "))) ? target : undefined;
      target = prompts.length === 1 ? prompts[0] : selected;
    }
    if (msg.pageUrl !== location.href || !isEditable(target) || !isVisible(target)) {
      sendResponse({ ok: false });
      return;
    }
    const existing = target.value ?? target.innerText ?? "";
    const alreadyApplied = msg.batchId && existing.trimEnd().endsWith(msg.text);
    const write = alreadyApplied ? Promise.resolve() : fillEditable(target, msg.text, msg.replace === true);
    write
      .then(async () => {
        if (msg.batchId && pending[0]?.batchId === msg.batchId) {
          const omni = /(^|\.)(klingai\.com|kling\.ai|klingai\.kuaishou\.com)$/.test(location.hostname)
            && [...document.querySelectorAll('button,[role="button"]')].some(button =>
              isVisible(button) && /^(全能参考|Omni Reference)$/i.test(button.innerText.trim()));
          const sourceButton = pending[0].slot === "Runway 原片" && (smartButton("Add Source Video") || smartButton("Source Video"));
          if (sourceButton && dropFiles(sourceButton, [pending[0].file])) {
            clearMaterial();
            showToast("已向 Runway 发送视频和指令，请核对 Source Video");
            sendResponse({ ok: true });
            return;
          }
          const countSlots = () => [...document.querySelectorAll('button,[role="button"]')]
            .filter(button => /^(替换|Replace)$/i.test(button.ariaLabel || button.innerText?.trim())).length;
          const initialSlots = omni ? countSlots() : 0;
          if (omni && dropFiles(target, [pending[0].file])) {
            const image = pending[1];
            if (image) {
              for (let attempt = 0; attempt < 24 && countSlots() <= initialSlots; attempt++) {
                await new Promise(resolve => setTimeout(resolve, 350));
              }
              if (pending[1] !== image || location.href !== msg.pageUrl) {
                sendResponse({ ok: false, error: "页面或素材已切换" });
                return;
              }
              if (countSlots() <= initialSlots) {
                material = pending.shift();
                offerMaterial();
                showToast("可灵尚未显示新素材，请核对视频上传状态。若已上传，请单独添加定位图。");
                sendResponse({ ok: true });
                return;
              }
              if (!target.isConnected || !dropFiles(target, [image.file])) {
                pending.shift();
                material = pending.shift();
                offerMaterial();
                sendResponse({ ok: true });
                return;
              }
            }
            clearMaterial();
            showToast("已向可灵发送素材和指令，请核对参考区");
            sendResponse({ ok: true });
            return;
          }
          material = pending.shift();
          offerMaterial();
        } else {
          showToast("FrameAnno 批注已填入输入框");
        }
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
        btn.hidden = !visible || (smartEdit() && !getVideoSource(video));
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
          (pageVideos.length > 1 ? `视频 ${pageVideos.indexOf(video) + 1} - ${document.title}` : document.title);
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
