import {
  ACTIVATIONS,
  type Activation,
  DEFAULT_HOTKEY,
  type HotkeyCapabilities,
  type HotkeyStatus,
  MAX_ACTIVATION_MS,
  type Platform,
  type Settings,
  type SoloCombo,
  type SoloKey,
  type TFunction,
  activationDescription,
  activationHint,
  activationLabel,
  formatDateTime,
  hotkeyMethodText,
  modeKeysOf,
  otherTalkKeys,
  platformLabel,
  soloKeyLabel,
  takeKeys,
} from "@voltip/shared";
import {
  Banner,
  Button,
  CardGrid,
  IconButton,
  type IconName,
  Input,
  Keycaps,
  LampText,
  OptionCard,
  Select,
  SettingsRows,
  SettingsSection,
  StatusRow,
} from "@voltip/ui";
import { useBackend, useI18n, useUiState } from "@voltip/ui";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import { copyWithToast, useShell } from "../../app/shell-context";
import { type ChordRecorder, useChordRecorder } from "../../features/hotkey/useChordRecorder";

// The shortcuts and how they start a take: the rows of 设置 › 说话 (`SpeakPane`) that
// come from the core's `settings` and the shell's `hotkey` status (docs/dictation.md §13).

/** The two activation timings (docs/dictation.md §13) as the settings pane edits them. */
export const ACTIVATION_STEP_MS = 50;
export const HOLD_THRESHOLD_RANGE = { min: 50, max: MAX_ACTIVATION_MS } as const;
export const EXTRA_RECORDING_RANGE = { min: 0, max: MAX_ACTIVATION_MS } as const;

/** Snap a typed value to the 50 ms grid inside `[min, max]`; a non-number keeps `fallback`. */
export function clampActivationMs(
  raw: string,
  range: { min: number; max: number },
  fallback: number,
): number {
  const n = Number.parseFloat(raw);
  if (!Number.isFinite(n)) return fallback;
  const snapped = Math.round(n / ACTIVATION_STEP_MS) * ACTIVATION_STEP_MS;
  return Math.min(range.max, Math.max(range.min, snapped));
}

const ACTIVATION_ICONS: Readonly<Record<Activation, IconName>> = {
  hold: "mic",
  toggle: "play",
  hold_or_toggle: "lock",
};

/** What the hotkey can do in this session (docs/dictation.md §13, §14), as the shell measured it,
 *  and the command a desktop or compositor shortcut runs instead of a registered chord. */
