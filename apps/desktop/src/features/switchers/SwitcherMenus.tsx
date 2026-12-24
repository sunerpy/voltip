import {
  type AudioDevice,
  type ServiceKind,
  enginePatch,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  providerPatch,
  recordingSourceLabel,
} from "@voltip/shared";
import { Icon, Menu, useBackend, useI18n, useUiState } from "@voltip/ui";
import { type ReactNode, useCallback, useEffect, useState } from "react";
import { AI_ROUTE, SPEECH_ROUTE, useRouter } from "../../app/router";
import { engineReadout, shortModel } from "../../shell/page-meta";
import {
  microphoneReadoutValue,
  shortMicrophoneName,
  useMicrophoneReadout,
} from "../audio/mic-store";
import { useRecordingSource, useTakeSource } from "../audio/RecordingSource";
import {
  engineSettingsFor,
  microphoneMenuSections,
  parseChoice,
  polishMenuSections,
  speechMenuSections,
} from "./switchers";

export interface SwitcherMenuProps {
  /** What the button shows. */
  trigger: ReactNode;
  triggerClassName?: string;
  /** Classes of the menu's wrapper. */
  className?: string;
  align?: "start" | "end";
  "data-testid"?: string;
}

/** Puts the model a row of the menus stands for to work, for recognition or for the AI polish. */
export function useModelChoice(kind: ServiceKind): (id: string) => void {
  const { backend } = useBackend();
  const state = useUiState();
  return (id) => {
    const choice = parseChoice(id);
    const saved = state.settings.engines;
    const next = choice && engineSettingsFor(saved, kind, choice, state.engines);
    if (next === undefined) return;
    const provider = kind === "asr" ? next.asr_provider : next.llm_provider;
    void backend.invoke("settings_patch_engines", {
      patch: { ...enginePatch(saved, next), ...providerPatch(kind, provider) },
    });
  };
}

/** The 语音模型 menu: the cloud providers' models and the installed local models, picked in place;
 *  管理语音模型… opens the page. */
export function SpeechModelMenu({ "data-testid": testId, ...button }: SwitcherMenuProps) {
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const { navigate } = useRouter();
  const choose = useModelChoice("asr");
  const readout = engineReadout(state.engines, i18n);
  return (
    <Menu
      {...button}
      label={t("switchers.speech.label")}
      triggerLabel={t("switchers.speech.trigger", { name: readout.value })}
      title={readout.title}
      sections={speechMenuSections(state.engines, state.models, t, locale)}
      data-testid={testId}
      onSelect={(id) => {
        if (parseChoice(id)?.kind === "manage") navigate(SPEECH_ROUTE);
        else choose(id);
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

/** The AI 润色模型 menu: the LLM providers' models, picked in place; 管理润色与问答模型… opens the page. */
export function PolishModelMenu({
  "data-testid": testId,
  ...button
}: Omit<SwitcherMenuProps, "trigger">) {
  const { t } = useI18n();
  const state = useUiState();
  const { navigate } = useRouter();
  const choose = useModelChoice("llm");
  const name = usePolishModelName();
  return (
    <Menu
      {...button}
      trigger={
        <>
          <span className="truncate">{name}</span>
          <Icon name="chevronDown" size={10} className="shrink-0 opacity-70" />
        </>
      }
      label={t("switchers.polish.label")}
      triggerLabel={t("switchers.polish.trigger", { name })}
      title={state.engines.refine_model || name}
      sections={polishMenuSections(state.engines, t)}
      data-testid={testId}
      onSelect={(id) => {
        if (parseChoice(id)?.kind === "manage") navigate(AI_ROUTE);
        else choose(id);
      }}
    />
  );
}

/** The input device a take records from, by its short name: the chosen one, else the system default;
 *  the metered device (or why there is none) until the list has answered, or while the chosen one is
 *  not connected. */
function useMicrophoneName(devices: readonly AudioDevice[]): string {
  const { t } = useI18n();
  const chosen = useUiState().settings.microphone ?? null;
  const metered = useMicrophoneReadout();
  const device = devices.find((d) => (chosen === null ? d.is_default : d.id === chosen));
  return device !== undefined
    ? shortMicrophoneName(device.name)
    : microphoneReadoutValue(metered, t);
}

/** The 录音来源 menu: what a take records, then the input devices, both read again each time it opens
 *  (a USB microphone may have just been plugged in); 录音来源设置… opens the settings group. Where a
 *  microphone is part of the take, the button's name and tooltip say which. */
export function RecordingSourceMenu({ "data-testid": testId, ...button }: SwitcherMenuProps) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const chosen = useUiState().settings.microphone ?? null;
  const state = useRecordingSource();
  const { source, busy } = useTakeSource();
  const [devices, setDevices] = useState<readonly AudioDevice[]>([]);
  const load = useCallback(() => {
    backend
      .audioDevices()
      .then(setDevices)
      .catch(() => {
        setDevices([]);
      });
  }, [backend]);
  useEffect(load, [load]);
  const device = useMicrophoneName(devices);
  const name = recordingSourceLabel(source, locale);
  const label =
    source === "system"
      ? t("switchers.source.trigger", { name })
      : t("switchers.source.triggerDevice", { name, device });
  const choice = {
    current: source,
    available: state.outputs !== undefined && state.unavailable === undefined,
    reason: state.unavailable,
    busy,
  };
  return (
    <Menu
      {...button}
      label={t("switchers.source.label")}
      triggerLabel={label}
      title={label}
      sections={microphoneMenuSections(devices, chosen, t, choice, locale)}
      onOpen={() => {
        load();
        state.reload();
      }}
      data-testid={testId}
      onSelect={(id) => {
        const picked = parseChoice(id);
        if (picked?.kind === "manage")
          navigate({ name: "settings", section: "speak", anchor: "source" });
        if (picked?.kind === "source" && picked.source !== source) state.setSource(picked.source);
        if (picked?.kind === "microphone" && picked.device !== chosen)
          void backend.invoke("settings_set_microphone", { device: picked.device });
      }}
    />
  );
}
