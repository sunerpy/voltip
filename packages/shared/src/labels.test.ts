import {
  compactCount,
  notRefinedText,
  serviceReasonText,
  llmWork,
  refineModelText,
  activationChip,
  activationDescription,
  activationHint,
  activationLabel,
  activationShortcut,
  connectionLabel,
  dictationFailureText,
  dictationPhaseLabel,
  failureLabel,
  formatCode,
  formatCount,
  durationParts,
  formatDate,
  formatDuration,
  formatElapsed,
  formatTakeLength,
  formatMs,
  formatRemaining,
  formatSeconds,
  coreMessageText,
  errorEventText,
  hostOf,
  hotkeyMethodText,
  joinLiveText,
  liveCaptionParts,
  livePreviewTag,
  recognitionName,
  livePreviewText,
  previewSourceName,
  liveTextGap,
  modelDescription,
  modelDictionaryKey,
  takeFailureText,
  takePhaseLabel,
  modelDisplayName,
  modelFamilyName,
  modelTierLabel,
  outcomeDetailText,
  outcomeLabel,
  outputModeDescription,
  outputModeLabel,
  pairingStateLabel,
  platformLabel,
  processingStageLabel,
  recordingSourceLabel,
  relativeTime,
  relayLabel,
  relayTooOld,
  secretStateLabel,
  segmentsDoneLabel,
  systemAudioNote,
  shortFingerprint,
  shortKey,
  themeName,
  themeSubtitle,
  viaLabel,
  HOME_CARD_NAMES,
  homeAnswerCard,
  homeAnswerLine,
  homeAnswerSpeech,
  homeAnswerTargets,
  homeReasonText,
} from "./labels";
import type { DictationFailureCode, DictationPhase, HomeAnswer } from "./schema";
import { MESSAGES, translate } from "./i18n";
import { type MessageTree, leafPaths, lookup } from "./i18n/runtime";

/** Every text of a dictionary (plural forms both). */
function leafTexts(tree: MessageTree): string[] {
  return leafPaths(tree).flatMap((path) => {
    const leaf = lookup(tree, path);
    if (leaf === undefined) return [];
    return typeof leaf === "string" ? [leaf] : [leaf.one, leaf.other];
  });
}

describe("compactCount", () => {
  it("writes a count in full below ten thousand and in the language's short form from there on", () => {
    expect([0, 1384, 9999].map((n) => compactCount(n))).toEqual(["0", "1,384", "9,999"]);
    expect(compactCount(10_000)).toBe("1万");
    expect(compactCount(462_300)).toBe("46.2万");
    expect(compactCount(462_300, "zh-TW")).toBe("46.2萬");
    expect(compactCount(462_300, "en")).toBe("462.3K");
  });
});

describe("coreMessageText", () => {
  it("regression: dictionary storage and stale editor notices respect the interface language", () => {
    // An unreadable library is kept in place. The notice must not show a file name or code.
    expect(errorEventText({ message: "profile_read" }, "en")).toMatch(/original file/i);
    expect(errorEventText({ message: "profile_stale" }, "zh-CN")).toContain("词典已变化");
    expect(errorEventText({ message: "vocabulary: profile_write" }, "zh-TW")).toMatch(/檔案權限/);
  });
  it("regression: a core refusal shows without its machine prefix (docs/frontend.md §8)", () => {
    expect(coreMessageText("scenes: 已有名为「聊天」的场景")).toBe("已有名为「聊天」的场景");
    expect(coreMessageText("phone text: 没有要发送的文字")).toBe("没有要发送的文字");
    expect(coreMessageText("history.keep: 500–20000")).toBe("500–20000");
    expect(coreMessageText("openai.asr_url: 地址无效")).toBe("地址无效");
    // A message without one, and text that only looks like it, stay as they are.
    expect(coreMessageText("Ctrl+Alt+Space 没能生效：纯 Wayland")).toBe(
      "Ctrl+Alt+Space 没能生效：纯 Wayland",
    );
    expect(coreMessageText("relay refused the ticket")).toBe("relay refused the ticket");
    expect(coreMessageText("Error: boom")).toBe("Error: boom");
  });
});

describe("serviceReasonText", () => {
  // Regression (2026-10-25): a refusal showed the clients' own English words in a Chinese line
  // (「识别服务出错：ASR rejected the credentials: …」), an internal term the interface never uses.
  // The strings are the `Display` of crates/voltip-asr and crates/voltip-refine `src/error.rs`.
  it("regression: the clients' words are the interface's, the service's words stay as they are", () => {
    const cases: [string, string, string][] = [
      [
        "ASR rejected the credentials: Invalid API Key (invalid_api_key)",
        "密钥被拒绝：Invalid API Key (invalid_api_key)",
        "the key was refused: Invalid API Key (invalid_api_key)",
      ],
      ["ASR rejected the credentials", "密钥被拒绝", "the key was refused"],
      [
        "ASR rejected the credentials: ticket_required",
        "无法验证这台设备，请稍后重试或更新 Voltip",
        "this device could not be verified; try again later or update Voltip",
      ],
      [
        "refine service rejected the credentials: ticket_required",
        "无法验证这台设备，请稍后重试或更新 Voltip",
        "this device could not be verified; try again later or update Voltip",
      ],
      [
        "refine service rejected the credentials: bad key",
        "密钥被拒绝：bad key",
        "the key was refused: bad key",
      ],
      [
        "请求过于频繁：refine service rate limited (retry after 355000 ms)",
        "请求过于频繁（355 秒后可重试）",
        "too many requests (try again in 355 s)",
      ],
      [
        "ASR rate limited (retry after 1200 ms): Rate limit reached",
        "请求过于频繁（2 秒后可重试）：Rate limit reached",
        "too many requests (try again in 2 s): Rate limit reached",
      ],
      ["ASR rate limited", "请求过于频繁", "too many requests"],
      [
        "服务繁忙：refine service overloaded (HTTP 503): This model is currently experiencing high demand. (UNAVAILABLE)",
        "服务繁忙：This model is currently experiencing high demand. (UNAVAILABLE)",
        "the service is busy: This model is currently experiencing high demand. (UNAVAILABLE)",
      ],
      [
        "ASR server error 502: 502 Bad Gateway",
        "服务出错（HTTP 502）：502 Bad Gateway",
        "server error (HTTP 502): 502 Bad Gateway",
      ],
      ["refine server error 500", "服务出错（HTTP 500）", "server error (HTTP 500)"],
      [
        "refine: refine network error: error sending request",
        "网络错误：error sending request",
        "network error: error sending request",
      ],
      ["ASR request timed out", "请求超时", "the request timed out"],
      ["refine request timed out", "请求超时", "the request timed out"],
      [
        "ASR returned an unexpected response: missing text",
        "无法读取服务的答复：missing text",
        "the service's answer could not be read: missing text",
      ],
      [
        "refine service returned an empty answer",
        "服务没有返回内容",
        "the service returned nothing",
      ],
      [
        "refine answer was cut off at the output limit",
        "结果超出输出长度上限",
        "the answer was longer than the output limit",
      ],
      [
        "额度已用完：refine quota used up (insufficient_quota): You exceeded your current quota",
        "额度已用完（insufficient_quota）：You exceeded your current quota",
        "the quota is used up (insufficient_quota): You exceeded your current quota",
      ],
      [
        "ASR service error InvalidParameter: the audio is too long",
        "服务返回错误 InvalidParameter：the audio is too long",
        "the service returned error InvalidParameter: the audio is too long",
      ],
      [
        "invalid ASR configuration: empty model",
        "设置无效：empty model",
        "invalid settings: empty model",
      ],
      [
        "ASR audio: not a 16-bit PCM WAV",
        "录音格式不受支持：not a 16-bit PCM WAV",
        "the recording's format is not supported: not a 16-bit PCM WAV",
      ],
    ];
    for (const [reason, zh, en] of cases) {
      expect(serviceReasonText(reason)).toBe(zh);
      expect(serviceReasonText(reason, "en")).toBe(en);
    }
  });

  it("shows any other reason as it came, without its machine prefix", () => {
    expect(serviceReasonText("refine: 润色服务配置无效：地址不是 http(s)")).toBe(
      "润色服务配置无效：地址不是 http(s)",
    );
    expect(serviceReasonText("请求过于频繁：mock: the clean-up was turned down")).toBe(
      "请求过于频繁：mock: the clean-up was turned down",
    );
    expect(serviceReasonText("429 rate limited", "en")).toBe("429 rate limited");
    expect(serviceReasonText("")).toBe("");
  });
});

