import {
  enginesReported,
  isBuiltinPreset,
  languageShortName,
  modelDisplayName,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  presetLabel,
} from "@voltip/shared";
import {
  Button,
  Card,
  ClosingTag,
  Icon,
  Lamp,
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
import { ServiceLine, ServiceRow } from "./ServiceRow";
import { LIST_PAD } from "./row-pad";

const TAG = "shrink-0 rounded-tag px-1.5 py-0.5 text-caption leading-tight font-medium";
const ACCENT_TAG = cx(TAG, "bg-accent-soft text-accent-text");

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
  const language =
    engines.language == null ? t("home.engine.auto") : languageShortName(engines.language, t);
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
            {!engines.asr_ready ? (
              <span
                className={cx(TAG, "inline-flex items-center gap-1.5 bg-warning-soft text-warning")}
                data-testid="home-engine-missing">
                <Lamp size={6} tone="warn" />
                {t(
                  local
                    ? "home.engine.localMissing"
                    : `engines.issue.${engines.asr_issue ?? "unavailable"}`,
                )}
              </span>
            ) : (
              local && <span className={ACCENT_TAG}>{t("home.engine.local")}</span>
            )}
            {/* docs/dictation.md §11.10: the words show while the take is spoken. */}
            {engines.preview_source !== undefined && (
              <span className={ACCENT_TAG} data-testid="home-live-preview">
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
      <ServiceLine>
        <span title={model} data-testid="home-engine-model">
          {model}
        </span>
        {metered ? (
          <UsageInline
            usage={usage}
            prefix={`· ${provider} · `}
            barWidth={0}
            data-testid="home-engine-usage"
          />
        ) : (
          reported && (
            <span data-testid="home-engine-detail">
              ·{" "}
              {local && engines.asr_ready
                ? t("home.engine.detailLocal", { state: t("home.engine.localReady"), language })
                : t("home.engine.detail", { provider, language })}
            </span>
          )
        )}
      </ServiceLine>
    </ServiceRow>
  );
}

/** AI 润色 (docs/dictation.md §3.19): its switch and preset stand in the row; with nothing to run it
 *  the row says so and leads to the services, and has neither, for a switch that is on would say that
 *  takes are polished. */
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
  const label = setup ? t("engines.notSetUp") : text.label;
  const service = engines.refine_ready || !reported;
  const on = engines.refine_enabled;
  const presetId = state.settings.engines.refine_preset;
  const preset = presetLabel(presetId, state.presets, locale);
  const target = serviceTarget(engines.llm_provider, engines.refine_host, t);
  const metered =
    on && state.usage.builtin && engines.llm_provider === "builtin" && usage.tone !== "pending";
  const warns = status.state === "live_inject" || status.state === "stand_in";
  const sentTo =
    on && !setup && !warns && target !== undefined
      ? t("engines.privacy.textSent", { target })
      : undefined;
  return (
    <ServiceRow
      kind="polish"
      name={t("shell.polish.label")}
      value={setup || status.state === "off" ? label : model}
      testId="home-polish"
      state={status.state}
      tags={
        service &&
        !setup && (
          <span className="pointer-events-auto flex min-w-0">
            <PresetMenu
              data-testid="home-preset"
              title={on ? undefined : t("home.engine.refineOff")}
              triggerClassName="inline-flex h-[1.9em] max-w-full items-center gap-1 rounded-tag bg-fn-polish-soft px-1.5 text-aux font-medium text-fn-polish-text transition-opacity hover:opacity-80"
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
      // docs/dictation.md §3.19: the built-in service closes; off, nothing of it is in use.
      note={service && !setup && on && <ClosingTag provider={engines.llm_provider} />}
      controls={
        setup ? undefined : (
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
        )
      }
      panel={
        <PolishPanel
          status={status}
          setup={setup}
          detail={text.detail}
          privacy={sentTo}
          usage={metered ? usage : undefined}
        />
      }
      onMore={() => {
        navigate(AI_ROUTE);
      }}>
      {setup ? (
        <span className="flex min-w-0 flex-wrap items-center gap-x-2">
          <span
            className="truncate text-warning"
            title={text.detail}
            data-testid="home-polish-state">
            {label}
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
        <ServiceLine>
          {/* What the polish does now stands first: a line without room leaves out the rest. */}
          {(status.state === "off" || warns) && (
            <span
              className={cx(warns && "text-warning")}
              title={text.detail}
              data-testid="home-polish-state">
              {text.label}
              {service && " ·"}
            </span>
          )}
          {service && (
            <span title={model} data-testid="home-refine-model">
              {model}
            </span>
          )}
          {warns ? null : metered ? (
            <UsageInline usage={usage} prefix="· " barWidth={0} data-testid="home-refine-usage" />
          ) : (
            on &&
            target !== undefined && (
              <span title={sentTo} data-testid="home-privacy">
                {t("home.engine.privacyText", { target }).trim()}
              </span>
            )
          )}
        </ServiceLine>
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
  refused,
}: {
  source: RecordingSourceState;
  usesMicrophone: boolean;
  meter: AudioMeterState;
  busy: boolean;
  /** A take records now. */
  recording: boolean;
  /** The system does not let the app use the microphone. */
  refused: boolean;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  const { device, error, missing } = meter;
  const failed = usesMicrophone ? refused || error !== undefined : source.unavailable !== undefined;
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
        <ServiceLine>
          <span
            title={name}
            data-testid={usesMicrophone ? "home-mic-device" : "home-output-device"}
            data-user-text>
            {name}
          </span>
          {usesMicrophone && device?.sample_rate_hz ? (
            <span>· {device.sample_rate_hz / 1000} kHz</span>
          ) : null}
        </ServiceLine>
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
  refused: boolean;
}) {
  const { t } = useI18n();
  const { navigate } = useRouter();
  return (
    <section
      className="home-section home-services relative z-10 flex min-w-0 flex-col has-[button[aria-expanded=true]]:z-40"
      data-testid="home-engine">
      <div className="home-section-head">
        <h2 className="text-section font-semibold text-fg">{t("home.services.title")}</h2>
        <Button size="sm" variant="text" className="pr-0!" onClick={() => navigate(SPEECH_ROUTE)}>
          {t("home.services.manage")}
          <Icon name="chevronRight" size={14} />
        </Button>
      </div>
      <Card padding="none" className={cx("desktop-card home-services-panel", LIST_PAD)}>
        <SpeechRow />
        <PolishRow />
        <MicrophoneRow {...props} />
      </Card>
    </section>
  );
}