export function SessionCapabilities({ capabilities }: { capabilities: HotkeyCapabilities }) {
  const shell = useShell();
  const { t } = useI18n();
  const copy = (text: string) => {
    void copyWithToast(shell, text, t("settings.hotkey.capabilities.copied"));
  };
  const everywhere = !capabilities.global
    ? { tone: "idle" as const, text: t("settings.hotkey.capabilities.everywhereNone") }
    : capabilities.everywhere
      ? { tone: "ok" as const, text: t("settings.hotkey.capabilities.everywhereYes") }
      : { tone: "warn" as const, text: t("settings.hotkey.capabilities.everywhereX11Only") };
  const others = [
    {
      command: capabilities.home_toggle_command,
      name: t("settings.hotkey.capabilities.homeCommand"),
      copyLabel: t("settings.hotkey.capabilities.copyHome"),
    },
    {
      command: capabilities.translate_toggle_command,
      name: t("settings.hotkey.capabilities.translateCommand"),
      copyLabel: t("settings.hotkey.capabilities.copyTranslate"),
    },
    {
      command: capabilities.ask_toggle_command,
      name: t("settings.hotkey.capabilities.askCommand"),
      copyLabel: t("settings.hotkey.capabilities.copyAsk"),
    },
    {
      command: capabilities.translate_selection_command,
      name: t("settings.hotkey.capabilities.translateSelectionCommand"),
      copyLabel: t("settings.hotkey.capabilities.copyTranslateSelection"),
    },
  ].filter(({ command }) => command.length > 0);
  return (
    <SettingsSection
      anchor="shortcut_support"
      title={t("settings.hotkey.capabilities.title")}
      description={t("settings.hotkey.capabilities.description")}
      data-testid="hotkey-capabilities">
      <SettingsRows>
        <StatusRow
          icon="keyboard"
          label={t("settings.hotkey.capabilities.global")}
          data-testid="capability-global">
          <LampText tone={capabilities.global ? "ok" : "danger"} size="sm">
            {capabilities.global
              ? t("settings.hotkey.capabilities.globalYes")
              : t("settings.hotkey.capabilities.globalNo")}
          </LampText>
        </StatusRow>
        <StatusRow
          icon="globe"
          label={t("settings.hotkey.capabilities.everywhere")}
          data-testid="capability-everywhere">
          <LampText tone={everywhere.tone} size="sm">
            {everywhere.text}
          </LampText>
        </StatusRow>
        <StatusRow
          icon="clock"
          label={t("settings.hotkey.capabilities.hold")}
          data-testid="capability-hold">
          <LampText tone={capabilities.hold ? "ok" : "idle"} size="sm">
            {capabilities.hold
              ? t("settings.hotkey.capabilities.holdYes")
              : t("settings.hotkey.capabilities.holdNo")}
          </LampText>
        </StatusRow>
        <StatusRow
          icon="terminal"
          label={t("settings.hotkey.capabilities.command")}
          help={t("settings.hotkey.capabilities.commandHelp")}
          data-testid="capability-command">
          <div className="flex max-w-full min-w-0 items-center gap-2">
            <code className="mono truncate text-aux text-fg" title={capabilities.toggle_command}>
              {capabilities.toggle_command}
            </code>
            <IconButton
              icon="copy"
              label={t("settings.hotkey.capabilities.copyDictation")}
              onClick={() => {
                copy(capabilities.toggle_command);
              }}
            />
          </div>
          <div className="flex max-w-full min-w-0 items-center gap-2">
            <span className="shrink-0 text-caption text-fg-subtle">
              {t("settings.hotkey.capabilities.editCommand")}
            </span>
            <code
              className="mono truncate text-caption text-fg-muted"
              title={capabilities.edit_toggle_command}>
              {capabilities.edit_toggle_command}
            </code>
            <IconButton
              icon="copy"
              label={t("settings.hotkey.capabilities.copyEdit")}
              onClick={() => {
                copy(capabilities.edit_toggle_command);
              }}
            />
          </div>
          {/* The home key's (docs/dictation.md §36), the translation's and the question's (§39.4) and
              the one that translates the selected text (§39.11), from a shell that names them. */}
          {others.map(({ command, name, copyLabel }) => (
            <div key={command} className="flex max-w-full min-w-0 items-center gap-2">
              <span className="shrink-0 text-caption text-fg-subtle">{name}</span>
              <code className="mono truncate text-caption text-fg-muted" title={command}>
                {command}
              </code>
              <IconButton
                icon="copy"
                label={copyLabel}
                onClick={() => {
                  copy(command);
                }}
              />
            </div>
          ))}
        </StatusRow>
      </SettingsRows>
    </SettingsSection>
  );
}

/** What to know about `key` before relying on it (docs/dictation.md §13.1). */
export function soloKeyNotes(
  key: SoloKey | null,
  platform: Platform | undefined,
  everywhere: boolean,
  t: TFunction,
): string[] {
  if (key === null) return [];
  const notes: string[] = [];
  if (key === "right_alt" && platform !== "macos") notes.push(t("settings.hotkey.solo.note.alt"));
  if (key === "right_shift") notes.push(t("settings.hotkey.solo.note.shift"));
  if (key === "fn") notes.push(t("settings.hotkey.solo.note.fn"));
  if (key.startsWith("mouse_")) notes.push(t("settings.hotkey.solo.note.mouse"));
  if (platform === "macos") notes.push(t("settings.hotkey.solo.note.macPermission"));
  if (!everywhere && platform === "linux") notes.push(t("settings.hotkey.solo.note.x11Only"));
  return notes;
}