describe("hotkeyMethodText", () => {
  it("regression: the shortcut method names the system and the Linux session, not the library or the system call", () => {
    // The shell's table (apps/desktop/src-tauri/src/hotkey.rs backend_name_for).
    expect(hotkeyMethodText("global-shortcut · Windows · RegisterHotKey")).toBe("Windows");
    expect(hotkeyMethodText("global-shortcut · macOS · Carbon")).toBe("macOS");
    expect(hotkeyMethodText("global-shortcut · Linux · X11")).toBe("Linux · X11");
    expect(hotkeyMethodText("global-shortcut · Linux · XWayland")).toBe("Linux · XWayland");
    expect(hotkeyMethodText("global-shortcut · Linux · Wayland")).toBe("Linux · Wayland");
    // Anything else is shown as it is.
    expect(hotkeyMethodText("mock · browser preview")).toBe("mock · browser preview");
    expect(hotkeyMethodText("global-shortcut")).toBe("global-shortcut");
  });
});

describe("labels", () => {
  it("labels platforms and connections", () => {
    expect(platformLabel("macos")).toBe("macOS");
    expect(connectionLabel({ state: "online" })).toEqual({ text: "在线", tone: "ok" });
    expect(connectionLabel({ state: "connecting" }).tone).toBe("accent");
    expect(connectionLabel({ state: "offline" }).text).toBe("离线");
    expect(connectionLabel({ state: "identity_changed", presented_fingerprint: "x" }).tone).toBe(
      "danger",
    );
  });

  it("labels relay states including reconnect attempts", () => {
    expect(relayLabel({ state: "connected", attempts: 0, source: "builtin" })).toEqual({
      text: "已连接",
      tone: "ok",
    });
    expect(relayLabel({ state: "connecting", attempts: 0, source: "builtin" }).tone).toBe("accent");
    expect(relayLabel({ state: "authenticating", attempts: 0, source: "builtin" }).text).toBe(
      "认证中",
    );
    expect(relayLabel({ state: "reconnecting", attempts: 3, source: "builtin" }).text).toBe(
      "重连中 · 第 3 次",
    );
    expect(relayLabel({ state: "reconnecting", attempts: 0, source: "builtin" }).text).toBe(
      "重连中",
    );
    expect(relayLabel({ state: "disconnected", attempts: 0, source: "none" }).text).toBe("未配置");
    expect(relayLabel({ state: "disconnected", attempts: 0, source: "builtin" }).text).toBe(
      "未连接",
    );
    expect(relayLabel({ state: "closed", attempts: 0, source: "builtin" }).tone).toBe("danger");
  });

  it("says an update is needed below the relay's minimum version (docs/pairing.md 「最低版本」)", () => {
    const tooOld = {
      state: "reconnecting" as const,
      attempts: 2,
      source: "builtin" as const,
      last_failure: { kind: "too_old" as const, min_version: "0.2.0", at: 1 },
    };
    expect(relayLabel(tooOld)).toEqual({ text: "需要更新", tone: "warn" });
    expect(relayLabel(tooOld, "en").text).toBe("Update needed");
    expect(relayTooOld(tooOld)).toEqual({ min_version: "0.2.0" });
    const { min_version: _unnamed, ...unnamed } = tooOld.last_failure;
    expect(relayTooOld({ ...tooOld, last_failure: unnamed })).toEqual({});
    // Connected again (the minimum was lowered): nothing left to update for.
    expect(relayTooOld({ ...tooOld, state: "connected" })).toBeUndefined();
    expect(relayTooOld({ ...tooOld, last_failure: { kind: "timeout", at: 1 } })).toBeUndefined();
  });

  it("labels pairing states and failure reasons", () => {
    expect(pairingStateLabel({ state: "idle" }).text).toBe("未开始");
    expect(pairingStateLabel({ state: "creating_session" }).text).toBe("正在准备配对");
    expect(pairingStateLabel({ state: "waiting_for_peer" }).text).toBe("等待对方设备");
    expect(pairingStateLabel({ state: "key_exchange" }).text).toBe("正在建立加密连接");
    expect(pairingStateLabel({ state: "awaiting_verification" }).text).toBe("请核对安全码");
    expect(pairingStateLabel({ state: "trusted" }).tone).toBe("ok");
    expect(pairingStateLabel({ state: "expired" }).text).toBe("已过期");
    expect(pairingStateLabel({ state: "rejected" }).text).toBe("已拒绝");
    expect(pairingStateLabel({ state: "failed", reason: { kind: "timeout" } }).text).toBe(
      "失败 · 超时",
    );
    expect(failureLabel({ kind: "relay", code: "invalid_code" })).toBe("验证码不正确");
    expect(failureLabel({ kind: "relay", code: "weird" })).toBe("中继拒绝连接 · weird");
    expect(failureLabel({ kind: "identity_changed" })).toBe("对方设备的身份已变化");
  });

  it("formats time, codes, fingerprints and counts", () => {
    expect(formatRemaining(107)).toBe("01:47");
    expect(formatRemaining(-5)).toBe("00:00");
    expect(formatCode("483921")).toBe("483 921");
    expect(formatCode("48")).toBe("48");
    expect(formatCode("4839219")).toBe("483 921");
    expect(shortFingerprint("A7:C4:19:8E · 3D:F2:61:09")).toBe("A7C4 … 6109");
    expect(shortFingerprint("AB")).toBe("AB");
    expect(shortKey("9f0c2b1e6a4d3c5f7e8a9b0c1d2e3f405162738495a6b7c8d9e0f1a2b3c4d5e6")).toBe(
      "9f0c…d5e6",
    );
    expect(shortKey("short")).toBe("short");
    expect(formatCount(1842)).toBe("1,842");
    expect(formatDate(1_757_635_200)).toBe("2025-09-12");
  });

  it("renders relative time in Chinese", () => {
    const now = 1_700_000_000;
    expect(relativeTime(undefined, now)).toBe("从未");
    expect(relativeTime(now - 10, now)).toBe("刚刚");
    expect(relativeTime(now - 180, now)).toBe("3 分钟前");
    expect(relativeTime(now - 7200, now)).toBe("2 小时前");
    expect(relativeTime(now - 86_400 * 2, now)).toBe("2 天前");
    expect(relativeTime(now - 86_400 * 40, now)).toBe(formatDate(now - 86_400 * 40));
  });

  it("regression: no string in either dictionary says a feature is not wired yet", () => {
    // Every feature the UI shows is real (2026-09-27); the not-wired wording is gone with them.
    const words = /尚未接入|not wired yet|第二阶段|示例数据/i;
    const offenders = Object.entries(MESSAGES).flatMap(([locale, tree]) =>
      leafTexts(tree)
        .filter((text) => words.test(text))
        .map((text) => `${locale}: ${text}`),
    );
    expect(offenders).toEqual([]);
  });

  it("labels dictation phases with elapsed time, what went in or was copied, and failure text", () => {
    const now = 1_000_000;
    expect(dictationPhaseLabel({ phase: "idle" }, now)).toEqual({ text: "就绪", tone: "idle" });
    expect(
      dictationPhaseLabel(
        { phase: "listening", started_at: now - 3200, ready: true, locked: false },
        now,
      ),
    ).toEqual({
      text: "正在录音… 00:03",
      tone: "accent",
    });
    expect(
      dictationPhaseLabel({ phase: "processing", stage: "transcribing", started_at: now }, now)
        .text,
    ).toBe("正在识别…");
    expect(
      dictationPhaseLabel({ phase: "processing", stage: "refining", started_at: now }, now).text,
    ).toBe("正在润色…");
    expect(
      dictationPhaseLabel({ phase: "processing", stage: "inserting", started_at: now }, now).text,
    ).toBe("正在写入…");
    expect(
      dictationPhaseLabel({ phase: "processing", stage: "finalizing", started_at: now }, now).text,
    ).toBe("补齐最后一句…");
    const done = {
      phase: "done" as const,
      text: "x".repeat(42),
      raw_text: "x",
      chars: 42,
      via: "paste" as const,
      refined: true,
      duration_ms: 6800,
      asr_ms: 400,
      refine_ms: 300,
      mode: "whole_take" as const,
    };
    expect(dictationPhaseLabel(done, now)).toEqual({
      text: "已写入 42 字 · 已润色",
      tone: "ok",
    });
    expect(dictationPhaseLabel({ ...done, via: "clipboard", refined: false }, now).text).toBe(
      "已复制 42 字",
    );
    // docs/dictation.md §3.6: a clean-up that was asked for and not used says so.
    expect(
      dictationPhaseLabel({ ...done, refined: false, refine_failure: "rate_limited" }, now).text,
    ).toBe("已写入 42 字 · 未润色");
    expect(
      dictationPhaseLabel({ ...done, refined: false, refine_failure: "quota" }, now, "en").text,
    ).toBe("Inserted 42 chars · not polished");
    expect(dictationPhaseLabel({ phase: "failed", message: "没有听到声音" }, now)).toEqual({
      text: "失败 · 没有听到声音",
      tone: "danger",
    });
    expect(
      dictationPhaseLabel({ phase: "failed", message: "粘贴超时", text: "abc" }, now).text,
    ).toBe("未写入 · 粘贴超时");
    expect(dictationPhaseLabel({ phase: "cancelled", injected_chars: 0 }, now)).toEqual({
      text: "已取消",
      tone: "idle",
    });
  });

  it("regression: a finished 边说边输入 take that copied only its rest counts the copied characters, as the pill does (docs/dictation.md §12, §14.3)", () => {
    // The review of 2026-11-24: after a window switch the pill said 「窗口已切换，余下 7 字已复制」
    // (`doneChars` counts `rest`), while the home card's line, from this label, said 「已复制 13
    // 字」: the whole take's `chars`, whose start was typed already.
    const whole = {
      phase: "done" as const,
      text: "你好，世界。今天天气很好。",
      raw_text: "你好，世界。今天天气很好。",
      chars: 13,
      via: "clipboard" as const,
      refined: false,
      duration_ms: 2400,
      asr_ms: 120,
      mode: "live_inject" as const,
      clipboard_code: "target_changed" as const,
    };
    const copied = { ...whole, rest: "今天天气很好。" };
    expect(takePhaseLabel({ phase: copied, kind: "dictation" }, 0)).toEqual({
      text: "已复制 7 字",
      tone: "ok",
    });
    expect(dictationPhaseLabel(copied, 0, "en").text).toBe("Copied 7 chars");
    // Without a rest the whole take counts, as before.
    expect(dictationPhaseLabel(whole, 0).text).toBe("已复制 13 字");
  });

  it("labels history outcomes, secrets, routes and formats durations", () => {
    expect(outcomeLabel({ kind: "inserted", via: "paste" })).toEqual({
      text: "已写入",
      tone: "ok",
    });
    // The reason is explained under the history entry, never in the label (docs/dictation.md §4.2).
    expect(outcomeLabel({ kind: "clipboard", reason: "目标窗口没有焦点" })).toEqual({
      text: "已复制到剪贴板",
      tone: "warn",
    });
    expect(
      outcomeLabel(
        { kind: "clipboard", reason: "enigo: no permission", code: "no_permission" },
        "en",
      ),
    ).toEqual({ text: "Copied to clipboard", tone: "warn" });
    expect(outcomeLabel({ kind: "failed", reason: "ASR 401" })).toEqual({
      text: "未写入 · ASR 401",
      tone: "danger",
    });
    // docs/dictation.md §28: a paste the field never received says so; one the check could not
    // confirm reads as inserted, and only the entry's detail says it was not confirmed.
    expect(outcomeLabel({ kind: "inserted", via: "paste", check: "not_written" })).toEqual({
      text: "未写入",
      tone: "warn",
    });
    expect(outcomeLabel({ kind: "inserted", via: "paste", check: "unconfirmed" })).toEqual({
      text: "已写入",
      tone: "ok",
    });
    expect(outcomeDetailText({ kind: "inserted", via: "paste", check: "unconfirmed" })).toBe(
      "已写入 · 粘贴 · 未确认是否写入",
    );
    expect(outcomeDetailText({ kind: "inserted", via: "paste", check: "written" }, "en")).toBe(
      "Inserted · Paste",
    );
    expect(outcomeDetailText({ kind: "inserted", via: "paste", check: "not_written" }, "en")).toBe(
      "Not inserted",
    );
    expect(secretStateLabel({ set: true, source: "builtin" })).toEqual({
      text: "已内置",
      tone: "ok",
    });
    expect(secretStateLabel({ set: true, source: "user" })).toEqual({ text: "已设置", tone: "ok" });
    expect(secretStateLabel({ set: false, source: "none" })).toEqual({
      text: "未设置",
      tone: "danger",
    });
    expect(viaLabel("paste")).toBe("粘贴");
    expect(viaLabel("clipboard")).toBe("剪贴板");
    expect(formatElapsed(65_400)).toBe("01:05");
    expect(formatElapsed(-5)).toBe("00:00");
    expect(formatMs(1384)).toBe("1,384 ms");
    expect(formatMs(undefined)).toBe("—");
    expect(formatSeconds(6800)).toBe("6.8 s");
    // The statistics' spans read in words at every size: a 20 000-entry history saves hours, which
    // `m:ss 分` wrote as 「3780:00 分」.
    expect(formatDuration(0)).toBe("0 秒");
    expect(formatDuration(-5)).toBe("0 秒");
    expect(formatDuration(21_400)).toBe("21 秒");
    expect(formatDuration(59_600)).toBe("1 分");
    expect(formatDuration(227_000)).toBe("3 分 47 秒");
    expect(formatDuration(3_600_000)).toBe("1 小时");
    expect(formatDuration(63 * 3_600_000 + 12 * 60_000 + 30_000)).toBe("63 小时 12 分");
    expect(formatDuration(1_234 * 3_600_000)).toBe("1,234 小时");
    expect(formatDuration(227_000, "en")).toBe("3 min 47 s");
    expect(formatDuration(63 * 3_600_000 + 12 * 60_000, "en")).toBe("63 h 12 min");
    // The home page draws each number with its unit smaller, like the character counts.
    expect(durationParts(227_000)).toEqual([
      { value: "3", unit: "分" },
      { value: "47", unit: "秒" },
    ]);
    expect(durationParts(3_600_000, "en")).toEqual([{ value: "1", unit: "h" }]);
    expect(hostOf("https://api.example.com/openai/v1")).toBe("api.example.com");
    expect(hostOf("voltip.example")).toBe("voltip.example");
    expect(hostOf("ftp://x.y/z")).toBe("x.y");
    expect(hostOf("")).toBe("");
  });
});

