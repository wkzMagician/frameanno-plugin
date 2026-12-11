const platforms = [
  { hosts: ["klingai.com", "kling.ai", "klingai.kuaishou.com"], name: "可灵 · 全能参考" },
  { hosts: ["jimeng.jianying.com", "dreamina.capcut.com"], name: "即梦 · Seedance" },
  { hosts: ["runway.com", "runwayml.com"], name: "Runway · Edit Studio" },
];

function platformIndex(url) {
  try {
    const host = new URL(url).hostname;
    return platforms.findIndex(({ hosts }) => hosts.some((domain) => host === domain || host.endsWith(`.${domain}`)));
  } catch {
    return -1;
  }
}

export function matchesSourcePlatform(sourceUrl, currentUrl) {
  const source = platformIndex(sourceUrl);
  if (source !== -1) return source === platformIndex(currentUrl);
  try {
    return new URL(sourceUrl).origin === new URL(currentUrl).origin;
  } catch {
    return false;
  }
}

function timecode(seconds) {
  const ms = Math.max(0, Math.round(Number(seconds) * 1000) || 0);
  const minutes = String(Math.floor(ms / 60000)).padStart(2, "0");
  const second = String(Math.floor(ms / 1000) % 60).padStart(2, "0");
  return `${minutes}:${second}.${String(ms % 1000).padStart(3, "0")}`;
}

function editText(comment) {
  return (comment || "").trim()
    .replace(/^(?:\[FrameAnno integration test\]|【FrameAnno 联调测试】)\s*/i, "");
}

function describeAnnotation(annotation) {
  const start = timecode(annotation.timestamp_sec);
  const changes = [annotation.comment, ...(annotation.entities || []).map((entity) => entity.comment)]
    .map(editText)
    .filter(Boolean);
  if (!changes.length) return "";
  const time = annotation.end_sec > annotation.timestamp_sec ? `${start}–${timecode(annotation.end_sec)}` : start;
  return `${time}  ${[...new Set(changes)].join("\n")}`;
}

export function createHandoff(session, sourceUrl, mode, nextAction = "") {
  const platform = platformIndex(sourceUrl);
  if (mode === "markdown") {
    return { label: "完整批注", prompt: session.markdown?.trim() || "", hint: "可复制完整说明，也可填入已选中的输入框。" };
  }
  if (mode === "extend") {
    const hints = [
      "在支持续拍的可灵模型里选择原片，再填写后续动作。",
      "在即梦选择视频延长，以原片为输入并填写后续动作。",
      "在 Runway 选择 Seedance 的 Extend 模式，加入原片并选择向后续拍。",
    ];
    return {
      label: platform === 2 ? "Runway · Extend" : platforms[platform]?.name || "从结尾续拍",
      prompt: nextAction.trim() ? `从原片结尾接着拍。${nextAction.trim()}` : "",
      hint: hints[platform] || "使用原片作为续拍输入，再描述接下来发生的动作。",
    };
  }

  const edits = (session.annotations || []).map(describeAnnotation).filter(Boolean);
  if (!session.annotations && session.prompt_text?.trim()) edits.push(session.prompt_text.trim());
  const preserve = /\p{Script=Han}/u.test(edits.join(" "))
    ? "保留原片其他内容。"
    : "Keep the rest of the original video unchanged.";
  const hints = [
    "把原片加入「全能参考」作为待编辑视频。已有目标参考图时，可另外添加。",
    "在视频编辑中选择原片，并用以下时间段对齐批注。",
    "在 Edit Studio 选择原片。可用批注截图时间定位关键帧，再加入已编辑好的目标帧。",
  ];
  return {
    label: platforms[platform]?.name || "修改现有视频",
    prompt: edits.length ? [...edits, preserve].join("\n\n") : "",
    hint: hints[platform] || "在平台编辑器选择原片，再使用修改说明。",
  };
}

export function referenceFrames(annotations = []) {
  return annotations.flatMap((annotation) => {
    const frame = timecode(annotation.frame_sec ?? annotation.timestamp_sec);
    return [
      { url: annotation.original_image_url, label: `${frame} 原帧`, kind: "original" },
      { url: annotation.annotated_image_url, label: `${frame} 标注图`, kind: "annotated" },
      { url: annotation.mask_image_url, label: `${frame} 黑白 Mask`, kind: "mask" },
    ].filter((asset) => asset.url);
  });
}

export function materialSlots(url) {
  return [
    { video: "待编辑视频", image: "全能参考图片" },
    { video: "待编辑视频", image: "参考内容", imageType: "image/jpeg" },
    { video: "Edit Studio 原片", image: "" },
  ][platformIndex(url)];
}
