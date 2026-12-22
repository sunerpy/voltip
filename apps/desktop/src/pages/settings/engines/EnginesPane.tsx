import { type ProviderId, type ServiceKind, settingsSummary, standInText } from "@voltip/shared";
import {
  CurrentService,
  FallbackSection,
  ServicePrivacy,
  SettingsLinkRow,
  SettingsPane,
  SettingsRows,
  SettingsSection,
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
 *  `openLocal`: the on-device drawer is open at first. */
export function SpeechModelsPane({ openLocal = false }: { openLocal?: boolean }) {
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
          value={settingsSummary(["language", "output_mode"], state, i18n)}
          data-testid="speech-options-link"
          onOpen={() => {
            navigate({ name: "settings", section: "speak", anchor: "text" });
          }}
        />
      </SettingsRows>
      <Providers kind="asr" initialOpen={openLocal ? "local" : undefined} />
    </SettingsPane>
  );
}

/** AI 与模型 › AI 模型: one line on whether takes are polished, in which language and with which
 *  preset, which leads to 设置 › AI 与模型 where that is changed; the service that does it (§3.19),
 *  and the LLM providers behind the clean-up and voice edit, as the same cards, with their fallback
 *  models. `provider`'s settings are open, and `onProviderClosed` hears them close. */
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
          label={t("settings.models.polish")}
          help={t("settings.models.polishHelp")}
          value={settingsSummary(["refine", "output_language", "presets"], state, i18n)}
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
  // The AI service's row above says it of that one (`PolishService`).
  const standIn = kind === "asr" ? standInText(state, kind, i18n) : undefined;
  const title = t(kind === "asr" ? "engines.asrSection.title" : "engines.llmSection.title");
  return (
    <>
      <SettingsSection
        title={title}
        anchor="providers"
        data-testid={`providers-${kind}`}
        // docs/dictation.md §3.5: a fallback model standing in for the selected one says so.
        aside={<CurrentService kind={kind} />}>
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
      </SettingsSection>
      {/* docs/dictation.md §3.14: the desktop moves on for failures too, if asked. */}
      <FallbackSection kind={kind} outage />
    </>
  );
}