describe("labels in English", () => {
  const CJK = /[一-鿿]/;

  it("regression: every label helper renders English for the en locale", () => {
    const now = 1_700_000_000;
    const samples: string[] = [
      themeName("warm", "en"),
      themeSubtitle("graphite", "en"),
      platformLabel("other", "en"),
      platformLabel("macos", "en"),
      connectionLabel({ state: "online" }, "en").text,
      connectionLabel({ state: "connecting" }, "en").text,
      connectionLabel({ state: "offline" }, "en").text,
      connectionLabel({ state: "identity_changed", presented_fingerprint: "x" }, "en").text,
      relayLabel({ state: "reconnecting", attempts: 3, source: "builtin" }, "en").text,
      relayLabel({ state: "disconnected", attempts: 0, source: "none" }, "en").text,
      relayLabel({ state: "connected", attempts: 0, endpoint: "wss://r", source: "user" }, "en")
        .text,
      failureLabel({ kind: "relay", code: "session_full" }, "en"),
      failureLabel({ kind: "relay", code: "weird" }, "en"),
      failureLabel({ kind: "peer_left" }, "en"),
      pairingStateLabel({ state: "awaiting_verification" }, "en").text,
      pairingStateLabel({ state: "failed", reason: { kind: "timeout" } }, "en").text,
      relativeTime(undefined, now, "en"),
      relativeTime(now - 10, now, "en"),
      relativeTime(now - 60, now, "en"),
      relativeTime(now - 7200, now, "en"),
      relativeTime(now - 86_400 * 3, now, "en"),
      viaLabel("clipboard", "en"),
      formatDuration(21_000, "en"),
      formatDuration(227_000, "en"),
      formatDuration(3_600_000, "en"),
      formatDuration(3_720_000, "en"),
      formatDuration(120_000, "en"),
      modelDisplayName("qwen3-asr-0.6b", "均衡", "en"),
      modelDisplayName("paraformer-zh", "轻量 · 中文", "en"),
      modelDisplayName("zipformer-stream-zh-en", "实时预览", "en"),
      modelTierLabel("balanced", "en"),
      modelTierLabel("streaming", "en"),
      dictationPhaseLabel({ phase: "idle" }, now, "en").text,
      dictationPhaseLabel(
        { phase: "listening", started_at: 0, ready: true, locked: false },
        3000,
        "en",
      ).text,
      dictationPhaseLabel({ phase: "processing", stage: "refining", started_at: 0 }, 0, "en").text,
      dictationPhaseLabel(
        {
          phase: "done",
          text: "x",
          raw_text: "x",
          chars: 1,
          via: "clipboard",
          refined: true,
          duration_ms: 1,
          asr_ms: 1,
          mode: "whole_take",
        },
        0,
        "en",
      ).text,
      dictationPhaseLabel({ phase: "cancelled", injected_chars: 0 }, 0, "en").text,
      outcomeLabel({ kind: "inserted", via: "paste" }, "en").text,
      outcomeLabel({ kind: "clipboard", reason: "lost focus" }, "en").text,
      outcomeLabel({ kind: "failed", reason: "uipi" }, "en").text,
      secretStateLabel({ set: true, source: "builtin" }, "en").text,
      secretStateLabel({ set: true, source: "user" }, "en").text,
      secretStateLabel({ set: false, source: "none" }, "en").text,
    ];
    expect(samples.filter((s) => CJK.test(s))).toEqual([]);
    expect(relativeTime(now - 60, now, "en")).toBe("1 minute ago");
    expect(relativeTime(now - 7200, now, "en")).toBe("2 hours ago");
    expect(relayLabel({ state: "reconnecting", attempts: 3, source: "builtin" }, "en").text).toBe(
      "Reconnecting · attempt 3",
    );
    expect(themeName("light")).toBe("明亮");
    expect(themeSubtitle("light")).toBe("浅色 · 不透明");
    expect(themeSubtitle("dusk")).toBe("深色 · 玻璃");
    expect(processingStageLabel("inserting", "en")).toBe("Inserting…");
  });
});

