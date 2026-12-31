import { READY_SOUNDS } from "@voltip/shared";
import {
  Button,
  Segmented,
  Select,
  StatusRow,
  Toggle,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { MicrophoneStrength } from "../../features/audio/MicrophoneStrength";
import { SourceSwitch, useRecordingSource } from "../../features/audio/RecordingSource";
import { useAudioMeter } from "../../features/audio/useAudioMeter";
import { MIC_TEST_MS, useMicrophoneTest } from "../../features/audio/useMicrophoneTest";

/** The value the device menus use for "follow the system default" (`null` in the settings). */
const DEFAULT_CHOICE = "";

/** What a take records (docs/dictation.md §22), rows of 设置 › 说话: the source — the
 *  microphone, the computer's sound or both (`settings_set_recording`) — the microphone
 *  (`settings_set_microphone`, `null` = the system default) with its test beside it and, while it
 *  runs, the strength bar below, the output device the computer's sound comes from, and for a mixed take whether the
 *  speakers' echo is removed (§22.6). Nothing meters the microphone outside a test or a take. A
 *  chosen device that is unplugged stays chosen and is listed as not connected; takes use the
 *  default until it is back. */
export function CaptureRows() {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { settings } = useUiState();
  const source = useRecordingSource();
  const usesMicrophone = source.recording.source !== "system";
  const usesOutput = source.recording.source !== "microphone";
  const chosen = settings.microphone ?? undefined;
  const test = useMicrophoneTest();
  const meter = useAudioMeter(test.testing, chosen);
  const devices = meter.devices ?? [];
  const systemDefault = devices.find((d) => d.is_default) ?? devices[0];
  const options = [
    {
      value: DEFAULT_CHOICE,
      label: systemDefault
        ? t("settings.microphone.followDefault", { name: systemDefault.name })
        : t("settings.microphone.followDefaultNone"),
    },
    ...devices.map((d) => ({ value: d.id, label: d.name })),
    ...(chosen !== undefined && meter.missing
      ? [{ value: chosen, label: t("settings.microphone.disconnected", { name: chosen }) }]
      : []),
  ];
  const facts = meter.device
    ? [
        meter.device.sample_rate_hz ? `${meter.device.sample_rate_hz / 1000} kHz` : "",
        meter.device.channels === 1
          ? t("settings.microphone.mono")
          : meter.device.channels
            ? t("settings.microphone.channels", { n: meter.device.channels })
            : "",
      ]
        .filter((part) => part.length > 0)
        .join(" · ")
    : undefined;
  const chosenOutput = source.recording.output_device ?? undefined;
  const outputOptions = [
    {
      value: DEFAULT_CHOICE,
      label: source.defaultOutput
        ? t("settings.microphone.outputDefault", { name: source.defaultOutput.name })
        : t("settings.microphone.outputDefaultNone"),
    },
    ...(source.outputs?.devices ?? []).map((d) => ({ value: d.id, label: d.name })),
    ...(chosenOutput !== undefined && source.outputMissing
      ? [
          {
            value: chosenOutput,
            label: t("settings.microphone.outputDisconnected", { name: chosenOutput }),
          },
        ]
      : []),
  ];
  const mixed = source.recording.source === "mixed";
  const sourceNote =
    source.unavailable ??
    (mixed
      ? t(
          source.recording.echo_cancel
            ? "settings.microphone.mixedEchoHint"
            : "settings.microphone.mixedHint",
        )
      : undefined);
  return (
    <>
      <StatusRow
        icon="speaker"
        label={t("settings.microphone.source")}
        help={t("settings.microphone.sourceHelp")}
        note={sourceNote}
        anchor="source">
        <SourceSwitch state={source} testId="recording-source" />
      </StatusRow>
      {usesMicrophone && (
        <StatusRow
          icon="mic"
          iconKind="talk"
          label={t("settings.microphone.device")}
          help={
            test.testing
              ? t("settings.microphone.testHelp", { n: Math.round(MIC_TEST_MS / 1000) })
              : t("settings.microphone.deviceHelp")
          }
          note={meter.missing ? t("settings.microphone.missingNote") : (meter.error ?? undefined)}
          anchor="microphone">
          <div className="flex max-w-full flex-wrap items-center justify-end gap-2">
            <Select
              wrap
              className="max-w-full"
              aria-label={t("settings.microphone.device")}
              size="sm"
              value={chosen ?? DEFAULT_CHOICE}
              disabled={meter.devices === undefined}
              options={options}
              data-testid="microphone-device"
              onChange={(value) => {
                void backend.invoke("settings_set_microphone", {
                  device: value === DEFAULT_CHOICE ? null : value,
                });
              }}
            />
            <Button
              size="sm"
              variant="outline"
              className="shrink-0"
              icon={test.testing ? "stop" : "mic"}
              disabled={meter.error !== undefined}
              data-testid="microphone-test"
              onClick={test.testing ? test.stop : test.start}>
              {test.testing
                ? `${t("home.mic.stopTest")} · ${test.remaining}`
                : t("settings.microphone.test")}
            </Button>
          </div>
          {test.testing && (
            <MicrophoneStrength
              frame={meter.frame}
              disabled={meter.error !== undefined}
              data-testid="microphone-strength"
            />
          )}
          {facts !== undefined && facts.length > 0 && (
            <span
              className="tabular-nums text-caption text-fg-muted"
              data-testid="microphone-facts">
              {facts}
            </span>
          )}
        </StatusRow>
      )}
      {usesOutput && (
        <StatusRow
          icon="speaker"
          label={t("settings.microphone.output")}
          help={t("settings.microphone.outputHelp")}
          note={source.outputMissing ? t("settings.microphone.outputMissingNote") : undefined}
          anchor="output_device">
          <Select
            wrap
            className="max-w-full"
            aria-label={t("settings.microphone.output")}
            size="sm"
            value={chosenOutput ?? DEFAULT_CHOICE}
            disabled={source.outputs === undefined || source.unavailable !== undefined}
            options={outputOptions}
            data-testid="recording-output"
            onChange={(value) => {
              source.setOutput(value === DEFAULT_CHOICE ? null : value);
            }}
          />
        </StatusRow>
      )}
      {mixed && (
        <StatusRow
          icon="wave"
          label={t("settings.microphone.echoCancel")}
          help={t("settings.microphone.echoCancelHelp")}
          anchor="echo_cancel">
          <Toggle
            checked={source.recording.echo_cancel}
            onChange={source.setEchoCancel}
            ariaLabel={t("settings.microphone.echoCancel")}
          />
        </StatusRow>
      )}
    </>
  );
}

/** 「可以说话」提示音 (docs/dictation.md §30.3), for a take that records the microphone alone: one
 *  that records the computer's sound would record it. 关闭, 开启 or 静音 (no sound, the default
 *  output held open for the take), with a note on what the chosen one does. */
export function ReadySoundRow() {
  const { t } = useI18n();
  const source = useRecordingSource(false);
  if (source.recording.source === "system") return null;
  const mixed = source.recording.source === "mixed";
  return (
    <StatusRow
      icon="waves"
      label={t("settings.microphone.readySound")}
      help={t("settings.microphone.readySoundHelp")}
      note={
        mixed
          ? t("settings.microphone.readySoundMicOnly")
          : source.recording.ready_sound === "on"
            ? t("settings.microphone.readySoundBluetooth")
            : source.recording.ready_sound === "silent"
              ? t("settings.microphone.readySoundSilent")
              : undefined
      }
      anchor="ready_sound">
      <Segmented
        size="sm"
        label={t("settings.microphone.readySound")}
        value={source.recording.ready_sound}
        onChange={(mode) => {
          if (mode !== source.recording.ready_sound) source.setReadySound(mode);
        }}
        options={READY_SOUNDS.map((mode) => ({
          value: mode,
          label: t(`settings.microphone.readySoundOption.${mode}`),
          disabled: mixed,
        }))}
      />
    </StatusRow>
  );
}
