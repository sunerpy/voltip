// The floating bubble's native side as the screens reach it (docs/mobile-rn.md §11; the Kotlin
// `BubbleService` of modules/voltip-native): its permissions and state, switching it on and off,
// and its options. The app hands in the real one (Root.tsx), tests a fake; without one 设置 shows no
// 悬浮球. The bubble's own texts come from the dictionaries like every other (AGENTS.md): the app
// hands them over with its options, and the service keeps the last ones it was given.
import { useFocusEffect } from "@react-navigation/native";
import type { TFunction } from "@voltip/shared";
import { type ReactNode, createContext, useCallback, useContext, useEffect, useState } from "react";

import { useI18n } from "./i18n";

/** Hold to talk, or tap to start and tap again to finish. */
export type BubbleMode = "hold" | "tap";

/** 空闲时自动收起 after this many seconds; 0 is off (the default). */
export type AutoStowSeconds = 0 | 5 | 10 | 30;
export const AUTO_STOW_CHOICES: readonly AutoStowSeconds[] = [0, 5, 10, 30];

/** What the bubble needs from Android, each granted or not. */
export interface BubblePermissions {
  microphone: boolean;
  /** 显示在其他应用上层 (`SYSTEM_ALERT_WINDOW`). */
  overlay: boolean;
  /** Android 13+ asks for it; granted before that. */
  notifications: boolean;
}

/** Only this category crosses the bridge: no transcript, app, window or target identity. */
export const PASTE_RESULTS = [
  "copied",
  "limited",
  "unavailable",
  "noWindows",
  "noWindow",
  "imeFocus",
  "systemFocus",
  "otherDisplay",
  "noActiveInput",
  "unconfirmedOwner",
  "noInput",
  "windowMismatch",
  "noField",
  "focusChanged",
  "declined",
  "requested",
] as const;

export interface BubbleStatus {
  lastPasteResult?: (typeof PASTE_RESULTS)[number];
  /** A process-local report for the take requested in Feedback. Never saved. */
  pasteDebugEnabled: boolean;
  pasteDebugLog?: string;
  /** The user switched it on: it comes back when the app starts. */
  enabled: boolean;
  /** Its service runs now (the bubble shows). */
  running: boolean;
  permissions: BubblePermissions;
  mode: BubbleMode;
  /** The result shows beside the bubble once copied. */
  showResult: boolean;
  /** The result's card has 不复制 too (off unless asked for, 2026-10-28). */
  showDiscard: boolean;
  /** 手势粘贴: the user agreed and switched it on (docs/dictation.md §20.12). */
  pasteEnabled: boolean;
  /** 直接粘贴: finishing a take pastes without the inward swipe (off by default). */
  directPasteEnabled: boolean;
  /** Agreed to the disclosure covering both the swipe and recording-start lookups. */
  pasteDisclosureAccepted: boolean;
  /** 手势粘贴's accessibility service is enabled in the system and connected. */
  accessibilityEnabled: boolean;
  /** The service name in Android's settings follows the system, even with an app override. */
  accessibilityLabel: string;
  autoStowSeconds: AutoStowSeconds;
}

/** The feedback form can close while the start call is still queued in Expo.
 * Order only these ephemeral writes, including across two visits to Feedback. */
export function queuePasteRecording<T>(write: (enabled: boolean) => Promise<T>) {
  let last = Promise.resolve();
  return (enabled: boolean) => {
    const next = last.then(async () => {
      try {
        return await write(enabled);
      } catch (error) {
        // Clearing local state is idempotent. Never retry arming or submission.
        if (enabled) throw error;
        return write(false);
      }
    });
    last = next.then(
      () => undefined,
      () => undefined,
    );
    return next;
  };
}

/** The texts the bubble and its notification show (`mobile.bubble.native`). */
export type BubbleStrings = Record<BubbleStringKey, string>;

export const BUBBLE_STRING_KEYS = [
  "channel",
  "title",
  "bodyHold",
  "bodyTap",
  "close",
  "label",
  "recordingHold",
  "recordingHoldPaste",
  "recordingHoldDirectPaste",
  "recordingHoldBothPaste",
  "recordingTap",
  "releaseCancel",
  "cancel",
  "processing",
  "refining",
  "copied",
  "again",
  "discard",
  "noSpeech",
  "failed",
  "quota",
  "holdHint",
  "microphone",
  "expand",
  "stow",
  "releasePaste",
  "pasted",
  "pasteNoWindows",
  "pasteNoWindow",
  "pasteImeFocus",
  "pasteSystemFocus",
  "pasteOtherDisplay",
  "pasteNoActiveInput",
  "pasteUnconfirmedOwner",
  "pasteNoInput",
  "pasteWindowMismatch",
  "pasteNoField",
  "pasteFallback",
] as const;
export type BubbleStringKey = (typeof BUBBLE_STRING_KEYS)[number];

