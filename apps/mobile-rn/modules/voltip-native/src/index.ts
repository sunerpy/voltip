// The Kotlin module `VoltipNative` (android/src/main/java/dev/voltip/rn/VoltipNativeModule.kt):
// the Rust shell's two calls and its two event streams, the system's accent colour, the navigation
// bar's button contrast, the floating bubble's state and options, and saving the official account's
// QR code.
import { requireNativeModule } from "expo";

export type VoltipNativeEvents = {
  /** The bubble's status changed. Read it through bubbleStatus. */
  onBubbleChanged: () => void;
  /** One `UiEvent` as JSON (`voltip://event`). */
  onEvent: (event: { json: string }) => void;
  /** One frame of a stream (the level meter's `onFrame`) as JSON. */
  onChannel: (event: { id: number; json: string }) => void;
};

export interface VoltipNativeModule {
  /** Start the shell once per process: `null`, or why it could not start. */
  start(): Promise<string | null>;
  /** Run `command` with `args` (a JSON object, or `null`): the answer as JSON text. */
  invoke(command: string, args: string): Promise<string>;
  /** The wallpaper's colour the system themes itself with (`#rrggbb`), `null` before Android 12. */
  systemAccent(): string | null;
  /** Dark navigation bar buttons for a light theme (`true`), light ones for a dark theme, in the
   *  activity's window and the windows over it (Android 10+). */
  setNavigationBarButtons(light: boolean): Promise<void>;
  /** The floating bubble's state (`BubbleService`): `BubbleStatus` (src/backend/bubble.tsx) as JSON. */
  bubbleStatus(): Promise<string>;
  /** Save the bubble's options (`BubbleConfig` as JSON) and show or hide it: its state after, as
   *  `bubbleStatus` answers. */
  bubbleConfigure(config: string): Promise<string>;
  /** Open the system's 显示在其他应用上层 page for the app. */
  bubbleOpenOverlaySettings(): Promise<void>;
  /** Open the system's Accessibility settings (手势粘贴's service). */
  bubbleOpenAccessibilitySettings(): Promise<void>;
  /** Open the app's App info page (where Android 13+ allows restricted settings). */
  bubbleOpenAppSettings(): Promise<void>;
  /** Open the system's notification settings for the app (a permission refused for good, or
   *  notifications switched off before Android 13). */
  bubbleOpenNotificationSettings(): Promise<void>;
  /** Save the official account's QR code (the module's own copy): into the gallery on Android 10+
   *  (`"saved"`), through the share sheet before it (`"shared"`). */
  saveWechatQr(): Promise<string>;
  addListener<E extends keyof VoltipNativeEvents>(
    event: E,
    listener: VoltipNativeEvents[E],
  ): { remove(): void };
}

export function loadVoltipNative(): VoltipNativeModule {
  return requireNativeModule<VoltipNativeModule>("VoltipNative");
}