/** The lone-key trigger (docs/dictation.md §13.1): `settings.solo_key`, saved through
 *  `settings_set_solo_key`; the keys come from the shell (`capabilities.solo_keys`), and so does
 *  what its input hook watches (`solo_registered`, `solo_error`, `solo_pressed`), why the hook is
 *  gone while the shell brings it back (`solo_loss`, worded here) and when it last came back by
 *  itself (`solo_recovered_at`, §29). */
export function SoloKeyRow({
  status,
  soloKey,
  platform,
}: {
  status: HotkeyStatus;
  soloKey: SoloKey | null;
  platform: Platform | undefined;
}) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { activation } = useUiState().settings;
  const offered = status.capabilities?.solo_keys ?? [];
  // A key the session cannot watch (Fn on Windows) stays visible while it is the setting.
  const keys = soloKey !== null && !offered.includes(soloKey) ? [...offered, soloKey] : offered;
  const options = [
    { value: "off" as const, label: t("settings.hotkey.solo.off") },
    ...keys.map((key) => ({ value: key, label: soloKeyLabel(key, platform, t) })),
  ];
  const watching = soloKey !== null && status.solo_registered === soloKey;
  // The key whose hook is gone, named the way this page names it.
  const lost = status.solo_registered ?? soloKey;
  const error =
    status.solo_error ??
    (status.solo_loss !== undefined && lost !== null
      ? t(`settings.hotkey.solo.loss.${status.solo_loss}`, {
          key: soloKeyLabel(lost, platform, t),
        })
      : undefined);
  const lamp =
    soloKey === null
      ? undefined
      : error !== undefined
        ? { tone: "danger" as const, text: t("settings.hotkey.solo.failed") }
        : watching
          ? status.solo_pressed === true
            ? { tone: "ok" as const, text: t("settings.hotkey.solo.pressed") }
            : { tone: "ok" as const, text: t("settings.hotkey.solo.watching") }
          : { tone: "idle" as const, text: t("settings.hotkey.solo.waiting") };
  const notes = [
    ...(soloKey === null
      ? []
      : [
          soloKey === "right_alt" && activation === "toggle"
            ? t("activation.waitForSecond", { key: soloKeyLabel(soloKey, platform, t) })
            : t("settings.hotkey.solo.otherKeys"),
        ]),
    ...soloKeyNotes(soloKey, platform, status.capabilities?.everywhere ?? true, t),
  ];
  const recovered =
    watching && error === undefined && status.solo_recovered_at !== undefined
      ? t("settings.hotkey.solo.recovered", {
          time: formatDateTime(locale, status.solo_recovered_at, {
            dateStyle: "medium",
            timeStyle: "short",
          }),
        })
      : undefined;
  return (
    <StatusRow
      icon="keyboard"
      iconKind="talk"
      label={t("settings.hotkey.solo.label")}
      help={t("settings.hotkey.solo.help")}
      anchor="solo_key"
      data-testid="solo-key"
      note={
        offered.length === 0 ? (
          t("settings.hotkey.solo.unavailable")
        ) : error !== undefined || recovered !== undefined || notes.length > 0 ? (
          <span className="flex flex-col gap-1" data-testid="solo-key-notes">
            {error !== undefined && (
              <span role="alert" className="text-danger">
                {error}
              </span>
            )}
            {recovered !== undefined && <span data-testid="solo-key-recovered">{recovered}</span>}
            {notes.map((note) => (
              <span key={note}>{note}</span>
            ))}
          </span>
        ) : undefined
      }>
      <div className="flex max-w-full flex-wrap items-center gap-3">
        {lamp !== undefined && (
          <LampText tone={lamp.tone} pulse={status.solo_pressed === true} size="sm">
            <span data-testid="solo-key-status">{lamp.text}</span>
          </LampText>
        )}
        <Select
          size="sm"
          aria-label={t("settings.hotkey.solo.select")}
          options={options}
          value={soloKey ?? "off"}
          disabled={offered.length === 0 && soloKey === null}
          onChange={(value) => {
            void backend.invoke("settings_set_solo_key", { key: value === "off" ? null : value });
          }}
        />
      </div>
    </StatusRow>
  );
}

