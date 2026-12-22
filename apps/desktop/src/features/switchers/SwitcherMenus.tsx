import {
  type AudioDevice,
  enginePatch,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  providerPatch,
} from "@voltip/shared";
import { Icon, Lamp, type LampTone, Menu, useBackend, useI18n, useUiState } from "@voltip/ui";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { AI_ROUTE, SPEECH_ROUTE, useRouter } from "../../app/router";
import { engineReadout, shortModel } from "../../shell/page-meta";
import {
  microphoneReadoutValue,
  shortMicrophoneName,
  useMicrophoneReadout,
} from "../audio/mic-store";
import { useRecordingSource } from "../audio/RecordingSource";
import {
  engineSettingsFor,
  microphoneMenuSections,
  parseChoice,
  polishMenuSections,
  speechMenuSections,
} from "./switchers";

export interface SwitcherMenuProps {
  /** What the button shows; each menu has a title-bar default (the compact mono readout). */
  trigger?: ReactNode;
  triggerClassName?: string;
  /** Classes of the menu's wrapper (hidden below a breakpoint in the title bar's polish chip). */
  className?: string;
  align?: "start" | "end";
  title?: string;
  "data-testid"?: string;
}

/** The title bar's readout look, as a button: small mono text, muted until hovered. */
export const BAR_TRIGGER =
  "inline-flex h-6 min-w-0 max-w-[220px] items-center gap-1.5 rounded-control px-1.5 text-fg-muted transition-colors hover:bg-inset hover:text-fg";

/** A readout's value with its lamp, tag and the menu chevron. */
export function ReadoutTrigger({
  value,
  lamp,
  badge,
  badgeTestId,
}: {
  value: string;
  lamp?: LampTone;
  badge?: string;
  badgeTestId?: string;
}) {
  return (
    <>
      {lamp !== undefined && <Lamp tone={lamp} size={6} />}
      <span className="truncate">{value}</span>
      {badge !== undefined && (
        <span
          data-testid={badgeTestId}
          className="shrink-0 rounded-6 bg-inset px-1 text-caption leading-normal text-fg-muted">
          {badge}
        </span>
      )}
      <Icon name="chevronDown" size={10} className="shrink-0 opacity-70" />
    </>
  );
}

/** The 语音模型 menu (user request 2026-09-30): the cloud providers' models and the installed
 *  local models, picked in place; 管理语音模型… opens the page. */
export function SpeechModelMenu({
  trigger,
  triggerClassName,
  className,
  align,
  title,
  "data-testid": testId,
}: SwitcherMenuProps) {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const { navigate } = useRouter();
  const readout = engineReadout(state.engines, i18n);
  return (
    <Menu
      trigger={
        trigger ?? (
          <ReadoutTrigger
            value={readout.value}
            lamp={readout.lamp}
            badge={readout.badge}
            badgeTestId="title-bar-readout-badge"
          />
        )
      }
      label={t("switchers.speech.label")}
      triggerLabel={t("switchers.speech.trigger", { name: readout.value })}
      title={title ?? readout.title}
      sections={speechMenuSections(state.engines, state.models, t, locale)}
      align={align}
      className={className}
      triggerClassName={triggerClassName ?? BAR_TRIGGER}
      data-testid={testId}
      onSelect={(id) => {
        const choice = parseChoice(id);
        if (choice?.kind === "manage") {
          navigate(SPEECH_ROUTE);
          return;
        }
        const saved = state.settings.engines;
        const next = choice && engineSettingsFor(saved, "asr", choice, state.engines);
        if (next !== undefined)
          void backend.invoke("settings_patch_engines", {
            patch: { ...enginePatch(saved, next), ...providerPatch("asr", next.asr_provider) },
          });
      }}
    />
  );
}

/** The model the clean-up runs on, short (`qwen3.8-27b`), or without one what the polish does now
 *  (「已关闭」, 「待配置」; docs/dictation.md §3.19). */
export function usePolishModelName(): string {
  const i18n = useI18n();
  const state = useUiState();
  const { refine_model: model } = state.engines;
  if (model.length > 0) return shortModel(model);
  const status = polishStatus(state);
  return polishNeedsSetup(status) ? i18n.t("polish.unset") : polishStatusText(status, i18n).label;
}

