// The floating bubble's bridge (docs/dictation.md §20.12): the texts the app hands its native
// side, and the state that side answers with.
import { createTranslator } from "@voltip/shared";

import { BUBBLE_STRING_KEYS, bubbleStrings, grantedCount, parseBubbleStatus } from "./bubble";

describe("the bubble's bridge", () => {
  it("hands over every text the bubble shows, in the app's language, {message} left to fill in", () => {
    const zh = bubbleStrings(createTranslator("zh-CN").t);
    expect(new Set(Object.keys(zh))).toEqual(new Set(BUBBLE_STRING_KEYS));
    for (const key of BUBBLE_STRING_KEYS) expect(zh[key]).not.toBe("");
    expect(zh.failed).toBe("未完成：{message}");
    expect(zh.copied).toBe("已复制 · 长按输入框粘贴");
    // The handle of a bubble tucked into the edge, and the screen reader's way to tuck it there.
    expect([zh.expand, zh.stow]).toEqual(["展开悬浮球", "收起到屏幕边缘"]);
    // 手势粘贴 and optional 直接粘贴: the card while recording, on release, and after.
    expect(zh.recordingHoldPaste).toBe("松开复制 · 内滑粘贴 · 上下滑开取消");
    expect(zh.recordingHoldDirectPaste).toBe("松开直接粘贴 · 滑开取消");
    expect(zh.recordingHoldBothPaste).toBe("松开直接粘贴 · 上下滑开取消");
    expect(zh.releasePaste).toBe("松开后粘贴到输入框");
    expect([zh.pasted, zh.pasteFallback]).toEqual(["已发出粘贴请求", "未能粘贴 · 已复制到剪贴板"]);
    const en = bubbleStrings(createTranslator("en").t);
    expect(en.close).toBe("Close");
    expect(en.pasted).toBe("Paste requested");
  });

  it("hands the native bubble its recording and clipboard hints in Traditional Chinese", () => {
    const tw = bubbleStrings(createTranslator("zh-TW").t);
    expect(tw.recordingHoldBothPaste).toBe("鬆開直接貼上 · 上下滑開取消");
    expect(tw.pasteFallback).toBe("未能貼上 · 已複製到剪貼簿");
    expect(tw.discard).toBe("不複製");
  });

  // On Xiaomi 17 Pro Max, two different apps both returned noField. The bubble should tell
  // which part of the focus check failed, even when the transcript is hidden.
  it("regression: each focus failure has its own copy notice in the bubble", () => {
    for (const [locale, copied] of [
      ["zh-CN", "已复制"],
      ["zh-TW", "已複製"],
      ["en", "copied"],
    ] as const) {
      const texts = bubbleStrings(createTranslator(locale).t);
      const notices = [
        texts.pasteNoWindows,
        texts.pasteNoWindow,
        texts.pasteNoInput,
        texts.pasteWindowMismatch,
        texts.pasteNoField,
      ];
      expect(new Set(notices).size).toBe(notices.length);
      for (const notice of notices) {
        expect(notice).toContain(copied);
        expect(notice).not.toBe(texts.pasteFallback);
        expect(notice).not.toMatch(/密码|密碼|password/i);
      }
    }
  });

  it("reads the native side's state, and refuses one it cannot read", () => {
    const status = parseBubbleStatus(
      JSON.stringify({
        enabled: true,
        running: false,
        permissions: { microphone: true, overlay: false, notifications: true },
        mode: "tap",
        showResult: false,
        showDiscard: true,
        pasteEnabled: true,
        directPasteEnabled: true,
        pasteDisclosureAccepted: true,
        accessibilityEnabled: false,
        accessibilityLabel: "Voltip 手势粘贴",
        autoStowSeconds: 5,
      }),
    );
    expect(status).toEqual({
      enabled: true,
      running: false,
      permissions: { microphone: true, overlay: false, notifications: true },
      mode: "tap",
      showResult: false,
      showDiscard: true,
      pasteEnabled: true,
      directPasteEnabled: true,
      pasteDisclosureAccepted: true,
      accessibilityEnabled: false,
      accessibilityLabel: "Voltip 手势粘贴",
      autoStowSeconds: 5,
    });
    // On Xiaomi 0.3.4 only the check was visible. Never show arbitrary text from the native side.
    for (const lastPasteResult of [
      "copied",
      "limited",
      "unavailable",
      "noWindows",
      "noWindow",
      "noInput",
      "windowMismatch",
      "noField",
      "focusChanged",
      "declined",
      "requested",
    ]) {
      expect(
        parseBubbleStatus(JSON.stringify({ ...status, lastPasteResult })).lastPasteResult,
      ).toBe(lastPasteResult);
    }
    expect(
      parseBubbleStatus(JSON.stringify({ ...status, lastPasteResult: "unexpected" }))
        .lastPasteResult,
    ).toBeUndefined();
    expect(grantedCount(status.permissions)).toBe(2);
    expect(() => parseBubbleStatus(JSON.stringify({ ...status, accessibilityLabel: "" }))).toThrow(
      "missing service label",
    );
    // 空闲时自动收起: a value the settings page does not offer reads as off, as the native side
    // reads it.
    expect(
      parseBubbleStatus(JSON.stringify({ ...status, autoStowSeconds: 7 })).autoStowSeconds,
    ).toBe(0);
    expect(
      parseBubbleStatus(JSON.stringify({ ...status, autoStowSeconds: 30 })).autoStowSeconds,
    ).toBe(30);
    expect(() => parseBubbleStatus("[]")).toThrow("not an object");
    expect(() =>
      parseBubbleStatus(
        JSON.stringify({ enabled: "yes", running: false, permissions: {}, showResult: true }),
      ),
    ).toThrow("enabled is not a boolean");
    expect(() =>
      parseBubbleStatus(
        JSON.stringify({
          enabled: true,
          running: true,
          permissions: { microphone: true, overlay: true, notifications: true },
          mode: "hold",
          showResult: true,
        }),
      ),
    ).toThrow("showDiscard is not a boolean");
  });
});
