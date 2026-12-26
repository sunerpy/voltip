import type { CapturedKeys } from "@voltip/shared";
import { MockBackend } from "@voltip/shared/mock";
import { BackendProvider } from "@voltip/ui";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import {
  type ChordRecorderOptions,
  chordFromCodes,
  chordPartFromCode,
  chordProblem,
  HOOK_ANSWER_MS,
  useChordRecorder,
} from "./useChordRecorder";

function Probe({
  onCommit,
  onReject,
  onSecondKey,
}: {
  onCommit: (c: string) => void;
  onReject: (r: string) => void;
  onSecondKey?: ChordRecorderOptions["onSecondKey"];
}) {
  const rec = useChordRecorder({
    onCommit,
    onReject,
    // Another function on every render, as the settings page has it.
    onSecondKey: onSecondKey && ((key, combo) => onSecondKey(key, combo)),
  });
  return (
    <button
      type="button"
      data-testid="rec"
      data-recording={rec.recording}
      data-preview={rec.preview ?? ""}
      onClick={rec.recording ? rec.cancel : rec.start}>
      rec
    </button>
  );
}

function mount(onSecondKey?: ChordRecorderOptions["onSecondKey"]) {
  const backend = new MockBackend();
  const onCommit = vi.fn();
  const onReject = vi.fn();
  render(
    <BackendProvider backend={backend}>
      <Probe onCommit={onCommit} onReject={onReject} onSecondKey={onSecondKey} />
    </BackendProvider>,
  );
  return { backend, onCommit, onReject, button: screen.getByTestId("rec") };
}

/** Opens the recorder of a shell whose input hook listens too, and returns what the hook says. */
async function mountHooked(onSecondKey?: ChordRecorderOptions["onSecondKey"]) {
  const mounted = mount(onSecondKey);
  const { backend, button } = mounted;
  const heard = (captured?: CapturedKeys) => {
    act(() => {
      backend.publish({
        type: "hotkey",
        ...backend.peek().hotkey,
        capturing: true,
        capture_hook: true,
        captured,
      });
    });
  };
  fireEvent.click(button);
  await waitFor(() => {
    expect(backend.peek().hotkey.capturing).toBe(true);
  });
  heard();
  return { ...mounted, heard };
}

const key = (type: "keydown" | "keyup", code: string, extra: KeyboardEventInit = {}) => {
  act(() => {
    window.dispatchEvent(new KeyboardEvent(type, { code, key: code, ...extra }));
  });
};