/** The AI 润色模型 menu: the LLM providers' models, picked in place; 管理 AI 模型… opens the page. */
export function PolishModelMenu({
  trigger,
  triggerClassName,
  className,
  align,
  title,
  "data-testid": testId,
}: SwitcherMenuProps) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const state = useUiState();
  const { navigate } = useRouter();
  const name = usePolishModelName();
  return (
    <Menu
      trigger={trigger ?? <ReadoutTrigger value={name} />}
      label={t("switchers.polish.label")}
      triggerLabel={t("switchers.polish.trigger", { name })}
      title={title ?? (state.engines.refine_model || name)}
      sections={polishMenuSections(state.engines, t)}
      align={align}
      className={className}
      triggerClassName={triggerClassName ?? BAR_TRIGGER}
      data-testid={testId}
      onSelect={(id) => {
        const choice = parseChoice(id);
        if (choice?.kind === "manage") {
          navigate(AI_ROUTE);
          return;
        }
        const saved = state.settings.engines;
        const next = choice && engineSettingsFor(saved, "llm", choice, state.engines);
        if (next !== undefined)
          void backend.invoke("settings_patch_engines", {
            patch: { ...enginePatch(saved, next), ...providerPatch("llm", next.llm_provider) },
          });
      }}
    />
  );
}

export interface MicrophoneMenuProps extends SwitcherMenuProps {
  /** Also offer what a take records (the title bar; the home card has its own switch). */
  withSource?: boolean;
}

/** The input device a take records from: the chosen one, else the system default; none until the
 *  list has answered, or while the chosen one is not connected. */
function recordingDevice(
  devices: readonly AudioDevice[],
  chosen: string | null,
): AudioDevice | undefined {
  return chosen === null ? devices.find((d) => d.is_default) : devices.find((d) => d.id === chosen);
}

/** That device by its short name; the metered device (or why there is none) until the list has
 *  answered. */
export function useMicrophoneName(devices: readonly AudioDevice[]): string {
  const { t } = useI18n();
  const chosen = useUiState().settings.microphone ?? null;
  const metered = useMicrophoneReadout();
  const device = recordingDevice(devices, chosen);
  return device !== undefined
    ? shortMicrophoneName(device.name)
    : microphoneReadoutValue(metered, t);
}

/** The 麦克风 menu: the input devices, read again each time it opens (a USB microphone may have
 *  just been plugged in), the system default first; 录音来源设置… opens the settings group. */
export function MicrophoneMenu({
  trigger,
  triggerClassName,
  className,
  align,
  title,
  withSource = false,
  "data-testid": testId,
}: MicrophoneMenuProps) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const { navigate } = useRouter();
  const source = useRecordingSource(withSource);
  const [devices, setDevices] = useState<AudioDevice[]>([]);
  const load = useCallback(() => {
    backend
      .audioDevices()
      .then(setDevices)
      .catch(() => {
        setDevices([]);
      });
  }, [backend]);
  useEffect(load, [load]);
  const chosen = state.settings.microphone ?? null;
  const name = useMicrophoneName(devices);
  return (
    <Menu
      trigger={trigger ?? <ReadoutTrigger value={name} />}
      label={t("switchers.microphone.label")}
      triggerLabel={t("switchers.microphone.trigger", { name })}
      // The whole name on hover: the short one can still be cut where the title bar is tight.
      title={title ?? recordingDevice(devices, chosen)?.name ?? name}
      sections={microphoneMenuSections(
        devices,
        chosen,
        t,
        withSource
          ? {
              current: source.recording.source,
              available: source.outputs !== undefined && source.unavailable === undefined,
            }
          : undefined,
        locale,
      )}
      align={align}
      className={className}
      onOpen={load}
      triggerClassName={triggerClassName ?? BAR_TRIGGER}
      data-testid={testId}
      onSelect={(id) => {
        const choice = parseChoice(id);
        if (choice?.kind === "manage") {
          navigate({ name: "settings", section: "speak", anchor: "source" });
          return;
        }
        if (choice?.kind === "source" && choice.source !== source.recording.source)
          source.setSource(choice.source);
        if (choice?.kind === "microphone" && choice.device !== chosen)
          void backend.invoke("settings_set_microphone", { device: choice.device });
      }}
    />
  );
}