/** One of the app's shortcuts: the chord as the core has it, what the shell made of it, and the
 *  recorder that changes it. */
export interface Shortcut {
  chord: string | null;
  /** The shell listens for `chord`. */
  registered: boolean;
  /** Why it does not. */
  error: string | undefined;
  recording: boolean;
  /** The chord held right now, while recording. */
  preview: string | undefined;
  /** Records a new chord; any other recorder that is open closes. */
  start: () => void;
  cancel: () => void;
  save: (chord: string | null) => void;
}

export type ShortcutId =
  | "dictation"
  | "edit"
  | "copyLast"
  | "learn"
  | "home"
  | "translate"
  | "ask"
  | "translateSelection";

type SecondField = "translateCombo" | "askCombo" | "translateSelectionCombo";

/** The eight shortcuts, one recorder open at a time. Physical keys, peak set, commit on the first
 *  key-up; the shell suspends the OS registration (`hotkey_capture`) for as long as a recorder is
 *  open, so the bound chord reaches this window. 听写 is `settings.hotkey` and always set; the
 *  others may be off (`null`): 语音编辑 (docs/dictation.md §19), 复制上一条结果 (§28),
 *  从选中文字学习 (§35), 家居 (§36), and 翻译, AI 助手 and 翻译选中文字 (§39.4, §39.11), whose three
 *  are saved with their second keys. */
