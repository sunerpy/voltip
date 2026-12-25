import { describe, expect, it } from "vitest";
import { zhT } from "./i18n";
import { MockBackend } from "./mock-backend";
import type { UiState } from "./schema";
import {
  cancelKeyWorks,
  homeKey,
  otherTalkKeys,
  silentKeys,
  stopKeys,
  takeEndsOnPress,
  takeKeys,
} from "./take-keys";

function stateWith(change: (state: UiState) => void): UiState {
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
  return state;
}

const keys = (change: (state: UiState) => void) => takeKeys(stateWith(change), zhT.t);

describe("the keys a take is started with", () => {
  it("the chord stands beside the lone key while both work, and nowhere else", () => {
    const other = (change: (state: UiState) => void) => otherTalkKeys(stateWith(change), zhT.t);
    expect(other(() => undefined)).toEqual(["Ctrl", "Alt", "Space"]);
    // Refused by the system.
    expect(
      other((s) => {
        s.hotkey.error = "被占用";
      }),
    ).toBeUndefined();
    // The chord is the one already named: no lone key, or none that works.
    expect(
      other((s) => {
        s.settings.solo_key = null;
      }),
    ).toBeUndefined();
    expect(
      other((s) => {
        s.hotkey.solo_loss = "hook";
      }),
    ).toBeUndefined();
  });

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

  it("the translation of the selected text has keys of its own", () => {
    expect(
      keys((s) => {
        s.settings.translate_selection_combo = "period";
      }).translateSelection,
    ).toEqual(["右 Alt", "句号"]);
    const chord = (s: UiState) => {
      s.settings.solo_key = null;
      s.settings.translate_selection_combo = "period";
      s.settings.translate_selection_hotkey = "Ctrl+Alt+U";
    };
    expect(keys(chord).translateSelection).toEqual(["Ctrl", "Alt", "U"]);
    expect(
      keys((s) => {
        chord(s);
        s.hotkey.translate_selection_error = "被占用";
      }).translateSelection,
    ).toBeUndefined();
  });
});

describe("the keys that are set and do not work now", () => {
  const silent = (change: (state: UiState) => void) => silentKeys(stateWith(change), zhT.t);

  it("are none while every key works, or none is set", () => {
    expect(silent(() => undefined)).toEqual({});
    expect(
      silent((s) => {
        s.settings.solo_key = null;
      }),
    ).toEqual({});
  });

  it("are the lone key and what joins it once it is not heard", () => {
    for (const change of [
      (s: UiState) => {
        s.hotkey.solo_error = "需要授权";
      },
      (s: UiState) => {
        s.hotkey.solo_loss = "accessibility";
      },
    ])
      expect(silent(change)).toEqual({
        lone: ["右 Alt"],
        translate: ["右 Alt", "右 Shift"],
        ask: ["右 Alt", "空格"],
      });
  });

  it("leave out a function whose own chord works meanwhile, and name a chord that is refused", () => {
    expect(
      silent((s) => {
        s.hotkey.solo_error = "需要授权";
        s.settings.translate_hotkey = "Ctrl+Alt+T";
        s.hotkey.error = "被占用";
      }),
    ).toEqual({ lone: ["右 Alt"], chord: ["Ctrl", "Alt", "Space"], ask: ["右 Alt", "空格"] });
    expect(
      silent((s) => {
        s.settings.solo_key = null;
        s.settings.ask_hotkey = "Ctrl+Alt+Q";
        s.hotkey.ask_error = "被占用";
      }),
    ).toEqual({ ask: ["Ctrl", "Alt", "Q"] });
    expect(
      silent((s) => {
        s.settings.translate_selection_combo = "period";
        s.hotkey.solo_error = "需要授权";
      }).translateSelection,
    ).toEqual(["右 Alt", "句号"]);
  });
});

describe("the key that ends the take that records", () => {
  /** A take that records, with `right_alt` as the lone key and Ctrl+Alt+Space as the chord. */
  function recording(change: (state: UiState) => void = () => undefined) {
    const state = new MockBackend().peek();
    state.settings = {
      ...state.settings,
      hotkey: "Ctrl+Alt+Space",
      solo_key: "right_alt",
      activation: "toggle",
    };
    state.hotkey = { pressed: false, backend: "" };
    state.dictation = {
      session: 1,
      kind: "dictation",
      phase: { phase: "listening", started_at: 1, ready: true, locked: false },
    };
    change(state);
    return { ends: takeEndsOnPress(state), keys: stopKeys(state, zhT.t) };
  }

  it("is the lone key while it is watched, else the chord, and none that does not work", () => {
    expect(recording().keys).toEqual(["右 Alt"]);
    const chord = ["Ctrl", "Alt", "Space"];
    expect(recording((s) => (s.hotkey.solo_error = "no hook")).keys).toEqual(chord);
    expect(recording((s) => (s.settings.solo_key = null)).keys).toEqual(chord);
    const none = recording((s) => {
      s.settings.solo_key = null;
      s.hotkey.error = "taken";
    });
    // The take still goes on until something ends it; there is only no key to name.
    expect(none).toEqual({ ends: true, keys: undefined });
  });

  it("ends a question and a translation too", () => {
    expect(recording((s) => (s.dictation.kind = "ask")).keys).toEqual(["右 Alt"]);
    expect(recording((s) => (s.dictation.kind = "translate")).keys).toEqual(["右 Alt"]);
  });

  it("is named for a take that goes on after the key: in press mode, or locked by a short press", () => {
    const held = recording((s) => (s.settings.activation = "hold"));
    expect(held).toEqual({ ends: false, keys: undefined });
    const locked = recording((s) => {
      s.settings.activation = "hold_or_toggle";
      s.dictation.phase = { phase: "listening", started_at: 1, ready: true, locked: true };
    });
    expect(locked).toEqual({ ends: true, keys: ["右 Alt"] });
  });

  it("is not named for a take that a phone began, nor when nothing records", () => {
    expect(recording((s) => (s.dictation.remote = "Pixel 8")).keys).toBeUndefined();
    const over = recording((s) => {
      s.dictation.phase = { phase: "processing", stage: "transcribing", started_at: 1 };
    });
    expect(over).toEqual({ ends: false, keys: undefined });
  });
});

describe("the shortcut of a home take", () => {
  it("is named while it is set and the system took it", () => {
    const state = new MockBackend().peek();
    const key = (home_hotkey: string | null, home_error?: string) =>
      homeKey({
        settings: { ...state.settings, home_hotkey },
        hotkey: {
          pressed: false,
          backend: "",
          ...(home_error === undefined ? {} : { home_error }),
        },
      });
    expect(key("Ctrl+Alt+H")).toBe("Ctrl+Alt+H");
    expect(key(null)).toBeUndefined();
    expect(key("Ctrl+Alt+H", "in use")).toBeUndefined();
  });
});

describe("the key that gives a take up", () => {
  it("is Esc only once the shell says that it has it", () => {
    expect(cancelKeyWorks(new MockBackend().peek().hotkey)).toBe(true);
    expect(cancelKeyWorks({ cancel_key_active: false })).toBe(false);
    // Nothing is known before the shell reports.
    expect(cancelKeyWorks({})).toBe(false);
  });
});
