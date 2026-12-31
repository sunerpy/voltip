import {
  type AudioDevice,
  type AudioOutputs,
  RECORDING_SOURCES,
  type ReadySound,
  type RecordingSettings,
  type RecordingSource,
  recordingSourceLabel,
  systemAudioNote,
} from "@voltip/shared";
import { type IconName, Segmented, useBackend, useI18n, useUiState } from "@voltip/ui";
import { useCallback, useEffect, useState } from "react";

/** What a take records (docs/dictation.md §22): the settings, whether the computer's sound can be
 *  recorded here (and why not), the output device a take would record from, and setters that
 *  keep the rest of `settings.recording`. */
export interface RecordingSourceState {
  recording: RecordingSettings;
  /** `audio_outputs`; `undefined` until it answered. */
  outputs: AudioOutputs | undefined;
  /** Why the computer's sound cannot be recorded here; `undefined` when it can (or is not known
   *  yet). */
  unavailable: string | undefined;
  /** The output device a take records from: the chosen one, else the system default. */
  output: AudioDevice | undefined;
  /** The system's default output. */
  defaultOutput: AudioDevice | undefined;
  /** Asks for `outputs` again. */
  reload: () => void;
  /** The chosen output device is not connected (a take records the default instead). */
  outputMissing: boolean;
  setSource: (source: RecordingSource) => void;
  setOutput: (device: string | null) => void;
  /** `mixed`: remove the microphone's echo of the computer's sound (docs/dictation.md §22.6). */
  setEchoCancel: (on: boolean) => void;
  /** The 「可以说话」 sound mode of a microphone take (docs/dictation.md §30.3). */
  setReadySound: (mode: ReadySound) => void;
}

export function useRecordingSource(loadOutputs = true): RecordingSourceState {
  const { backend } = useBackend();
  const { locale } = useI18n();
  const { recording } = useUiState().settings;
  const [outputs, setOutputs] = useState<AudioOutputs | undefined>(undefined);
  const reload = useCallback(() => {
    backend
      .audioOutputs()
      .then(setOutputs)
      .catch(() => {
        // No answer: the computer's sound is offered as not supported.
        setOutputs({ system_audio: { state: "unsupported" }, devices: [] });
      });
  }, [backend]);
  useEffect(() => {
    if (loadOutputs) reload();
  }, [loadOutputs, reload]);
  const set = (next: Partial<RecordingSettings>) => {
    void backend.invoke("settings_set_recording", { recording: { ...recording, ...next } });
  };
  const devices = outputs?.devices ?? [];
  const defaultOutput = devices.find((d) => d.is_default) ?? devices[0];
  const chosen = recording.output_device ?? undefined;
  const found = chosen === undefined ? undefined : devices.find((d) => d.id === chosen);
  return {
    recording,
    outputs,
    unavailable: outputs === undefined ? undefined : systemAudioNote(outputs.system_audio, locale),
    output: found ?? defaultOutput,
    defaultOutput,
    reload,
    outputMissing: chosen !== undefined && outputs !== undefined && found === undefined,
    setSource: (source) => {
      set({ source });
    },
    setOutput: (device) => {
      set({ output_device: device });
    },
    setEchoCancel: (on) => {
      set({ echo_cancel: on });
    },
    setReadySound: (mode) => {
      set({ ready_sound: mode });
    },
  };
}

/** What is recorded: the saved source, and while a take is recorded or processed the one it records,
 *  which cannot be switched then. */
export function useTakeSource(): { source: RecordingSource; busy: boolean } {
  const { dictation, settings } = useUiState();
  const { phase } = dictation.phase;
  const busy = phase === "listening" || phase === "processing";
  const saved = settings.recording.source;
  return { source: busy ? (dictation.source ?? saved) : saved, busy };
}

/** What each source is drawn with: a take of both shows both. */
export const SOURCE_ICONS: Readonly<Record<RecordingSource, IconName | readonly IconName[]>> = {
  microphone: "mic",
  system: "speaker",
  mixed: ["mic", "speaker"],
};

/** The microphone, the computer's sound, or both, switched with one press. The two that record the
 *  computer's sound are off, with the reason as their title, until `audio_outputs` says it works
 *  here; the setting stays as saved. */
export function SourceSwitch({
  state,
  testId,
  home = false,
  disabled = false,
}: {
  state: RecordingSourceState;
  testId: string;
  /** On the home page: the full names, each with its icon. */
  home?: boolean;
  disabled?: boolean;
}) {
  const { t, locale } = useI18n();
  const ready = state.outputs !== undefined && state.unavailable === undefined;
  return (
    <span className={home ? "flex min-w-0" : "inline-flex"} data-testid={testId}>
      <Segmented
        size={home ? "md" : "sm"}
        className={home ? "min-w-0 [&_button]:min-w-0" : undefined}
        label={t("settings.microphone.source")}
        value={state.recording.source}
        onChange={(source) => {
          if (source !== state.recording.source) state.setSource(source);
        }}
        options={RECORDING_SOURCES.map((source) => ({
          value: source,
          label: home ? t(`recordingSource.home.${source}`) : recordingSourceLabel(source, locale),
          disabled: disabled || (source !== "microphone" && !ready),
          reason: source !== "microphone" ? state.unavailable : undefined,
          icon: home ? SOURCE_ICONS[source] : undefined,
        }))}
      />
    </span>
  );
}