export function useShortcuts(): Record<ShortcutId, Shortcut> {
  const shell = useShell();
  const { backend, lastEvent } = useBackend();
  const { t } = useI18n();
  const { settings, hotkey: status, identity } = useUiState();
  const reject = useCallback(
    (reason: string) => {
      shell.toast({
        message: t("settings.hotkey.rejected", { reason }),
        duration: 5000,
        tone: "danger",
      });
    },
    [shell, t],
  );
  const saveDictation = useCallback(
    (chord: string | null) => {
      void backend.invoke("settings_set_hotkey", { hotkey: chord ?? DEFAULT_HOTKEY });
    },
    [backend],
  );
  const saveEdit = useCallback(
    (hotkey: string | null) => {
      void backend.invoke("settings_set_edit_hotkey", { hotkey });
    },
    [backend],
  );
  const saveCopyLast = useCallback(
    (hotkey: string | null) => {
      void backend.invoke("settings_set_copy_last_hotkey", { hotkey });
    },
    [backend],
  );
  const saveLearn = useCallback(
    (hotkey: string | null) => {
      void backend.invoke("settings_set_learn_hotkey", { hotkey });
    },
    [backend],
  );
  const saveHome = useCallback(
    (hotkey: string | null) => {
      void backend.invoke("settings_set_home_hotkey", { hotkey });
    },
    [backend],
  );
  const saveTranslate = useCallback(
    (translateHotkey: string | null) => {
      void backend.invoke("settings_set_mode_keys", { ...modeKeysOf(settings), translateHotkey });
    },
    [backend, settings],
  );
  const saveAsk = useCallback(
    (askHotkey: string | null) => {
      void backend.invoke("settings_set_mode_keys", { ...modeKeysOf(settings), askHotkey });
    },
    [backend, settings],
  );
  // An invoke acknowledges only the queue. Wait for the core's saved settings. In particular,
  // neither a conflicting key nor a failed write sends them (docs/dictation.md §39.9).
  const pending = useRef<
    | {
        field: SecondField;
        key: SoloKey;
        combo: SoloCombo;
        before: Settings;
      }
    | undefined
  >(undefined);
  useEffect(() => {
    const wanted = pending.current;
    if (!wanted) return;
    if (settings === wanted.before) {
      if (lastEvent?.type === "error") pending.current = undefined;
      return;
    }
    pending.current = undefined;
    if (settings.solo_key === wanted.key && modeKeysOf(settings)[wanted.field] === wanted.combo) {
      shell.toast({
        message: t("settings.hotkey.modes.recordedSecondKey", {
          key: soloKeyLabel(wanted.key, identity?.platform, t),
          second: t(`settings.hotkey.modes.combo.${wanted.combo}`),
        }),
        duration: 5000,
      });
    }
  }, [settings, lastEvent, shell, t, identity?.platform]);
  const secondKey = (field: SecondField) => (key: SoloKey, combo: SoloCombo) => {
    if (key !== settings.solo_key) return false;
    const wanted = { field, key, combo, before: settings };
    pending.current = wanted;
    void backend
      .invoke("settings_set_mode_keys", { ...modeKeysOf(settings), [field]: combo })
      .catch(() => {
        if (pending.current === wanted) pending.current = undefined;
      });
    return true;
  };
  const saveTranslateSelection = useCallback(
    (translateSelectionHotkey: string | null) => {
      void backend.invoke("settings_set_mode_keys", {
        ...modeKeysOf(settings),
        translateSelectionHotkey,
      });
    },
    [backend, settings],
  );
  const recorders: Record<ShortcutId, ChordRecorder> = {
    dictation: useChordRecorder({ onCommit: saveDictation, onReject: reject }),
    edit: useChordRecorder({ onCommit: saveEdit, onReject: reject }),
    copyLast: useChordRecorder({ onCommit: saveCopyLast, onReject: reject }),
    learn: useChordRecorder({ onCommit: saveLearn, onReject: reject }),
    home: useChordRecorder({ onCommit: saveHome, onReject: reject }),
    translate: useChordRecorder({
      onCommit: saveTranslate,
      onReject: reject,
      onSecondKey: secondKey("translateCombo"),
    }),
    ask: useChordRecorder({
      onCommit: saveAsk,
      onReject: reject,
      onSecondKey: secondKey("askCombo"),
    }),
    translateSelection: useChordRecorder({
      onCommit: saveTranslateSelection,
      onReject: reject,
      onSecondKey: secondKey("translateSelectionCombo"),
    }),
  };
  const shortcut = (
    id: ShortcutId,
    chord: string | null,
    registered: string | null | undefined,
    error: string | null | undefined,
    save: (chord: string | null) => void,
  ): Shortcut => {
    const recorder = recorders[id];
    return {
      chord,
      registered: chord !== null && registered === chord,
      error: error ?? undefined,
      recording: recorder.recording,
      preview: recorder.preview,
      start: () => {
        pending.current = undefined;
        for (const [other, open] of Object.entries(recorders)) if (other !== id) open.cancel();
        recorder.start();
      },
      cancel: recorder.cancel,
      save: (next) => {
        recorder.cancel();
        save(next);
      },
    };
  };
  return {
    dictation: shortcut(
      "dictation",
      settings.hotkey,
      status.registered,
      status.error,
      saveDictation,
    ),
    edit: shortcut(
      "edit",
      settings.edit_hotkey,
      status.edit_registered,
      status.edit_error,
      saveEdit,
    ),
    copyLast: shortcut(
      "copyLast",
      settings.copy_last_hotkey ?? null,
      status.copy_last_registered,
      status.copy_last_error,
      saveCopyLast,
    ),
    learn: shortcut(
      "learn",
      settings.learn_hotkey ?? null,
      status.learn_registered,
      status.learn_error,
      saveLearn,
    ),
    home: shortcut(
      "home",
      settings.home_hotkey ?? null,
      status.home_registered,
      status.home_error,
      saveHome,
    ),
    translate: shortcut(
      "translate",
      settings.translate_hotkey ?? null,
      status.translate_registered,
      status.translate_error,
      saveTranslate,
    ),
    ask: shortcut(
      "ask",
      settings.ask_hotkey ?? null,
      status.ask_registered,
      status.ask_error,
      saveAsk,
    ),
    translateSelection: shortcut(
      "translateSelection",
      settings.translate_selection_hotkey ?? null,
      status.translate_selection_registered,
      status.translate_selection_error,
      saveTranslateSelection,
    ),
  };
}