describe("live preview text (docs/dictation.md §11)", () => {
  it("regression: a closing quote, an ellipsis or a dash takes the script of the character in front of it, as the core's join rule (docs/dictation.md §12)", () => {
    // The review of 边说边输入, 2026-11-23: a Chinese sentence closing on ” or …… got a space after
    // it in front of Latin text, and 边说边输入 typed one after it in front of Chinese too (they are
    // not CJK code points; 」 is, and never got one). The core joins and types with one rule now
    // (`needs_space`, mod.rs `inject_prefix_follows_the_join_rule`); the pill, the preview and the
    // mock's counts join the same way.
    expect(liveTextGap("他说“你好”", "Hello")).toBe("");
    expect(liveTextGap("等一下……", "OK")).toBe("");
    expect(liveTextGap("就这样——", "Go")).toBe("");
    expect(liveTextGap("He said “hi”", "Then")).toBe(" ");
    expect(liveTextGap("wait…", "then")).toBe(" ");
    // Nothing but such marks: the mark itself decides.
    expect(liveTextGap("“", "a")).toBe(" ");
    expect(joinLiveText(["他说“你好”", "Hello", "world."])).toBe("他说“你好”Hello world.");
    // As `inject_prefix`: nothing in front of the first sentence or next to CJK, one space
    // between Latin sentences.
    expect(liveTextGap("你好 Rust", "很好")).toBe("");
    expect(liveTextGap("你好 Rust", "and Go")).toBe(" ");
    expect(liveTextGap("Rust 很好", "Next")).toBe("");
    expect(liveTextGap("123", "456")).toBe(" ");
  });

  it("regression: joinLiveText mirrors LiveText::preview — no space at CJK boundaries, one space between Latin words", () => {
    expect(joinLiveText(["你好。", "hello world.", "今天"])).toBe("你好。hello world.今天");
    expect(joinLiveText(["Hello.", "How are"])).toBe("Hello. How are");
    expect(joinLiveText(["你好，", "Rust 很好"])).toBe("你好，Rust 很好");
    expect(joinLiveText(["  a ", "", "   "])).toBe("a");
    expect(joinLiveText([])).toBe("");
    // A trailing space on the left already separates: no double space.
    expect(joinLiveText(["Hello ", "world"])).toBe("Hello world");
    expect(liveTextGap("helper", "然后")).toBe("");
    expect(liveTextGap("helper", "then")).toBe(" ");
    expect(liveTextGap("", "then")).toBe("");
    expect(liveTextGap("a ", "b")).toBe("");
    const live = {
      committed: [
        { text: "把 fetchUser 改成 async，", start_ms: 0, end_ms: 1480 },
        { text: "然后加上错误处理。", start_ms: 1480, end_ms: 2900 },
      ],
      current: "再加一次 retry",
    };
    expect(livePreviewText(live)).toBe("把 fetchUser 改成 async，然后加上错误处理。再加一次 retry");
    expect(liveCaptionParts(live)).toEqual({
      committed: "把 fetchUser 改成 async，然后加上错误处理。",
      current: "再加一次 retry",
    });
    expect(liveCaptionParts({ committed: [], current: " 把这段 " })).toEqual({
      committed: "",
      current: "把这段",
    });
  });
});

