import {
  type PolishStatus,
  type ServiceUsage,
  isBuiltinPreset,
  languageOptions,
  presetLabel,
  listedPresets,
} from "@voltip/shared";
import {
  Button,
  Icon,
  Select,
  Toggle,
  UsageInline,
  cx,
  useBackend,
  useI18n,
  useServiceUsage,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useEffect, useId, useState } from "react";
import type { AudioDevice } from "@voltip/shared";
import { PRESETS_ROUTE, polishSetupRoute, useRouter } from "../../app/router";
import { livePreviewState, livePreviewStateText } from "../../pages/settings/engines/helpers";
import { MicrophoneStrength } from "../audio/MicrophoneStrength";
import type { RecordingSourceState } from "../audio/RecordingSource";
import { useAudioMeter } from "../audio/useAudioMeter";
import { useChosenMicrophone, useMicrophoneTest } from "../audio/useMicrophoneTest";
import { useModelChoice, usePolishModelName } from "../switchers/SwitcherMenus";
import {
  microphoneMenuSections,
  parseChoice,
  polishMenuSections,
  speechMenuSections,
} from "../switchers/switchers";
import { ChoiceList } from "./ChoiceList";

function Heading({ children, aside }: { children: ReactNode; aside?: ReactNode }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <h4 className="text-aux font-medium text-fg-muted">{children}</h4>
      {aside}
    </div>
  );
}

/** A setting of a panel: its name (and a line about it) at the left, its control at the right. */
function PanelRow({
  label,
  note,
  children,
}: {
  label: string;
  note?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4">
      <span className="flex min-w-0 flex-col">
        <span className="text-control text-fg">{label}</span>
        {note !== undefined && (
          <span className="text-caption leading-normal text-fg-muted">{note}</span>
        )}
      </span>
      <span className="flex max-w-[65%] min-w-0 shrink-0 items-center">{children}</span>
    </div>
  );
}

/** 语音识别: the model, the language spoken, and whether the words show while speaking. */
export function SpeechPanel() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const state = useUiState();
  const { engines } = state;
  const settings = state.settings.engines;
  const usage = useServiceUsage("asr");
  const choose = useModelChoice("asr");
  const metered =
    state.usage.builtin && engines.asr_provider === "builtin" && usage.tone !== "pending";
  // The words come from the service, or from the small model on this computer.
  const live = engines.asr_provider === "local" ? "local_preview" : "provider_preview";
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <Heading>{t("home.services.speechModel")}</Heading>
        <ChoiceList
          label={t("home.services.speechModel")}
          data-testid="home-speech-models"
          sections={speechMenuSections(engines, state.models, t, locale)}
          onSelect={choose}
          note={metered ? <UsageInline usage={usage} barWidth={0} /> : undefined}
        />
      </div>
      <PanelRow label={t("home.services.speechLanguage")}>
        <Select
          size="sm"
          aria-label={t("home.services.speechLanguage")}
          value={settings.language ?? ""}
          options={languageOptions(t)}
          data-endonyms=""
          data-testid="home-speech-language"
          onChange={(language) => {
            void backend.invoke("settings_patch_engines", {
              patch: { language: language === "" ? null : language },
            });
          }}
        />
      </PanelRow>
      <PanelRow
        label={t("home.services.speechLive")}
        note={livePreviewStateText(livePreviewState(settings, engines), t, locale)}>
        <Toggle
          checked={settings[live]}
          ariaLabel={t("home.services.speechLive")}
          onChange={(on) => {
            void backend.invoke("settings_patch_engines", {
              patch: live === "local_preview" ? { local_preview: on } : { provider_preview: on },
            });
          }}
        />
      </PanelRow>
    </>
  );
}

/** The presets as cards, the one in use on the polish's own colour. */
function PresetGrid() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { settings, presets } = useUiState();
  const current = settings.engines.refine_preset;
  const all = [
    ...listedPresets(current).map((id) => ({
      id: id as string,
      about: t(`presets.${id}.description`),
    })),
    ...presets.map(({ id }) => ({ id, about: undefined })),
  ];
  return (
    <div
      role="radiogroup"
      aria-label={t("home.services.polishPreset")}
      data-testid="home-presets"
      className="grid max-h-[17rem] grid-cols-2 gap-2 overflow-y-auto">
      {all.map(({ id, about }) => {
        const on = id === current;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={on}
            onClick={() => {
              if (!on)
                void backend.invoke("settings_patch_engines", { patch: { refine_preset: id } });
            }}
            className={cx(
              "flex min-w-0 flex-col gap-0.5 rounded-control border px-3 py-2 text-left transition-colors",
              on
                ? "border-fn-polish/60 bg-fn-polish-soft"
                : "border-line bg-inner hover:border-border-strong",
            )}>
            <span
              className={cx(
                "flex items-center justify-between gap-2 text-control font-medium",
                on ? "text-fn-polish-text" : "text-fg",
              )}>
              <span className="truncate" {...(isBuiltinPreset(id) ? {} : { "data-user-text": "" })}>
                {presetLabel(id, presets, locale)}
              </span>
              {on && <Icon name="check" size={14} className="shrink-0" />}
            </span>
            {about !== undefined && (
              <span className="line-clamp-2 text-caption leading-normal text-fg-muted">
                {about}
              </span>
            )}
          </button>
        );
      })}
    </div>
  );
}