/** Both the overview and the recorder report the shell's registration, not just a saved key. */
export function ShortcutKeys({
  keys,
  failed,
  active,
  testId,
}: {
  keys: string | readonly string[];
  failed: boolean;
  active: boolean;
  testId?: string;
}) {
  const { t } = useI18n();
  return (
    <span className="inline-flex max-w-full flex-wrap items-center gap-x-3 gap-y-1.5">
      <Keycaps keys={keys} plus className="flex-wrap" />
      <span className="text-aux text-fg-subtle" data-testid={testId}>
        <LampText size="sm" tone={failed ? "danger" : active ? "ok" : "idle"}>
          {t(
            failed
              ? "settings.hotkey.savedFailed"
              : active
                ? "settings.hotkey.savedOk"
                : "settings.hotkey.savedWaiting",
          )}
        </LampText>
      </span>
    </span>
  );
}

export interface ShortcutRowProps {
  shortcut: Shortcut;
  anchor: string;
  label: string;
  help: string;
  /** What it needs before it does anything. */
  note?: string;
  /** `edit-hotkey` marks `edit-hotkey-recorder` and `edit-hotkey-status`. */
  testId: string;
  icon?: IconName;
  /** Shown while neither way is set. */
  none?: string;
  /** The record button: its words, and its name where those are another row's too. */
  record: { text: string; label?: string };
  cancelLabel?: string;
  /** 恢复默认, 关闭 / 启用 or 清除. */
  second?: { text: string; label?: string; onClick: () => void };
}

/** A shortcut's row: the chord and whether it works, 录制 and the second button; why it does not
 *  work under it, with a way to change it. */
export function ShortcutRow({
  shortcut,
  anchor,
  label,
  help,
  note,
  testId,
  icon,
  none,
  record,
  cancelLabel,
  second,
}: ShortcutRowProps) {
  const { t } = useI18n();
  const { chord, recording } = shortcut;
  return (
    <>
      <StatusRow
        label={label}
        help={help}
        note={note}
        anchor={anchor}
        icon={icon}
        className={shortcut.error === undefined ? "" : "border-b-0"}>
        <div
          className={`flex min-h-11 max-w-full flex-wrap items-center justify-end gap-x-3 gap-y-1.5 rounded-inner bg-surface px-3 py-1.5 ${recording ? "border-2 border-primary" : "hairline"}`}
          data-testid={`${testId}-recorder`}
          data-recording={recording ? "true" : "false"}>
          {recording ? (
            shortcut.preview ? (
              <Keycaps keys={shortcut.preview} />
            ) : (
              <LampText tone="accent" pulse>
                {t("settings.hotkey.recording")}
              </LampText>
            )
          ) : chord === null ? (
            <span className="text-aux text-fg-subtle" data-testid={`${testId}-status`}>
              {none}
            </span>
          ) : (
            <ShortcutKeys
              keys={chord}
              failed={shortcut.error !== undefined}
              active={shortcut.registered}
              testId={`${testId}-status`}
            />
          )}
          <span className="flex shrink-0 items-center gap-3">
            <Button
              size="sm"
              variant={recording ? "soft" : "outline"}
              className="shrink-0"
              aria-label={recording ? cancelLabel : record.label}
              onClick={recording ? shortcut.cancel : shortcut.start}>
              {recording ? t("settings.hotkey.cancelRecording") : record.text}
            </Button>
            {second !== undefined && (
              <Button
                size="sm"
                variant="ghost"
                className="shrink-0"
                aria-label={second.label}
                onClick={second.onClick}>
                {second.text}
              </Button>
            )}
          </span>
        </div>
      </StatusRow>
      {shortcut.error !== undefined && (
        <Banner
          tone="danger"
          marker="bar"
          actions={
            <Button size="sm" onClick={shortcut.start}>
              {t("settings.hotkey.change")}
            </Button>
          }>
          {shortcut.error}
        </Banner>
      )}
    </>
  );
}

