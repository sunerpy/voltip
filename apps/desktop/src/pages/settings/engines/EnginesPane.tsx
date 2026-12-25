import { type ProviderId, type ServiceKind, changedSettings, standInText } from "@voltip/shared";
import {
  FallbackSection,
  ServicePrivacy,
  SettingsLinkRow,
  SettingsPane,
  SettingsRows,
  SettingsSection,
  SettingsSummary,
  TryPolish,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useRouter } from "../../../app/router";
import { GlossaryNote } from "../../../features/vocabulary/GlossaryNote";
import { providersFor } from "./helpers";
import { PolishService } from "./PolishService";
import { ProviderCards } from "./ProviderCard";
import { RecognitionTrial } from "./RecognitionTrial";

/** AI 与模型 › 语音模型 (docs/frontend.md §4, docs/dictation.md §3): one line on the language and the
 *  output mode, which are under 设置 › 说话 and are changed there; then the recognition providers
 *  as a grid of cards (the one in use tinted and marked 使用中; 设为当前 switches, a click opens the
 *  drawer that configures model, endpoint and key, and 本机's holds the model library),
 *  the trial and the fallback models.
 *  `provider`'s drawer is open at first. */
export function SpeechModelsPane({ provider }: { provider?: ProviderId | undefined }) {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  return (
    <SettingsPane lede={t("engines.lede")} data-testid="speech-pane">
      <SettingsRows>
        <SettingsLinkRow
          label={t("settings.models.options")}
          help={t("settings.models.optionsHelp")}
          value={
            <SettingsSummary items={changedSettings(["language", "output_mode"], state, i18n)} />
          }
          data-testid="speech-options-link"
          onOpen={() => {
            navigate({ name: "settings", section: "speak", anchor: "text" });
          }}
        />
      </SettingsRows>
      <Providers kind="asr" initialOpen={provider} />
    </SettingsPane>
  );
}

/** AI 与模型 › 润色与问答模型: one line on whether takes are polished, in which language, with which
 *  preset and scenes, which leads to 设置 › AI 与模型 where that is changed; what is wrong with the
 *  service in use, if anything (§3.19); and the LLM providers behind the clean-up, the questions and
 *  voice edit, as the same cards, with a trial and their fallback models. `provider`'s settings are
 *  open, and `onProviderClosed` hears them close. */
export function AiModelsPane({
  provider,
  onProviderClosed,
}: {
  provider?: ProviderId | undefined;
  onProviderClosed?: (() => void) | undefined;
}) {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  return (
    <SettingsPane lede={t("engines.aiLede")} data-testid="ai-pane">
      <SettingsRows>
        <SettingsLinkRow
          label={t("settings.models.polishScenes")}
          help={t("settings.models.polishHelp")}
          value={
            <SettingsSummary
              items={changedSettings(
                ["refine", "output_language", "presets", "scenes"],
                state,
                i18n,
                ["refine"],
              )}
            />
          }
          data-testid="ai-polish-link"
          onOpen={() => {
            navigate({ name: "settings", section: "ai", anchor: "polish" });
          }}
        />
        <PolishService />
      </SettingsRows>
      <Providers kind="llm" initialOpen={provider} onClosed={onProviderClosed} />
    </SettingsPane>
  );
}

function Providers({
  kind,
  initialOpen,
  onClosed,
}: {
  kind: ServiceKind;
  initialOpen?: ProviderId | undefined;
  onClosed?: (() => void) | undefined;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const providers = providersFor(state.engines, kind);
  // docs/dictation.md §3.5: a fallback model standing in for the selected one. The service in use is
  // the card marked 使用中, and the title bar names it: nothing else repeats it here.
  const standIn = standInText(state, kind, i18n);
  const title = t(kind === "asr" ? "engines.asrSection.title" : "engines.llmSection.title");
  return (
    <>
      <SettingsSection title={title} anchor="providers" data-testid={`providers-${kind}`}>
        {standIn !== undefined && (
          <p className="text-aux leading-normal text-warning" data-testid={`stand-in-${kind}`}>
            {standIn}
          </p>
        )}
        {providers.length === 0 ? (
          <p className="text-aux text-fg-muted">{t("engines.waiting")}</p>
        ) : (
          <ProviderCards
            kind={kind}
            providers={providers}
            label={title}
            {...(initialOpen === undefined ? {} : { initialOpen })}
            {...(onClosed === undefined ? {} : { onClosed })}
          />
        )}
        <ServicePrivacy kind={kind} />
        {/* docs/dictation.md §30.6: whether the dictionary's terms reach the recogniser. */}
        {kind === "asr" && <GlossaryNote className="tabular-nums text-caption text-fg-subtle" />}
        {/* docs/dictation.md §30.5: the newest kept recording, recognised with these settings. */}
        {kind === "asr" && <RecognitionTrial />}
        {/* docs/dictation.md §3.19: one fixed sentence through the service in use. */}
        {kind === "llm" && <TryPolish className="rounded-inner bg-inset px-3" />}
      </SettingsSection>
      {/* docs/dictation.md §3.14: the desktop moves on for failures too, if asked. */}
      <FallbackSection kind={kind} outage />
    </>
  );
}