/** Only changed options cross the bridge. A language refresh sends just the texts. */
export interface BubbleConfig {
  enabled?: boolean;
  mode?: BubbleMode;
  showResult?: boolean;
  showDiscard?: boolean;
  pasteEnabled?: boolean;
  directPasteEnabled?: boolean;
  /** Only sent by the disclosure's confirmation button, never by language or startup sync. */
  acceptPasteDisclosure?: true;
  autoStowSeconds?: AutoStowSeconds;
  strings: BubbleStrings;
}

export interface BubbleControl {
  status(): Promise<BubbleStatus>;
  /** Re-read status when a take completes or the last result is cleared. */
  onChange(listener: () => void): { remove(): void };
  /** Save the options and show or hide the bubble: it shows once enabled with every permission
   *  granted. The answer is the state after. */
  configure(config: BubbleConfig): Promise<BubbleStatus>;
  /** A one-shot, in-memory capture owned only by the open feedback form. */
  recordPaste(enabled: boolean): Promise<BubbleStatus>;
  /** Ask for the microphone (the system dialog, or the app's settings once it was refused for
   *  good): `true` once granted. */
  requestMicrophone(): Promise<boolean>;
  /** Ask for notifications the same way. */
  requestNotifications(): Promise<boolean>;
  /** Open the system's 显示在其他应用上层 page for Voltip. */
  openOverlaySettings(): Promise<void>;
  /** Open the system's Accessibility settings (手势粘贴's service). */
  openAccessibilitySettings(): Promise<void>;
  /** Open Voltip's App info page, where Android 13+ allows the restricted settings of an app
   *  installed from outside an app store. */
  openAppSettings(): Promise<void>;
}