describe("useChordRecorder", () => {
  it("regression: recording suspends the OS hotkey (hotkey_capture) and restores it when the chord is committed", async () => {
    const { backend, onCommit, button } = mount();
    fireEvent.click(button);
    await act(async () => {
      await Promise.resolve();
    });
    expect(button.dataset.recording).toBe("true");
    expect(backend.peek().hotkey.capturing).toBe(true);
    // Physical keys: Shift released before D still records the peak set, and the chord is canonical.
    key("keydown", "ShiftLeft");
    key("keydown", "ControlLeft");
    key("keydown", "KeyD");
    expect(button.dataset.preview).toBe("Ctrl+Shift+D");
    key("keyup", "ShiftLeft");
    await act(async () => {
      await Promise.resolve();
    });
    expect(onCommit).toHaveBeenCalledWith("Ctrl+Shift+D");
    expect(button.dataset.recording).toBe("false");
    expect(backend.peek().hotkey.capturing).toBe(false);
    // Later key-ups of the same chord are not a second commit.
    key("keyup", "ControlLeft");
    key("keyup", "KeyD");
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("refuses modifier-only, multi-key and bare-key chords with a reason, ignores key repeat, and Esc cancels", async () => {
    const { onCommit, onReject, button } = mount();
    fireEvent.click(button);
    key("keydown", "ControlLeft");
    key("keydown", "ControlLeft", { repeat: true });
    key("keyup", "ControlLeft");
    expect(onReject).toHaveBeenLastCalledWith("只按了修饰键，还需要一个按键");
    fireEvent.click(button);
    key("keydown", "ControlLeft");
    key("keydown", "KeyA");
    key("keydown", "KeyB");
    key("keyup", "KeyA");
    expect(onReject).toHaveBeenLastCalledWith("一次只能绑定一个按键");
    fireEvent.click(button);
    key("keydown", "KeyX");
    key("keyup", "KeyX");
    expect(onReject).toHaveBeenLastCalledWith("当前系统不允许单个按键作为快捷键，请加一个修饰键");
    fireEvent.click(button);
    key("keydown", "ControlLeft");
    key("keydown", "Escape", { key: "Escape" });
    expect(button.dataset.recording).toBe("false");
    expect(button.dataset.preview).toBe("");
    // A key-up that arrives after the recorder closed does nothing.
    key("keyup", "ControlLeft");
    expect(onCommit).not.toHaveBeenCalled();
    await act(async () => {
      await Promise.resolve();
    });
  });

  it("docs/dictation.md §39.9: a key without a code neither joins the chord nor ends the recording", async () => {
    // On Windows the recording hook taps an unassigned key (0xE8) while a lone modifier is held,
    // and the page hears that tap with an empty `code`.
    const { onCommit, onReject, button } = mount();
    fireEvent.click(button);
    key("keydown", "AltRight");
    key("keydown", "");
    key("keyup", "");
    expect(button.dataset.recording).toBe("true");
    expect(button.dataset.preview).toBe("Alt");
    key("keydown", "KeyD");
    key("keyup", "KeyD");
    expect(onReject).not.toHaveBeenCalled();
    expect(onCommit).toHaveBeenCalledWith("Alt+D");
    await act(async () => {
      await Promise.resolve();
    });
  });

  // 0.4.0 on Windows, 2026-12-26 12:37 and 12:38: 「翻译选中文字的快捷键」 recorded with the right Alt
  // (the dictation key) and the period of the letter keys said 「只按了修饰键，还需要一个按键」. The
  // recorder's hook keeps a second key from the page, which hears the Alt alone.
  it.each([
    ["the second key goes up first", false],
    ["the main key goes up first", true],
  ])("regression: the main key with a second key is what was recorded (%s)", async (_, late) => {
    const onSecondKey = vi.fn(() => true);
    const { onCommit, onReject, button, heard } = await mountHooked(onSecondKey);
    key("keydown", "AltRight");
    if (late) key("keyup", "AltRight");
    expect(button.dataset.recording).toBe("true");
    heard({ kind: "solo_combo", key: "right_alt", combo: "period" });
    if (!late) key("keyup", "AltRight");
    expect(onSecondKey.mock.calls).toEqual([["right_alt", "period"]]);
    expect(onReject).not.toHaveBeenCalled();
    expect(onCommit).not.toHaveBeenCalled();
    expect(button.dataset.recording).toBe("false");
    // Recording again before the shell has taken its word back: that word is about the keys before.
    heard({ kind: "solo_combo", key: "right_alt", combo: "period" });
    fireEvent.click(button);
    expect(button.dataset.recording).toBe("true");
    expect(onSecondKey).toHaveBeenCalledTimes(1);
  });

  it("regression: a shortcut that takes no second key is recorded as the chord those keys make", async () => {
    const { onCommit, onReject, button, heard } = await mountHooked();
    key("keydown", "AltRight");
    heard({ kind: "solo_combo", key: "right_alt", combo: "period" });
    expect(onCommit).toHaveBeenLastCalledWith("Alt+Period");
    expect(button.dataset.recording).toBe("false");
    // Two modifiers make no chord, and a mouse button is no modifier.
    fireEvent.click(button);
    heard();
    heard({ kind: "solo_combo", key: "right_alt", combo: "right_shift" });
    expect(onReject).toHaveBeenLastCalledWith("只按了修饰键，还需要一个按键");
    fireEvent.click(button);
    heard();
    heard({ kind: "solo_combo", key: "mouse_back", combo: "space" });
    expect(onReject).toHaveBeenLastCalledWith("当前系统不允许单个按键作为快捷键，请加一个修饰键");
    expect(onCommit).toHaveBeenCalledTimes(1);
  });

  it("listens to the shell once for a whole recording: the shell registers a listener late", async () => {
    const { backend, button, heard } = await mountHooked(() => true);
    const on = vi.spyOn(backend, "on");
    key("keydown", "AltRight");
    heard();
    expect(button.dataset.preview).toBe("Alt");
    heard({ kind: "solo_combo", key: "right_alt", combo: "period" });
    expect(button.dataset.recording).toBe("false");
    expect(on).not.toHaveBeenCalled();
  });

  it("a key the page could not name is the one the shell's hook heard", async () => {
    // An input method's key reaches the page without a `code`.
    const { onCommit, onReject, heard } = await mountHooked();
    key("keydown", "AltLeft");
    key("keydown", "");
    key("keyup", "AltLeft");
    heard({ kind: "chord", hotkey: "Alt+Period" });
    expect(onCommit.mock.calls).toEqual([["Alt+Period"]]);
    expect(onReject).not.toHaveBeenCalled();
  });

  it("modifiers alone are refused: at once when the hook says so, else after a moment without its word", async () => {
    const { onCommit, onReject, button, heard } = await mountHooked();
    key("keydown", "AltRight");
    key("keyup", "AltRight");
    expect(onReject).not.toHaveBeenCalled();
    heard({ kind: "solo", key: "right_alt" });
    expect(onReject.mock.calls).toEqual([["只按了修饰键，还需要一个按键"]]);
    expect(button.dataset.recording).toBe("false");
    // The hook has no word for the left Ctrl alone.
    vi.useFakeTimers();
    try {
      fireEvent.click(button);
      heard();
      key("keydown", "ControlLeft");
      key("keyup", "ControlLeft");
      act(() => {
        vi.advanceTimersByTime(HOOK_ANSWER_MS - 1);
      });
      expect(onReject).toHaveBeenCalledTimes(1);
      expect(button.dataset.recording).toBe("true");
      act(() => {
        vi.advanceTimersByTime(1);
      });
      expect(onReject).toHaveBeenCalledTimes(2);
      expect(button.dataset.recording).toBe("false");
    } finally {
      vi.useRealTimers();
    }
    expect(onCommit).not.toHaveBeenCalled();
  });

  it("regression: losing the window cancels the recording so the hotkey is never left suspended", async () => {
    const { backend, button } = mount();
    fireEvent.click(button);
    await act(async () => {
      await Promise.resolve();
    });
    expect(backend.peek().hotkey.capturing).toBe(true);
    act(() => {
      window.dispatchEvent(new Event("blur"));
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(button.dataset.recording).toBe("false");
    expect(backend.peek().hotkey.capturing).toBe(false);
    expect(backend.peek().hotkey.registered).toBe(backend.peek().settings.hotkey);
  });

  it("maps physical codes onto the core's chord vocabulary", () => {
    expect(chordPartFromCode("ControlRight")).toBe("Ctrl");
    expect(chordPartFromCode("AltLeft")).toBe("Alt");
    expect(chordPartFromCode("ShiftRight")).toBe("Shift");
    expect(chordPartFromCode("MetaLeft")).toBe("Meta");
    expect(chordPartFromCode("OSLeft")).toBe("Meta");
    expect(chordPartFromCode("KeyQ")).toBe("Q");
    expect(chordPartFromCode("Digit7")).toBe("7");
    expect(chordPartFromCode("Space")).toBe("Space");
    expect(chordPartFromCode("F5")).toBe("F5");
    expect(chordPartFromCode("Comma")).toBe("Comma");
    expect(chordPartFromCode("")).toBeUndefined();
    expect(chordFromCodes(["KeyD", "MetaLeft", "ShiftLeft", "ControlLeft", "AltLeft"])).toBe(
      "Ctrl+Alt+Shift+Meta+D",
    );
    expect(chordFromCodes(["ControlLeft", "ControlRight"])).toBe("Ctrl");
    expect(chordProblem("Ctrl+Alt+Space")).toBeUndefined();
    expect(chordProblem("")).toBe("只按了修饰键，还需要一个按键");
  });
});
