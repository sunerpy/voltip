import {
  enginesReported,
  isBuiltinPreset,
  modelDisplayName,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  presetLabel,
} from "@voltip/shared";
import {
  Card,
  Icon,
  Toggle,
  UsageInline,
  cx,
  useBackend,
  useI18n,
  useServiceUsage,
  useUiState,
} from "@voltip/ui";
import { AI_ROUTE, SPEECH_ROUTE, polishSetupRoute, useRouter } from "../../app/router";
import { serviceTarget } from "../../pages/settings/engines/helpers";
import { shortModel } from "../../shell/page-meta";
import type { RecordingSourceState } from "../audio/RecordingSource";
import type { AudioMeterState } from "../audio/useAudioMeter";
import { PresetMenu } from "../presets/PresetMenu";
import { usePolishModelName } from "../switchers/SwitcherMenus";
import { MicrophonePanel, PolishPanel, SpeechPanel } from "./ServicePanels";
import { ServiceRow } from "./ServiceRow";

const TAG =
  "truncate rounded-tag bg-accent-soft px-1.5 py-0.5 text-caption leading-tight font-medium text-accent-text";

function SpeechRow() {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const { engines } = state;
  const usage = useServiceUsage("asr");
  const reported = enginesReported(engines);
  const local = engines.asr_provider === "local";
  const model = !reported
    ? t("home.engine.waiting")
    : local
      ? modelDisplayName(engines.local_model ?? "", engines.asr_model, locale)
      : shortModel(engines.asr_model);
  const provider = t(`engines.provider.${engines.asr_provider}`);
  const language = engines.language ?? t("home.engine.auto");
  const metered =
    state.usage.builtin && engines.asr_provider === "builtin" && usage.tone !== "pending";
  return (
    <ServiceRow
      kind="talk"
      icon="wave"
      name={t("home.services.speech")}
      value={model}
      testId="home-speech"
      tags={
        reported && (
          <>
            {local && <span className={TAG}>{t("home.engine.local")}</span>}
            {/* docs/dictation.md §11.10: the words show while the take is spoken. */}
            {engines.preview_source !== undefined && (
              <span className={TAG} data-testid="home-live-preview">
                {t("home.engine.livePreview")}
              </span>
            )}
          </>
        )
      }
      panel={<SpeechPanel />}
      onMore={() => {
        navigate(SPEECH_ROUTE);
      }}>
      <span className="min-w-0 truncate" title={model} data-testid="home-engine-model">
        {model}
      </span>
      {metered ? (
        <UsageInline
          usage={usage}
          prefix={`· ${provider} · `}
          barWidth={0}
          className="ml-1 min-w-[3rem]! shrink-[99]"
          data-testid="home-engine-usage"
        />
      ) : (
        reported && (
          <span
            className={cx(
              "ml-1 min-w-[3rem] shrink-[99] truncate",
              local && !engines.asr_ready && "text-warning",
            )}
            data-testid="home-engine-detail">
            ·{" "}
            {local
              ? t("home.engine.detailLocal", {
                  state: engines.asr_ready
                    ? t("home.engine.localReady")
                    : t("home.engine.localMissing"),
                  language,
                })
              : t("home.engine.detail", { provider, language })}
          </span>
        )
      )}
    </ServiceRow>
  );
}

/** AI 润色 (docs/dictation.md §3.19): its switch and preset stand in the row; with nothing to run it
 *  the row says so and leads to the services. */