/** The bubble's texts in the app's language; `{message}` stays for the bubble to fill in. */
export function bubbleStrings(t: TFunction): BubbleStrings {
  const s = (key: BubbleStringKey) => t(`mobile.bubble.native.${key}`, { message: "{message}" });
  return {
    channel: s("channel"),
    title: s("title"),
    bodyHold: s("bodyHold"),
    bodyTap: s("bodyTap"),
    close: s("close"),
    label: s("label"),
    recordingHold: s("recordingHold"),
    recordingHoldPaste: s("recordingHoldPaste"),
    recordingHoldDirectPaste: s("recordingHoldDirectPaste"),
    recordingHoldBothPaste: s("recordingHoldBothPaste"),
    recordingTap: s("recordingTap"),
    releaseCancel: s("releaseCancel"),
    cancel: s("cancel"),
    processing: s("processing"),
    refining: s("refining"),
    copied: s("copied"),
    again: s("again"),
    discard: s("discard"),
    noSpeech: s("noSpeech"),
    failed: s("failed"),
    quota: s("quota"),
    holdHint: s("holdHint"),
    microphone: s("microphone"),
    expand: s("expand"),
    stow: s("stow"),
    releasePaste: s("releasePaste"),
    pasted: s("pasted"),
    pasteNoWindows: s("pasteNoWindows"),
    pasteNoWindow: s("pasteNoWindow"),
    pasteImeFocus: s("pasteImeFocus"),
    pasteSystemFocus: s("pasteSystemFocus"),
    pasteOtherDisplay: s("pasteOtherDisplay"),
    pasteNoActiveInput: s("pasteNoActiveInput"),
    pasteUnconfirmedOwner: s("pasteUnconfirmedOwner"),
    pasteNoInput: s("pasteNoInput"),
    pasteWindowMismatch: s("pasteWindowMismatch"),
    pasteNoField: s("pasteNoField"),
    pasteFallback: s("pasteFallback"),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flag(record: Record<string, unknown>, key: string): boolean {
  const v = record[key];
  if (typeof v !== "boolean") throw new Error(`bubble status: ${key} is not a boolean`);
  return v;
}

function serviceLabel(value: unknown): string {
  if (typeof value !== "string" || !value.trim())
    throw new Error("bubble status: missing service label");
  return value;
}

/** 空闲时自动收起's seconds; a value the settings page does not offer reads as off, as the native
 *  side reads it (BubblePrefs.autoStowSeconds). */
function autoStowSeconds(value: unknown): AutoStowSeconds {
  return AUTO_STOW_CHOICES.find((choice) => choice === value) ?? 0;
}

// Only the technical fields emitted by Android. Reject a malformed report in full
// without echoing the input or preventing the user from switching debugging off.
const PASTE_DEBUG_KEYS = new Set([
  "api",
  "mode",
  "connected",
  "phase",
  "ms",
  "result",
  "windows",
  "apps",
  "focus",
  "active",
  "cache",
  "global",
  "windowRoot",
  "activeRoot",
  "owner",
  "action",
]);

function debugLog(value: unknown): string | undefined {
  if (typeof value !== "string" || value.length === 0 || value.length > 1024) return undefined;
  for (const field of value.split(/[ \r\n]+/)) {
    const split = field.indexOf("=");
    if (split < 1 || !PASTE_DEBUG_KEYS.has(field.slice(0, split))) return undefined;
    // A dot is only meaningful in a number. Do not accept package names.
    if (!/^(?:[A-Za-z0-9_-]+|[0-9]+\.[0-9]+)$/.test(field.slice(split + 1))) return undefined;
  }
  return value;
}

/** `BubbleStatus` from the native module's JSON; a malformed answer is an error, not a guess. */
export function parseBubbleStatus(json: string): BubbleStatus {
  const value: unknown = JSON.parse(json);
  const permissions = isRecord(value) ? value["permissions"] : undefined;
  if (!isRecord(value) || !isRecord(permissions)) throw new Error("bubble status: not an object");
  const lastPasteResult = PASTE_RESULTS.find((result) => result === value["lastPasteResult"]);
  const enabled = flag(value, "enabled");
  const running = flag(value, "running");
  const pasteDebugEnabled = value["pasteDebugEnabled"] === true;
  const pasteDebugLog =
    enabled && running && pasteDebugEnabled ? debugLog(value["pasteDebugLog"]) : undefined;
  return {
    ...(lastPasteResult === undefined ? {} : { lastPasteResult }),
    pasteDebugEnabled,
    ...(pasteDebugLog === undefined ? {} : { pasteDebugLog }),
    enabled,
    running,
    permissions: {
      microphone: flag(permissions, "microphone"),
      overlay: flag(permissions, "overlay"),
      notifications: flag(permissions, "notifications"),
    },
    mode: value["mode"] === "tap" ? "tap" : "hold",
    showResult: flag(value, "showResult"),
    showDiscard: flag(value, "showDiscard"),
    pasteEnabled: flag(value, "pasteEnabled"),
    directPasteEnabled: flag(value, "directPasteEnabled"),
    pasteDisclosureAccepted: flag(value, "pasteDisclosureAccepted"),
    accessibilityEnabled: flag(value, "accessibilityEnabled"),
    accessibilityLabel: serviceLabel(value["accessibilityLabel"]),
    autoStowSeconds: autoStowSeconds(value["autoStowSeconds"]),
  };
}

/** How many of the permissions are granted. */
export function grantedCount(permissions: BubblePermissions): number {
  return [permissions.microphone, permissions.overlay, permissions.notifications].filter(Boolean)
    .length;
}

const BubbleContext = createContext<BubbleControl | undefined>(undefined);

export function BubbleProvider({
  control,
  children,
}: {
  control: BubbleControl | undefined;
  children: ReactNode;
}) {
  return <BubbleContext.Provider value={control}>{children}</BubbleContext.Provider>;
}

/** The bubble, or `undefined` where there is none. */
export function useBubble(): BubbleControl | undefined {
  return useContext(BubbleContext);
}

/** Whether the bubble shows, read again whenever the page comes into view. */
export function useBubbleRunning(control: BubbleControl | undefined): boolean {
  const [running, setRunning] = useState(false);
  useFocusEffect(
    useCallback(() => {
      if (control === undefined) return;
      let alive = true;
      control.status().then(
        (status) => {
          if (alive) setRunning(status.running);
        },
        () => undefined,
      );
      return () => {
        alive = false;
      };
    }, [control]),
  );
  return running;
}

/** Bring a bubble the user switched on back with the app, in the app's language: the service
 *  starts only from the app in front (Android lets no background start use the microphone). */
export function useBubbleSync() {
  const control = useBubble();
  const { t } = useI18n();
  useEffect(() => {
    if (control === undefined) return;
    let alive = true;
    control
      .status()
      .then((status) => {
        if (!alive || !status.enabled) return undefined;
        return control.configure({ strings: bubbleStrings(t) });
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
    // Again when the language changes (a new `t`): the bubble's texts follow it.
  }, [control, t]);
}
