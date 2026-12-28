import {
  type CapturedKeys,
  type SoloCombo,
  type SoloKey,
  type TFunction,
  zhT,
} from "@voltip/shared";
import { useBackend, useT, useUiState } from "@voltip/ui";
import { useCallback, useEffect, useEffectEvent, useRef, useState } from "react";

/** `KeyboardEvent.code` → chord part. Modifiers collapse left/right; letters and digits lose their
 *  `Key` / `Digit` prefix so the core's canonical form (`Ctrl+Shift+D`) comes out directly; every
 *  other physical key keeps its code name (`Space`, `F5`, `Comma`), which the core passes through. */
export function chordPartFromCode(code: string): string | undefined {
  if (code === "") return undefined;
  if (code.startsWith("Control")) return "Ctrl";
  if (code.startsWith("Alt")) return "Alt";
  if (code.startsWith("Shift")) return "Shift";
  if (code.startsWith("Meta") || code === "OSLeft" || code === "OSRight") return "Meta";
  if (/^Key[A-Z]$/.test(code)) return code.slice(3);
  if (/^Digit\d$/.test(code)) return code.slice(5);
  return code;
}

const MODIFIER_ORDER = ["Ctrl", "Alt", "Shift", "Meta"] as const;

export function isModifierPart(part: string): boolean {
  return (MODIFIER_ORDER as readonly string[]).includes(part);
}

function chordFromParts(parts: Iterable<string | undefined>): string {
  const held = new Set<string>();
  for (const part of parts) if (part !== undefined) held.add(part);
  const modifiers = MODIFIER_ORDER.filter((m) => held.has(m));
  const keys = [...held].filter((p) => !isModifierPart(p));
  return [...modifiers, ...keys].join("+");
}

/** Canonical chord text for a set of physical codes: modifiers in the core's order, then the key. */
export function chordFromCodes(codes: Iterable<string>): string {
  return chordFromParts([...codes].map(chordPartFromCode));
}

const SOLO_PARTS: Readonly<Partial<Record<SoloKey, string>>> = {
  right_ctrl: "Ctrl",
  right_alt: "Alt",
  right_shift: "Shift",
  right_meta: "Meta",
};

const COMBO_PARTS: Readonly<Record<SoloCombo, string>> = {
  space: "Space",
  comma: "Comma",
  period: "Period",
  slash: "Slash",
  left_shift: "Shift",
  right_shift: "Shift",
  right_ctrl: "Ctrl",
};

/** The chord the keys the shell's hook heard make; none for a lone key. */
function chordFromHook(heard: CapturedKeys | undefined): string {
  if (heard?.kind === "chord") return heard.hotkey;
  if (heard?.kind !== "solo_combo") return "";
  return chordFromParts([SOLO_PARTS[heard.key], COMBO_PARTS[heard.combo]]);
}

/** Why a chord is refused before it is sent to the core (mirrors `voltip_core::HotkeyError`). */
export function chordProblem(chord: string, t: TFunction = zhT.t): string | undefined {
  const parts = chord.split("+").filter((p) => p.length > 0);
  const keys = parts.filter((p) => !isModifierPart(p));
  if (keys.length === 0) return t("chord.modifiersOnly");
  if (keys.length > 1) return t("chord.oneKey");
  if (parts.length === keys.length) return t("chord.needModifier");
  return undefined;
}

export interface ChordRecorder {
  recording: boolean;
  /** Chord held right now (the peak set), for the live preview. */
  preview: string | undefined;
  start: () => void;
  cancel: () => void;
}

export interface ChordRecorderOptions {
  /** A complete, valid chord was released. */
  onCommit: (chord: string) => void;
  /** The released chord was refused (reason in Chinese). */
  onReject?: (reason: string) => void;
  /** A lone key was pressed with a second key. Returns whether that is what is being set here;
   *  otherwise the two are recorded as the chord they make. */
  onSecondKey?: (key: SoloKey, combo: SoloCombo) => boolean;
}

/** How long the page waits for the shell's word on modifiers it heard alone. The hook has none for
 *  a left-hand modifier, or for two. */