describe("whose words the live preview shows (docs/dictation.md §11.10)", () => {
  it("the pill names the service that recognises by its short name, or this computer", () => {
    expect(recognitionName("builtin")).toBe("内置服务");
    expect(recognitionName("volcengine_speech")).toBe("豆包语音");
    expect(recognitionName("local")).toBe("本机");
    expect(recognitionName("local", "en")).toBe("This computer");
  });

  it("the preview's service is named beside it only where it is another one", () => {
    expect(
      livePreviewTag({ source: "stream", provider: "volcengine_speech" }, { recognition: "groq" }),
    ).toBe("预览 豆包语音");
    expect(livePreviewTag({ source: "local" }, { recognition: "builtin" })).toBe("预览 本机");
    // A model of this device standing in for the built-in service.
    expect(livePreviewTag({ source: "cloud", provider: "local" }, { recognition: "builtin" })).toBe(
      "预览 本机",
    );
    // The same service writes both: it is named once, and the words are still a preview.
    expect(
      livePreviewTag({ source: "cloud", provider: "builtin" }, { recognition: "builtin" }),
    ).toBe("预览");
    expect(livePreviewTag({ source: "local" }, { recognition: "local" })).toBe("预览");
    // The selected service's words are none where they are the take's text; another one is named.
    expect(
      livePreviewTag(
        { source: "stream", provider: "aliyun", streaming: true },
        { recognition: "aliyun" },
      ),
    ).toBe("");
    expect(livePreviewTag({ source: "local", streaming: true }, { recognition: "builtin" })).toBe(
      "预览 本机",
    );
    // Whose text it is, by itself, and a core that does not say it.
    expect(livePreviewTag({ source: "cloud", provider: "builtin" })).toBe("预览 内置服务");
    expect(livePreviewTag({}, { recognition: "builtin" })).toBe("预览");
    expect(livePreviewTag({ source: "stream", provider: "tencent" }, { locale: "en" })).toBe(
      "Preview: Tencent Cloud",
    );
    expect(livePreviewTag({ source: "local" }, { recognition: "groq", locale: "en" })).toBe(
      "Preview: This computer",
    );
  });

  it("the 实时预览 status names the service in full, or the local model", () => {
    expect(previewSourceName("stream", "volcengine_speech")).toBe("火山引擎豆包语音");
    expect(previewSourceName("cloud", "builtin")).toBe("内置服务");
    expect(previewSourceName("local", undefined)).toBe("本地模型");
    expect(previewSourceName("cloud", "local")).toBe("本地模型");
    expect(previewSourceName("stream", "stepfun", "en")).toBe("StepFun");
    // A core that names no provider gets the source's own name.
    expect(previewSourceName("cloud", undefined)).toBe("内置服务");
    expect(previewSourceName("stream", undefined)).toBe("边说边识别");
  });
});

describe("local model names (docs/dictation.md §10)", () => {
  it("regression: the core's Chinese tier names stay under zh-CN, the dictionary names them by id under en, unknown ids keep the core's name", () => {
    expect(modelDisplayName("qwen3-asr-0.6b", "均衡")).toBe("均衡");
    expect(modelDisplayName("qwen3-asr-0.6b", "均衡", "zh-CN")).toBe("均衡");
    expect(modelDisplayName("qwen3-asr-0.6b", "均衡", "en")).toBe("Balanced");
    expect(modelDisplayName("qwen3-asr-1.7b", "高精度", "en")).toBe("Accurate");
    expect(modelDisplayName("sense-voice-small", "轻量", "en")).toBe("Light");
    expect(modelDisplayName("paraformer-zh", "轻量 · 中文", "en")).toBe("Light · Chinese");
    expect(modelDisplayName("zipformer-stream-zh-en", "实时预览", "en")).toBe("Live preview");
    expect(modelDisplayName("future-model", "未来", "en")).toBe("未来");
    expect(modelDictionaryKey("qwen3-asr-0.6b")).toBe("qwen3-asr-0_6b");
    expect(modelDictionaryKey("qwen3-asr-1.7b")).toBe("qwen3-asr-1_7b");
    expect(modelDictionaryKey("sense-voice-small")).toBe("sense-voice-small");
    expect(modelDictionaryKey("whisper")).toBeUndefined();
    expect(modelDictionaryKey("toString")).toBeUndefined();
    expect(modelDescription("qwen3-asr-0.6b", "core text")).toBe(
      "推荐；Qwen3-ASR 0.6B，30 语种自动识别，自带标点；690 MB",
    );
    expect(modelDescription("qwen3-asr-1.7b", "core text", "en")).toMatch(/^Qwen3-ASR 1\.7B/);
    // The words changed on purpose on 2026-11-23 (in 边说边识别 / 边说边输入 with another provider
    // the model's sentences are the text); the English is still looked up by id.
    expect(modelDescription("zipformer-stream-zh-en", "core text", "en")).toMatch(
      /only shows the words/,
    );
    expect(modelDescription("future-model", "core text", "en")).toBe("core text");
    expect(modelTierLabel("balanced")).toBe("均衡");
    expect(modelTierLabel("accurate")).toBe("高精度");
    expect(modelTierLabel("light", "en")).toBe("Light");
    expect(modelTierLabel("streaming", "zh-CN")).toBe("实时预览");
  });

  it("names the product behind a tier in both languages, and keeps the core's name for an unknown id", () => {
    expect(modelFamilyName("qwen3-asr-0.6b", "均衡")).toBe("Qwen3-ASR 0.6B");
    expect(modelFamilyName("qwen3-asr-1.7b", "高精度", "en")).toBe("Qwen3-ASR 1.7B");
    expect(modelFamilyName("sense-voice-small", "轻量", "zh-CN")).toBe("SenseVoice Small");
    expect(modelFamilyName("paraformer-zh", "轻量 · 中文", "en")).toBe("Paraformer");
    expect(modelFamilyName("future-model", "未来", "en")).toBe("未来");
  });
});