/** 当前状态: the platform, how the shell listens for the shortcut and whether it does — from the
 *  shell's `hotkey` status, never a fixture. */
export function ShortcutStatus() {
  const { t, locale } = useI18n();
  const { hotkey: status, identity, settings } = useUiState();
  const registered = status.registered === settings.hotkey;
  const platformText = identity ? platformLabel(identity.platform, locale) : "—";
  const method = status.backend.length > 0 ? hotkeyMethodText(status.backend) : undefined;
  return (
    <SettingsSection title={t("settings.hotkey.backendTitle")}>
      <div
        className="flex flex-wrap items-center gap-x-8 gap-y-2 rounded-inner bg-surface p-3 text-aux hairline"
        data-testid="hotkey-backend">
        <span>
          <span className="text-fg-subtle">{t("settings.hotkey.platform")} </span>
          <span className="mono text-fg">{platformText}</span>
        </span>
        {/* The method row only when it says more than the platform: the Linux session. */}
        {method !== platformText && (
          <span>
            <span className="text-fg-subtle">{t("settings.hotkey.backend")} </span>
            <span className="mono text-fg">{method ?? t("settings.hotkey.notReported")}</span>
          </span>
        )}
        <span className="flex items-center gap-2">
          <span className="text-fg-subtle">{t("settings.hotkey.registration")}</span>
          <LampText
            tone={status.error ? "danger" : registered ? "ok" : "idle"}
            pulse={status.pressed}
            size="sm">
            {status.error
              ? t("settings.hotkey.regFailed")
              : registered
                ? status.pressed
                  ? t("settings.hotkey.regPressed")
                  : t("settings.hotkey.regOk")
                : t("settings.hotkey.regWaiting")}
          </LampText>
        </span>
      </div>
    </SettingsSection>
  );
}

type ActivationSettings = Pick<Settings, "activation" | "hold_threshold_ms" | "extra_recording_ms">;

/** The activation mode with its two timings (docs/dictation.md §13), written as one
 *  `settings_set_activation` whenever any of the three changes. */
export function useActivation(): [
  ActivationSettings,
  (patch: Partial<ActivationSettings>) => void,
] {
  const { backend } = useBackend();
  const { activation, hold_threshold_ms, extra_recording_ms } = useUiState().settings;
  const current: ActivationSettings = { activation, hold_threshold_ms, extra_recording_ms };
  return [
    current,
    (patch) => {
      const next = { ...current, ...patch };
      void backend.invoke("settings_set_activation", {
        activation: next.activation,
        holdThresholdMs: next.hold_threshold_ms,
        extraRecordingMs: next.extra_recording_ms,
      });
    },
  ];
}