/** AI 润色: what is missing while nothing can run it; then its model and its preset. */
export function PolishPanel({
  status,
  setup,
  detail,
  privacy,
  usage,
}: {
  status: PolishStatus;
  /** Nothing can run the polish yet. */
  setup: boolean;
  /** What the polish does now, in a sentence. */
  detail: string;
  /** Where the text goes, while it goes anywhere. */
  privacy: string | undefined;
  /** The built-in service's day, while it does the polish. */
  usage: ServiceUsage | undefined;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { engines } = useUiState();
  const choose = useModelChoice("llm");
  const name = usePolishModelName();
  const options = polishMenuSections(engines, t).flatMap((section) =>
    section.items.flatMap((item) =>
      item.kind === "radio"
        ? [{ value: item.id, label: item.label, group: section.label, checked: item.checked }]
        : [],
    ),
  );
  const chosen = options.find((option) => option.checked);
  return (
    <>
      {setup && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 rounded-control bg-warning-soft px-3 py-2 text-aux leading-normal text-warning">
          <span className="min-w-0 flex-1">{detail}</span>
          <Button
            size="sm"
            onClick={() => {
              navigate(polishSetupRoute(status));
            }}>
            {t("polish.configure")}
          </Button>
        </div>
      )}
      {!setup && status.state !== "ready" && detail !== "" && (
        <p className="text-aux leading-normal text-fg-muted">{detail}</p>
      )}
      {options.length > 0 && (
        <PanelRow label={t("home.services.polishModel")}>
          <Select
            size="sm"
            aria-label={t("home.services.polishModel")}
            value={chosen?.value ?? ""}
            options={[
              ...(chosen === undefined ? [{ value: "", label: name, disabled: true }] : []),
              ...options.map(({ value, label, group }) => ({
                value,
                label,
                ...(group === undefined ? {} : { group }),
              })),
            ]}
            data-testid="home-polish-models"
            onChange={choose}
          />
        </PanelRow>
      )}
      {(privacy !== undefined || usage !== undefined) && (
        <div className="flex flex-wrap items-baseline justify-between gap-x-3 text-aux text-fg-muted">
          {privacy !== undefined && <span data-testid="home-polish-privacy">{privacy}</span>}
          {usage !== undefined && (
            <UsageInline usage={usage} barWidth={0} data-testid="home-polish-usage" />
          )}
        </div>
      )}
      <div className="flex flex-col gap-1.5">
        <Heading
          aside={
            <Button
              variant="text"
              size="sm"
              onClick={() => {
                navigate(PRESETS_ROUTE);
              }}>
              {t("home.services.managePresets")}
            </Button>
          }>
          {t("home.services.polishPreset")}
        </Heading>
        <PresetGrid />
      </div>
    </>
  );
}

/** 麦克风: which one records and whether it hears anything; for a take of the computer's sound, the
 *  output it records. The test closes with the panel. */
export function MicrophonePanel({
  source,
  usesMicrophone,
  busy,
}: {
  source: RecordingSourceState;
  usesMicrophone: boolean;
  /** A take has the microphone. */
  busy: boolean;
}) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const chosen = useChosenMicrophone();
  const test = useMicrophoneTest();
  const meter = useAudioMeter(test.testing && !busy, chosen);
  const [devices, setDevices] = useState<readonly AudioDevice[]>([]);
  const outputLabel = useId();
  // Read as the panel opens: a microphone may just have been plugged in.
  useEffect(() => {
    let live = true;
    backend.audioDevices().then(
      (list) => {
        if (live) setDevices(list);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, [backend]);
  const usesOutput = source.recording.source !== "microphone";
  const output = source.recording.output_device ?? undefined;
  return (
    <>
      {usesMicrophone && (
        <>
          <div className="flex flex-col gap-1.5">
            <Heading>{t("home.services.device")}</Heading>
            <ChoiceList
              label={t("home.services.device")}
              data-testid="home-microphones"
              sections={microphoneMenuSections(devices, chosen, t)}
              onSelect={(id) => {
                const choice = parseChoice(id);
                if (choice?.kind === "microphone")
                  void backend.invoke("settings_set_microphone", { device: choice.device });
              }}
            />
          </div>
          <div className="flex flex-col items-start gap-3">
            <Button
              size="sm"
              variant="soft"
              icon={test.testing ? "stop" : "mic"}
              className="shrink-0"
              disabled={busy || meter.error !== undefined}
              data-testid="home-mic-test"
              onClick={test.testing ? test.stop : test.start}>
              {test.testing ? `${t("home.mic.stopTest")} · ${test.remaining}` : t("home.mic.test")}
            </Button>
            {test.testing && (
              <MicrophoneStrength
                stacked
                frame={meter.frame}
                disabled={meter.error !== undefined}
                className="w-full"
                data-testid="home-mic-strength"
              />
            )}
          </div>
        </>
      )}
      {usesOutput && (
        <div className="flex flex-col gap-1.5">
          <h4 id={outputLabel} className="text-aux font-medium text-fg-muted">
            {t("home.services.output")}
          </h4>
          <Select
            size="sm"
            aria-labelledby={outputLabel}
            value={output ?? ""}
            disabled={source.outputs === undefined || source.unavailable !== undefined}
            data-testid="home-output"
            options={[
              {
                value: "",
                label:
                  source.defaultOutput === undefined
                    ? t("settings.microphone.outputDefaultNone")
                    : t("settings.microphone.outputDefault", { name: source.defaultOutput.name }),
              },
              ...(source.outputs?.devices ?? []).map((d) => ({ value: d.id, label: d.name })),
              ...(output !== undefined && source.outputMissing
                ? [
                    {
                      value: output,
                      label: t("settings.microphone.outputDisconnected", { name: output }),
                    },
                  ]
                : []),
            ]}
            onChange={(value) => {
              source.setOutput(value === "" ? null : value);
            }}
          />
        </div>
      )}
    </>
  );
}