describe("output modes and activation labels (docs/dictation.md §12–§13)", () => {
  it("regression: the three output modes and three activation modes have Chinese names, one-line descriptions, a chip, a footer caption and a hotkey hint; English under en; nothing ASCII-shouty under zh-CN", () => {
    expect(outputModeLabel("whole_take")).toBe("整段输出");
    expect(outputModeLabel("streaming_final")).toBe("边说边识别");
    expect(outputModeLabel("live_inject")).toBe("边说边输入");
    expect(outputModeDescription("whole_take")).toBe("录音结束后一次性完成识别、润色和写入。");
    expect(outputModeDescription("live_inject")).toMatch(/不进行润色/);
    expect(outputModeDescription("streaming_final")).toMatch(/只补最后一句/);
    expect(outputModeLabel("live_inject", "en")).toBe("Type as you speak");
    expect(outputModeDescription("streaming_final", "en")).toMatch(/^Sentences settle/);
    expect(activationLabel("hold")).toBe("按住说话");
    expect(activationLabel("toggle")).toBe("按一下开始，再按一下结束");
    expect(activationLabel("hold_or_toggle")).toBe("按住或按一下");
    expect(activationDescription("hold_or_toggle")).toMatch(/短按则锁定/);
    expect(activationChip("hold")).toBe("按住说话");
    expect(activationChip("toggle")).toBe("按一下开始 · 再按结束");
    expect(activationChip("hold_or_toggle")).toBe("按住说话 · 短按锁定");
    expect(activationShortcut("hold")).toBe("按住听写");
    expect(activationShortcut("toggle")).toBe("按一下听写");
    expect(activationShortcut("hold_or_toggle")).toBe("按住或按一下听写");
    // The hint spells the chord with spaces, whatever the mode.
    expect(activationHint("hold", "Ctrl+Alt+Space")).toBe("按住 Ctrl Alt Space 说一句，松开即写入");
    expect(activationHint("toggle", "Ctrl+Alt+Space")).toBe(
      "按一下 Ctrl Alt Space 开始，再按一下结束",
    );
    expect(activationHint("hold_or_toggle", "Ctrl+Shift+D")).toBe(
      "按住 Ctrl Shift D 说话，短按锁定",
    );
    expect(activationHint("hold", "Ctrl+Alt+Space", "en")).toBe(
      "Hold Ctrl Alt Space, say a sentence, release to insert",
    );
    expect(activationLabel("toggle", "en")).toBe("Press to start, again to stop");
    expect(activationShortcut("hold_or_toggle", "en")).toBe("Hold or press to dictate");
    expect(processingStageLabel("finalizing")).toBe("补齐最后一句…");
    expect(processingStageLabel("finalizing", "en")).toBe("Finishing the last sentence…");
    expect(modelTierLabel("auxiliary")).toBe("辅助");
    expect(modelTierLabel("auxiliary", "en")).toBe("Auxiliary");
    // Single-language UI (user 2026-09-25): no Latin words in the Chinese wording.
    const zh = [
      ...(["whole_take", "streaming_final", "live_inject"] as const).flatMap((m) => [
        outputModeLabel(m),
        outputModeDescription(m),
      ]),
      ...(["hold", "toggle", "hold_or_toggle"] as const).flatMap((a) => [
        activationLabel(a),
        activationDescription(a),
        activationChip(a),
        activationShortcut(a),
      ]),
    ];
    for (const text of zh) expect(text).not.toMatch(/[A-Za-z]/);
  });
});

describe("long take labels (section 22)", () => {
  it("the timer shows hours past an hour, the phase line counts the segments and the source has a name", () => {
    expect(formatTakeLength(6_800)).toBe("6.8 s");
    expect(formatTakeLength(660_000)).toBe("11 分");
    expect(formatTakeLength(3_723_000, "en")).toBe("1 h 2 min");
    expect(formatElapsed(3_599_999)).toBe("59:59");
    expect(formatElapsed(3_600_000)).toBe("1:00:00");
    expect(formatElapsed(7_323_000)).toBe("2:02:03");
    const now = 10_000_000;
    const listening = {
      phase: "listening",
      started_at: now - 3_723_000,
      ready: true,
      locked: false,
    } as const;
    const take = (phase: DictationPhase, done?: number, total?: number) => ({
      phase,
      kind: "dictation" as const,
      segments: done === undefined ? undefined : { done, total: total ?? done },
    });
    expect(takePhaseLabel(take(listening, 12, 13), now).text).toBe(
      "正在录音… 1:02:03 · 已识别 12 段",
    );
    expect(takePhaseLabel(take(listening, 1), now, "en").text).toBe(
      "Recording… 1:02:03 · 1 segment recognised",
    );
    expect(segmentsDoneLabel({ done: 2, total: 3 }, "en")).toBe("2 segments recognised");
    const transcribing = { phase: "processing", stage: "transcribing", started_at: now } as const;
    expect(takePhaseLabel(take(transcribing, 12, 20), now).text).toBe("已识别 12/20 段");
    expect(takePhaseLabel(take(transcribing, 12, 20), now, "en").text).toBe(
      "12 of 20 segments recognised",
    );
    // A short take has no count; after the recognition the stage reads as before.
    expect(takePhaseLabel(take(transcribing), now).text).toBe("正在识别…");
    expect(takePhaseLabel(take({ ...transcribing, stage: "refining" }, 20), now).text).toBe(
      "正在润色…",
    );
    expect(recordingSourceLabel("microphone")).toBe("麦克风");
    expect(recordingSourceLabel("mixed")).toBe("麦克风 + 系统音频");
    expect(recordingSourceLabel("system", "en")).toBe("System audio");
  });

  it("says why the computer's sound cannot be recorded, and an audio failure names what failed to record", () => {
    expect(systemAudioNote({ state: "available" })).toBeUndefined();
    expect(systemAudioNote({ state: "macos_too_old", version: "14.5" })).toBe(
      "录制系统音频需要 macOS 14.6 或更高版本，当前为 14.5。",
    );
    expect(systemAudioNote({ state: "no_sound_server" }, "en")).toBe(
      "Recording system audio needs a PulseAudio or PipeWire sound server, and none was found.",
    );
    expect(systemAudioNote({ state: "unsupported" })).toBe("此设备不支持录制系统音频。");
    const failed = {
      phase: "failed",
      code: "audio",
      message: "audio: system audio capture unavailable: macOS 14.5",
    } as const;
    expect(takeFailureText({ phase: failed, kind: "dictation" })).toBe("麦克风采集失败");
    expect(takeFailureText({ phase: failed, kind: "dictation", source: "microphone" })).toBe(
      "麦克风采集失败",
    );
    expect(takeFailureText({ phase: failed, kind: "dictation", source: "system" })).toBe(
      "系统音频录制失败",
    );
    expect(takeFailureText({ phase: failed, kind: "dictation", source: "mixed" }, "en")).toBe(
      "Recording failed",
    );
    expect(takePhaseLabel({ phase: failed, kind: "dictation", source: "system" }, 0).text).toBe(
      "失败 · 系统音频录制失败",
    );
  });
});