/** 录音方式: hold, toggle or both, as three cards. */
export function ActivationCards() {
  const { t, locale } = useI18n();
  const state = useUiState();
  const talk = takeKeys(state, t).talk ?? [state.settings.hotkey];
  const other = otherTalkKeys(state, t);
  const [{ activation }, setActivation] = useActivation();
  return (
    <SettingsSection
      title={t("settings.hotkey.activation")}
      description={t("settings.hotkey.activationHelp")}
      anchor="activation"
      data-testid="activation">
      {/* Three cards: 240 px keeps a fourth, empty column from narrowing them (their longest
          name is 「按一下开始，再按一下结束」). */}
      <CardGrid min={240} role="listbox" aria-label={t("settings.hotkey.activation")}>
        {ACTIVATIONS.map((mode) => (
          <OptionCard
            key={mode}
            icon={ACTIVATION_ICONS[mode]}
            title={activationLabel(mode, locale)}
            aria-label={activationLabel(mode, locale)}
            selected={activation === mode}
            onSelect={() => {
              if (activation !== mode) setActivation({ activation: mode });
            }}>
            <p className="text-aux leading-normal text-fg-muted">
              {activationDescription(mode, locale)}
            </p>
          </OptionCard>
        ))}
      </CardGrid>
      <div
        className="flex flex-wrap gap-x-3 text-caption text-fg-subtle"
        data-testid="activation-hint">
        {activationHint(activation, talk.join("+"), locale)}
        {other !== undefined && (
          <span>{t("settings.hotkey.otherKeys", { hotkey: other.join(" ") })}</span>
        )}
      </div>
    </SettingsSection>
  );
}

/** The rows of the two timings: 短按判定阈值 (hold-or-toggle only) and 停止后继续录音. */
export function ActivationTimings() {
  const { t } = useI18n();
  const [activation, setActivation] = useActivation();
  return (
    <>
      <StatusRow
        icon="clock"
        label={t("settings.hotkey.extraRecording")}
        help={t("settings.hotkey.extraRecordingHelp")}
        anchor="extra_recording"
        note={activation.extra_recording_ms === 0 ? t("settings.hotkey.immediateStop") : undefined}>
        <MsField
          label={t("settings.hotkey.extraRecording")}
          unit={t("settings.hotkey.ms")}
          value={activation.extra_recording_ms}
          range={EXTRA_RECORDING_RANGE}
          testId="extra-recording"
          onCommit={(extra_recording_ms) => {
            setActivation({ extra_recording_ms });
          }}
        />
      </StatusRow>
      {activation.activation === "hold_or_toggle" && (
        <StatusRow
          icon="clock"
          label={t("settings.hotkey.holdThreshold")}
          help={t("settings.hotkey.holdThresholdHelp")}
          anchor="hold_threshold">
          <MsField
            label={t("settings.hotkey.holdThreshold")}
            unit={t("settings.hotkey.ms")}
            value={activation.hold_threshold_ms}
            range={HOLD_THRESHOLD_RANGE}
            testId="hold-threshold"
            onCommit={(hold_threshold_ms) => {
              setActivation({ hold_threshold_ms });
            }}
          />
        </StatusRow>
      )}
    </>
  );
}

interface MsFieldProps {
  label: string;
  unit: string;
  value: number;
  range: { min: number; max: number };
  testId: string;
  onCommit: (value: number) => void;
}

/** A millisecond field on the 50 ms grid: the draft is local while typing and is snapped into the
 *  range and written once on blur / Enter, so a half-typed number never reaches the core. */
function MsField({ label, unit, value, range, testId, onCommit }: MsFieldProps) {
  const [draft, setDraft] = useState<string | undefined>(undefined);
  const commit = () => {
    if (draft === undefined) return;
    const next = clampActivationMs(draft, range, value);
    setDraft(undefined);
    if (next !== value) onCommit(next);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key !== "Enter") return;
    e.preventDefault();
    commit();
  };
  return (
    <div className="flex items-center gap-2">
      <Input
        type="number"
        inputMode="numeric"
        mono
        size="sm"
        className="w-24"
        aria-label={label}
        data-testid={testId}
        min={range.min}
        max={range.max}
        step={ACTIVATION_STEP_MS}
        value={draft ?? String(value)}
        onChange={(e) => {
          setDraft(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={onKeyDown}
      />
      <span className="text-aux text-fg-muted">{unit}</span>
    </div>
  );
}
