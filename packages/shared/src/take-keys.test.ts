import { describe, expect, it } from "vitest";
import { zhT } from "./i18n";
import { MockBackend } from "./mock-backend";
import type { UiState } from "./schema";
import { takeKeys } from "./take-keys";

function keys(change: (state: UiState) => void) {
  const state = new MockBackend().peek();
  state.settings = {
    ...state.settings,
    hotkey: "Ctrl+Alt+Space",
    solo_key: "right_alt",
    translate_combo: "right_shift",
    ask_combo: "space",
    translate_hotkey: null,
    ask_hotkey: null,
  };
  state.hotkey = { pressed: false, backend: "" };
  change(state);
  return takeKeys(state, zhT.t);
}

describe("the keys a take is started with", () => {
  it("are the lone key and its second keys where the lone key is watched", () => {
    expect(keys(() => undefined)).toEqual({
      talk: ["右 Alt"],
      translate: ["右 Alt", "右 Shift"],
      ask: ["右 Alt", "空格"],
    });
    expect(
      keys((s) => {
        if (s.identity) s.identity.platform = "macos";
      }).talk,
    ).toEqual(["右 Option"]);
  });

  it("are the chords once there is no lone key, or the system took it away", () => {
    const chords = {
      talk: ["Ctrl", "Alt", "Space"],
      translate: ["Ctrl", "Alt", "T"],
    };
    for (const change of [
      (s: UiState) => {
        s.settings.solo_key = null;
      },
      (s: UiState) => {
        s.hotkey.solo_error = "被占用";
      },
      (s: UiState) => {
        s.hotkey.solo_loss = "hook";
      },
    ])
      expect(
        keys((s) => {
          s.settings.translate_hotkey = "Ctrl+Alt+T";
          change(s);
        }),
      ).toEqual(chords);
  });

  it("leave out what does not work: a refused chord, second keys this session cannot tell apart", () => {
    expect(
      keys((s) => {
        s.settings.solo_key = null;
        s.settings.ask_hotkey = "Ctrl+Alt+Q";
        s.hotkey.error = "已被其他程序占用";
        s.hotkey.ask_error = "已被其他程序占用";
      }),
    ).toEqual({});
    expect(
      keys((s) => {
        s.hotkey.combos_error = "不支持";
        s.settings.ask_hotkey = "Ctrl+Alt+Q";
      }),
    ).toEqual({ talk: ["右 Alt"], ask: ["Ctrl", "Alt", "Q"] });
  });
});