describe("voice edit labels (section 19)", () => {
  it("regression: an edit take listens for the instruction and rewrites instead of polishing and reports the replaced text and localises the four refusals; a dictation reads as before", () => {
    const now = 10_000;
    const edit = <P extends DictationPhase>(phase: P) => ({ phase, kind: "edit" as const });
    expect(
      takePhaseLabel(
        edit({ phase: "listening", started_at: now - 3000, ready: true, locked: false }),
        now,
      ).text,
    ).toBe("正在听编辑指令… 00:03");
    expect(
      takePhaseLabel(edit({ phase: "processing", stage: "refining", started_at: now }), now).text,
    ).toBe("正在改写…");
    expect(
      takePhaseLabel(edit({ phase: "processing", stage: "transcribing", started_at: now }), now)
        .text,
    ).toBe("正在识别…");
    const done: DictationPhase = {
      phase: "done",
      text: "各位同事：会议改至周四上午十点。",
      raw_text: "改得更正式",
      chars: 16,
      via: "paste",
      refined: true,
      duration_ms: 1400,
      asr_ms: 380,
      refine_ms: 900,
      mode: "whole_take",
    };
    expect(takePhaseLabel(edit(done), now)).toEqual({ text: "已替换 16 字", tone: "ok" });
    expect(takePhaseLabel(edit({ ...done, via: "clipboard" }), now).text).toBe(
      "改写结果已复制 16 字",
    );
    expect(takePhaseLabel(edit(done), now, "en").text).toBe("Replaced with 16 chars");
    // The same phases under `dictation` keep their wording (no rewrite, polished suffix).
    expect(takePhaseLabel({ phase: done, kind: "dictation" }, now)).toEqual(
      dictationPhaseLabel(done, now),
    );
    // Failures: the four refusals, a rewrite that failed, and the selection reason without the
    // `selection: ` prefix of the core's error text.
    const failed = (code: DictationFailureCode, message = "x") =>
      ({ phase: "failed", code, message }) as const;
    expect(takeFailureText(edit(failed("no_selection")))).toBe("没有选中文本");
    // #311: failed edits have no history entry. Explain how to retry in the error itself.
    expect(
      takeFailureText(
        edit(failed("refine", "refine: refine answer was cut off at the output limit")),
      ),
    ).toContain("调高最大输出");
    expect(takeFailureText(edit(failed("selection_too_long")))).toBe(
      "内置服务最多改写 2000 字，可切换到自己的 AI 服务",
    );
    expect(takeFailureText(edit(failed("edit_unavailable")))).toBe(
      "编辑需要 AI 服务，请在「AI 与模型」的「润色与问答模型」页配置",
    );
    expect(
      takeFailureText(edit(failed("selection", "selection: keystroke: no copy tool on Wayland"))),
    ).toBe("读取选中文本失败：keystroke: no copy tool on Wayland");
    // Section 3.12: a rewrite or a recognition the service refused says what the service said.
    expect(takeFailureText(edit(failed("refine", "refine: 429")))).toBe(
      "改写失败，选中文本未改动：429",
    );
    expect(dictationFailureText(failed("refine", "refine: 429"))).toBe("润色失败：429");
    expect(
      dictationFailureText(
        failed(
          "asr",
          "asr: ASR rejected the credentials: Incorrect API key provided (invalid_api_key)",
        ),
      ),
    ).toBe("识别服务出错：密钥被拒绝：Incorrect API key provided (invalid_api_key)");
    expect(takePhaseLabel(edit(failed("no_selection")), now)).toEqual({
      text: "失败 · 没有选中文本",
      tone: "danger",
    });
    expect(takeFailureText(edit(failed("no_selection")), "en")).toBe("Nothing is selected");
    // Section 19.2: a terminal in front refuses the edit before the copy chord.
    expect(takeFailureText(edit(failed("edit_in_terminal")))).toBe(
      "终端里不支持语音编辑：终端里的选区不能被替换",
    );
    expect(takeFailureText(edit(failed("edit_in_terminal")), "en")).toBe(
      "Voice edit is off in terminals: a terminal's selection cannot be replaced",
    );
    expect(takeFailureText(edit(failed("refine")), "en")).toBe(
      "Rewrite failed; the selection is unchanged: x",
    );
    expect(takeFailureText(edit(failed("selection", "selection: clipboard: busy")), "en")).toBe(
      "Could not read the selection: clipboard: busy",
    );
  });
});