function PolishRow() {
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const { navigate } = useRouter();
  const state = useUiState();
  const { engines } = state;
  const usage = useServiceUsage("llm");
  const status = polishStatus(state);
  const text = polishStatusText(status, i18n);
  const model = usePolishModelName();
  const reported = enginesReported(engines);
  // Until the core has reported there is nothing to ask for.
  const setup = reported && polishNeedsSetup(status);
  const service = engines.refine_ready || !reported;
  const on = engines.refine_enabled;
  const presetId = state.settings.engines.refine_preset;
  const preset = presetLabel(presetId, state.presets, locale);
  const target = serviceTarget(engines.llm_provider, engines.refine_host, t);
  const metered =
    on && state.usage.builtin && engines.llm_provider === "builtin" && usage.tone !== "pending";
  return (
    <ServiceRow
      kind="polish"
      name={t("shell.polish.label")}
      value={setup || status.state === "off" ? text.label : model}
      testId="home-polish"
      state={status.state}
      tags={
        service && (
          <span className="pointer-events-auto flex min-w-0">
            <PresetMenu
              data-testid="home-preset"
              title={on ? undefined : t("home.engine.refineOff")}
              triggerClassName="inline-flex h-[1.9em] max-w-full items-center gap-1 rounded-tag bg-fn-polish-soft px-2 text-aux font-medium text-fn-polish-text transition-opacity hover:opacity-80"
              trigger={
                <>
                  <span
                    className="truncate"
                    data-testid="home-engine-preset"
                    {...(isBuiltinPreset(presetId) ? {} : { "data-user-text": "" })}>
                    {preset}
                  </span>
                  <Icon name="chevronDown" size={12} className="shrink-0" />
                </>
              }
            />
          </span>
        )
      }
      controls={
        <span data-testid="home-refine-toggle" className="flex">
          <Toggle
            checked={on}
            onChange={(refine_enabled) => {
              void backend.invoke("settings_patch_engines", { patch: { refine_enabled } });
            }}
            ariaLabel={
              !on
                ? t("home.engine.refineOff")
                : engines.refine_model.length > 0
                  ? t("home.engine.refineOn", { model: shortModel(engines.refine_model) })
                  : t("home.engine.refineOnUnset")
            }
          />
        </span>
      }
      panel={<PolishPanel status={status} setup={setup} detail={text.detail} />}
      onMore={() => {
        navigate(AI_ROUTE);
      }}>
      {setup ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span
            className="truncate text-warning"
            title={text.detail}
            data-testid="home-polish-state">
            {text.label}
          </span>
          <button
            type="button"
            data-testid="home-polish-setup"
            className="pointer-events-auto font-medium whitespace-nowrap text-accent-text transition-colors hover:text-accent-text-hover"
            onClick={() => {
              navigate(polishSetupRoute(status));
            }}>
            {t("polish.configure")}
          </button>
        </span>
      ) : (
        <>
          {status.state === "off" && (
            <span className="mr-1 shrink-0" title={text.detail} data-testid="home-polish-state">
              {text.label}
              {service && " ·"}
            </span>
          )}
          {service && (
            <span className="min-w-0 truncate" title={model} data-testid="home-refine-model">
              {model}
            </span>
          )}
          {status.state === "live_inject" || status.state === "stand_in" ? (
            <span
              className="ml-1 min-w-0 truncate text-warning"
              title={text.detail}
              data-testid="home-polish-state">
              · {text.label}
            </span>
          ) : metered ? (
            <UsageInline
              usage={usage}
              prefix="· "
              barWidth={0}
              className="ml-1 min-w-[3rem]! shrink-[99]"
              data-testid="home-refine-usage"
            />
          ) : (
            on &&
            target !== undefined && (
              <span
                className="ml-1 min-w-[3rem] shrink-[99] truncate"
                title={t("engines.privacy.textSent", { target })}
                data-testid="home-privacy">
                {t("home.engine.privacyText", { target }).trim()}
              </span>
            )
          )}
        </>
      )}
    </ServiceRow>
  );
}

function MicrophoneRow({
  source,
  usesMicrophone,
  meter,
  busy,
  recording,
}: {
  source: RecordingSourceState;
  usesMicrophone: boolean;
  meter: AudioMeterState;
  busy: boolean;
  /** A take records now. */
  recording: boolean;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { device, error, missing } = meter;
  const failed = usesMicrophone ? error !== undefined : source.unavailable !== undefined;
  const name = usesMicrophone
    ? (device?.name ?? error ?? t("home.mic.enumerating"))
    : (source.output?.name ?? t("settings.microphone.outputDefaultNone"));
  const note = usesMicrophone
    ? missing
      ? t("home.mic.missing")
      : undefined
    : source.outputMissing
      ? t("settings.microphone.outputMissingNote")
      : undefined;
  const state = failed
    ? t("home.mic.unavailable")
    : recording
      ? t("home.mic.recording")
      : t(usesMicrophone ? "home.mic.idle" : "home.mic.systemIdle");
  return (
    <ServiceRow
      kind="talk"
      icon={usesMicrophone ? undefined : "speaker"}
      name={t(usesMicrophone ? "home.services.microphone" : "home.services.systemAudio")}
      value={name}
      testId="home-microphone"
      controls={
        <span
          className={cx(
            "pointer-events-none text-caption whitespace-nowrap",
            failed ? "text-danger" : recording ? "text-fn-talk-text" : "text-fg-subtle",
          )}
          data-testid="home-mic-state">
          {state}
        </span>
      }
      panel={<MicrophonePanel source={source} usesMicrophone={usesMicrophone} busy={busy} />}
      onMore={() => {
        navigate({ name: "settings", section: "speak", anchor: "source" });
      }}>
      <span className="flex min-w-0 flex-col">
        <span className="flex min-w-0">
          <span
            className="truncate"
            title={name}
            data-testid={usesMicrophone ? "home-mic-device" : "home-output-device"}
            data-user-text>
            {name}
          </span>
          {usesMicrophone && device?.sample_rate_hz ? (
            <span className="ml-1 shrink-0">· {device.sample_rate_hz / 1000} kHz</span>
          ) : null}
        </span>
        {note !== undefined && (
          <span
            className="truncate text-caption text-warning"
            title={note}
            data-testid="home-mic-missing">
            {note}
          </span>
        )}
      </span>
    </ServiceRow>
  );
}

/** 当前服务: what recognises, what polishes and what records, each opened in place to switch what is
 *  switched often; 更多设置 leads to the rest. */
export function ServicesCard(props: {
  source: RecordingSourceState;
  usesMicrophone: boolean;
  meter: AudioMeterState;
  busy: boolean;
  recording: boolean;
}) {
  const { t } = useI18n();
  return (
    <Card
      padding="none"
      className="relative z-10 min-w-0 px-2.5 pt-[var(--card-pad)] pb-3 has-[button[aria-expanded=true]]:z-40"
      data-testid="home-engine">
      <h2 className="px-[calc(var(--card-pad)-0.625rem)] pb-1.5 text-section font-semibold text-fg">
        {t("home.services.title")}
      </h2>
      <SpeechRow />
      <PolishRow />
      <MicrophoneRow {...props} />
    </Card>
  );
}