export const HOOK_ANSWER_MS = 500;

/** Records a keyboard chord the way the shell will register it: physical keys (`event.code`), the
 *  peak set of keys held together, committed on the first `keyup`; Esc or losing the window cancels.
 *  The shell's input hook records beside it (`HotkeyStatus.captured`, docs/dictation.md §39.9) and
 *  keeps the second key of a lone key to itself, so its word decides where the page heard modifiers
 *  alone.
 *  While recording, the shell suspends the OS registration (`hotkey_capture`) so the currently bound
 *  chord reaches this window instead of being swallowed by `RegisterHotKey`. */
export function useChordRecorder({
  onCommit,
  onReject,
  onSecondKey,
}: ChordRecorderOptions): ChordRecorder {
  const { backend } = useBackend();
  const { capture_hook: hooked = false } = useUiState().hotkey;
  const t = useT();
  const [recording, setRecording] = useState(false);
  const [preview, setPreview] = useState<string | undefined>(undefined);
  const pressed = useRef(new Set<string>());
  const peak = useRef(new Set<string>());
  const committed = useRef(false);
  // What the shell's hook has said since this recording began.
  const heard = useRef<CapturedKeys | undefined>(undefined);
  // Runs while the hook may still say more about modifiers the page heard alone.
  const waiting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const reset = useCallback(() => {
    pressed.current.clear();
    peak.current.clear();
    committed.current = false;
    heard.current = undefined;
    clearTimeout(waiting.current);
    waiting.current = undefined;
    setPreview(undefined);
  }, []);

  const start = useCallback(() => {
    reset();
    setRecording(true);
  }, [reset]);

  const cancel = useCallback(() => {
    reset();
    setRecording(false);
  }, [reset]);

  const finish = useCallback(
    (chord: string) => {
      const problem = chordProblem(chord, t);
      if (problem === undefined) onCommit(chord);
      else onReject?.(problem);
      cancel();
    },
    [cancel, onCommit, onReject, t],
  );

  // A second key never reaches the page, so the hook's word on it stands. Its word on anything else
  // only counts where the page heard no key.
  const onHeard = useEffectEvent((keys: CapturedKeys) => {
    heard.current = keys;
    if (keys.kind === "solo_combo" && onSecondKey?.(keys.key, keys.combo) === true) cancel();
    else if (keys.kind === "solo_combo" || waiting.current !== undefined)
      finish(chordFromHook(keys));
  });
  useEffect(() => {
    if (!recording) return;
    return backend.on((event) => {
      if (event.type === "hotkey" && event.captured !== undefined) onHeard(event.captured);
    });
  }, [recording, backend]);

  useEffect(
    () => () => {
      clearTimeout(waiting.current);
    },
    [],
  );

  // Suspend / restore the OS registration for exactly as long as the recorder is open.
  useEffect(() => {
    if (!recording) return;
    void backend.invoke("hotkey_capture", { active: true });
    return () => {
      void backend.invoke("hotkey_capture", { active: false });
    };
  }, [recording, backend]);

  useEffect(() => {
    if (!recording) return;
    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        cancel();
        return;
      }
      // Not a key: the shell's input hook masks a lone modifier with one that has no code (docs/dictation.md
      // §39.9), and an input method sends such events too.
      if (e.code === "") return;
      if (e.repeat || committed.current || pressed.current.has(e.code)) return;
      pressed.current.add(e.code);
      peak.current.add(e.code);
      setPreview(chordFromCodes(peak.current));
    };
    const onKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (!pressed.current.delete(e.code) || committed.current) return;
      committed.current = true;
      const chord = chordFromCodes(peak.current);
      if (!hooked || !chord.split("+").every(isModifierPart)) finish(chord);
      else if (heard.current !== undefined) finish(chordFromHook(heard.current));
      else {
        waiting.current = setTimeout(() => {
          finish("");
        }, HOOK_ANSWER_MS);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("blur", cancel);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("blur", cancel);
    };
  }, [recording, hooked, cancel, finish]);

  return { recording, preview, start, cancel };
}