describe("home take labels (section 36)", () => {
  const now = 10_000;
  const home = <P extends DictationPhase>(phase: P) => ({ phase, kind: "home" as const });
  const target = (name: string) => ({ name, kind: "entity" });
  const answered = (
    answer: Partial<HomeAnswer>,
    text = "打开客厅灯",
    raw = text,
  ): Extract<DictationPhase, { phase: "answered" }> => ({
    phase: "answered",
    text,
    raw_text: raw,
    duration_ms: 1400,
    asr_ms: 300,
    answer: {
      kind: { type: "action_done" },
      success: [],
      failed: [],
      continue_conversation: false,
      ...answer,
    },
  });

  it("a home take listens for a command, hands it to Home Assistant and its phase line is the answer card's second row", () => {
    expect(
      takePhaseLabel(
        home({ phase: "listening", started_at: now - 3000, ready: true, locked: false }),
        now,
      ).text,
    ).toBe("正在听家居指令… 00:03");
    expect(
      takePhaseLabel(home({ phase: "processing", stage: "commanding", started_at: now }), now).text,
    ).toBe("正在交给 Home Assistant…");
    expect(processingStageLabel("commanding", "en")).toBe("Sending to Home Assistant…");
    expect(
      takePhaseLabel(
        home(answered({ speech: "已打开客厅的灯", success: [target("客厅"), target("灯带")] })),
        now,
      ),
    ).toEqual({ text: "已打开客厅的灯 · 成功：客厅、灯带", tone: "ok" });
    // An answer Home Assistant did not carry out, or whose targets all failed, reads as an error.
    expect(
      takePhaseLabel(home(answered({ kind: { type: "error", code: "no_valid_targets" } })), now),
    ).toEqual({ text: "Home Assistant 没有处理这句话（no_valid_targets）", tone: "danger" });
    expect(takePhaseLabel(home(answered({ failed: [target("卧室灯")] })), now)).toEqual({
      text: "已完成 · 未成功：卧室灯",
      tone: "danger",
    });
    expect(homeAnswerLine(answered({ speech: "Done" }).answer, "en")).toBe("Done");
  });

  it("regression: the answer card per plan item 10a — every target summary, the fallback sentences, the first three names and the full tooltip", () => {
    // All succeeded, three names: no count.
    const all = homeAnswerCard(
      answered({ speech: "已打开", success: [target("客厅"), target("吸顶灯"), target("灯带")] }),
    );
    expect(all).toEqual({
      command: "打开客厅灯",
      speech: "已打开",
      targets: "成功：客厅、吸顶灯、灯带",
      title: "打开客厅灯\n已打开\n成功：客厅、吸顶灯、灯带",
      outcome: "done",
    });
    // All failed: the error style, the not-done names.
    const none = homeAnswerCard(answered({ speech: "没有打开", failed: [target("卧室灯")] }));
    expect([none.targets, none.failedTargets, none.outcome]).toEqual([
      undefined,
      "未成功：卧室灯",
      "failed",
    ]);
    // Some failed: both parts, what failed in a row of its own.
    const some = homeAnswerCard(
      answered({ speech: "已打开部分灯", success: [target("客厅灯")], failed: [target("书房")] }),
    );
    expect([some.targets, some.failedTargets, some.outcome]).toEqual([
      "成功：客厅灯",
      "未成功：书房",
      "partial",
    ]);
    // No targets: no summary at all.
    expect(homeAnswerCard(answered({ speech: "好的" })).targets).toBeUndefined();
    // No sentence: the card's own words, the summary still after them.
    expect(homeAnswerCard(answered({ success: [target("灯")] }))).toMatchObject({
      speech: "已完成",
      targets: "成功：灯",
    });
    expect(homeAnswerCard(answered({ kind: { type: "query_answer" }, speech: " " })).speech).toBe(
      "Home Assistant 没有给出回答",
    );
    expect(homeAnswerCard(answered({ kind: { type: "unknown" } })).speech).toBe(
      "Home Assistant 没有给出回答",
    );
    expect(homeAnswerCard(answered({ kind: { type: "error", code: "" } })).speech).toBe(
      "Home Assistant 没有处理这句话",
    );
    expect(
      homeAnswerSpeech(answered({ kind: { type: "error", code: "no_intent_match" } }).answer, "en"),
    ).toBe("Home Assistant did not handle this (no_intent_match)");
    // More than three: the first three and how many; the tooltip lists every one.
    const many = homeAnswerCard(
      answered({
        speech: "已关闭全部灯",
        success: ["A", "B", "C", "D", "E"].map(target),
        failed: ["X", "Y", "Z", "W"].map(target),
      }),
    );
    expect([many.targets, many.failedTargets]).toEqual([
      "成功：A、B、C 等 5 个",
      "未成功：X、Y、Z 等 4 个",
    ]);
    expect(many.title).toBe("打开客厅灯\n已关闭全部灯\n成功：A、B、C、D、E\n未成功：X、Y、Z、W");
    expect(
      homeAnswerTargets(answered({ success: ["A", "B", "C", "D"].map(target) }).answer, "en"),
    ).toBe("Done: A, B, C and 1 more");
    expect(
      homeAnswerTargets(answered({ failed: ["A", "B"].map(target) }).answer, "en", undefined),
    ).toBe("Not done: A, B");
    // The dictionary changed the command: the tooltip says what was heard and what went out.
    const corrected = homeAnswerCard(answered({ speech: "已打开" }, "打开客厅灯", "打开客厅等"));
    expect(corrected.command).toBe("打开客厅灯");
    expect(corrected.title).toBe("识别：打开客厅等 → 纠正后：打开客厅灯\n已打开");
    // Home Assistant asked something back: the card says how to answer.
    const asked = homeAnswerCard(
      answered({
        kind: { type: "query_answer" },
        speech: "要调到多少度？",
        continue_conversation: true,
      }),
    );
    expect([asked.reply, asked.title.split("\n").at(-1)]).toEqual([
      "再按家居键回答",
      "再按家居键回答",
    ]);
    expect(homeAnswerCard(answered({ speech: "x", continue_conversation: true }), "en").reply).toBe(
      "Press the smart home shortcut again to answer",
    );
    expect(HOME_CARD_NAMES).toBe(3);
  });

  it("regression: a home take done only in part, or one Home Assistant asks back about, is not simply done", () => {
    // 「已打开部分灯 · 未成功：卧室灯、书房」 and 「要调到多少度？」 both read 已完成 in green.
    const some = answered({
      speech: "已打开部分灯",
      success: [target("客厅灯")],
      failed: [target("卧室灯"), target("书房")],
    });
    expect(takePhaseLabel(home(some), now)).toEqual({
      text: "已打开部分灯 · 成功：客厅灯 · 未成功：卧室灯、书房",
      tone: "warn",
    });
    const asks = answered({
      kind: { type: "query_answer" },
      speech: "要调到多少度？",
      continue_conversation: true,
    });
    expect(takePhaseLabel(home(asks), now)).toEqual({ text: "要调到多少度？", tone: "accent" });
    const card = homeAnswerCard(asks, "zh-CN", "Ctrl+Alt+H");
    expect([card.outcome, card.reply]).toEqual(["asking", "再按 Ctrl+Alt+H 回答"]);
    // What Home Assistant did not carry out stays a failure, whatever else it says.
    expect(
      homeAnswerCard(answered({ kind: { type: "error", code: "x" }, continue_conversation: true }))
        .outcome,
    ).toBe("failed");
  });

  it("regression: an English answer without Home Assistant's sentence says Completed, not Done twice", () => {
    // Code review 2026-11-29: homeAnswerLine of an action_done without speech whose target was
    // done read "Done · Done: Lamp" in English, the fallback and the targets' label one word.
    const done = answered({ success: [target("Lamp")] }).answer;
    expect(homeAnswerLine(done, "en")).toBe("Completed · Done: Lamp");
    expect(homeAnswerSpeech(answered({}).answer, "en")).toBe("Completed");
    expect(homeAnswerLine(answered({ success: [target("灯")] }).answer)).toBe("已完成 · 成功：灯");
  });

  it("a failed home take says why in the interface's language; with no Home Assistant set up it says where to set one up", () => {
    const failed = (code: DictationFailureCode, message: string) =>
      home({ phase: "failed", code, message } as const);
    expect(takeFailureText(failed("home_unavailable", "home: 没有设置 Home Assistant"))).toBe(
      "没有设置 Home Assistant：请在设置的「智能家居」中填写地址和令牌",
    );
    expect(takeFailureText(failed("home", "home: 连不上 Home Assistant：connection refused"))).toBe(
      "连不上 Home Assistant：connection refused",
    );
    expect(
      takeFailureText(failed("home", "home: 连不上 Home Assistant：connection refused"), "en"),
    ).toBe("Could not reach Home Assistant: connection refused");
    expect(takeFailureText(failed("home", "home: Home Assistant 没有及时回应"), "en")).toBe(
      "Home Assistant did not answer in time",
    );
    // The TLS sentence has a colon of its own; the detail still splits off after it.
    expect(homeReasonText("TLS 连接失败：证书不受信任或与地址不符：handshake", "en")).toBe(
      "The TLS connection failed: the certificate is not trusted or not for this address: handshake",
    );
    expect(homeReasonText("Home Assistant 拒绝了令牌")).toBe("Home Assistant 拒绝了令牌");
    // A sentence the interface does not know stays as the core sent it.
    expect(homeReasonText("新的原因")).toBe("新的原因");
    expect(takePhaseLabel(failed("home", "home: 这个地址不是 Home Assistant"), now)).toEqual({
      text: "失败 · 这个地址不是 Home Assistant",
      tone: "danger",
    });
  });
});

describe("refineModelText", () => {
  // The history detail called the model that answered a question 「润色模型」.
  it("regression: a question's model answered it and a translation's translated it", () => {
    const kinds = ["dictation", "edit", "translate", "ask"] as const;
    expect(kinds.map((kind) => translate("zh-CN", `history.llm.${llmWork(kind)}.model`))).toEqual([
      "润色模型",
      "润色模型",
      "翻译模型",
      "回答模型",
    ]);
    expect(refineModelText({ kind: "translate", refined: false, refine_failure: "failed" })).toBe(
      "未翻译 · 请求失败",
    );
    expect(refineModelText({ kind: "ask", refined: false })).toBe("未回答");
    expect(notRefinedText("truncated", "zh-CN", "translate")).toBe("译文不完整，没有采用");
    expect(notRefinedText("truncated", "en", "ask")).toBe(
      "The answer was incomplete and was not used",
    );
  });

  it("names the model, or why the clean-up's text was not used (docs/dictation.md §3.6)", () => {
    expect(refineModelText({ refined: true, refine_model: "qwen/qwen3.8-27b" })).toBe(
      "qwen/qwen3.8-27b",
    );
    expect(refineModelText({ refined: true })).toBe("—");
    expect(refineModelText({ refined: false })).toBe("未润色");
    expect(refineModelText({ refined: false, refine_failure: "rate_limited" })).toBe(
      "未润色 · 服务繁忙",
    );
    expect(refineModelText({ refined: false, refine_failure: "too_long" }, "en")).toBe(
      "Not polished · over the built-in limit of 2,000 characters",
    );
    expect(notRefinedText("empty")).toBe("未润色 · 返回了空结果");
    // §3.12: an answer cut off at the model's output limit says what was kept, in one sentence.
    expect(notRefinedText("truncated")).toBe("润色结果不完整，已保留识别原文");
    expect(refineModelText({ refined: false, refine_failure: "truncated" }, "en")).toBe(
      "The polished text was incomplete; the transcript was kept",
    );
  });
});
