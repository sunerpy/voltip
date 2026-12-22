import {
  type ServiceKind,
  serviceNote,
  serviceUsage,
  settingValues,
  settingsSummary,
  usageValue,
  usesBuiltin,
} from "@voltip/shared";
import {
  SettingsLinkRow,
  SettingsPart,
  SettingsRows,
  useI18n,
  useUiState,
  useUsageNow,
} from "@voltip/ui";
import { AI_ROUTE, SPEECH_ROUTE, useRouter } from "../../app/router";

/** 设置 › AI 与模型 › 所用服务 (docs/frontend.md §4): the pages of the main window that hold the models —
 *  语音模型, AI 模型, the on-device library and 用量 — each with what it is set to and whether that
 *  runs now: while a fallback model does the selected one's work, which and why. Nothing is edited
 *  here. */
export function ServicesPart() {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t, locale } = i18n;
  const state = useUiState();
  const { engines, usage } = state;
  const now = useUsageNow();
  const service = (kind: ServiceKind) => {
    const note = serviceNote(state, kind, i18n);
    return {
      tone: note === undefined ? ("ok" as const) : ("warn" as const),
      ...(note === undefined ? {} : { note }),
    };
  };
  const used = (["asr", "llm"] as const)
    .filter((kind) => usesBuiltin(engines, kind))
    .map(
      (kind) => `${t(`usage.short.${kind}`)} ${usageValue(serviceUsage(usage, kind, now), locale)}`,
    );
  return (
    <SettingsPart id="services" title={t("settings.part.services")}>
      <SettingsRows>
        <SettingsLinkRow
          label={t("page.title.speech")}
          help={t("settings.models.speechHelp")}
          value={settingValues.speechService(state, i18n)}
          {...service("asr")}
          data-testid="models-speech"
          onOpen={() => {
            navigate(SPEECH_ROUTE);
          }}
        />
        <SettingsLinkRow
          label={t("page.title.ai")}
          help={t("settings.models.aiHelp")}
          value={settingValues.refineService(state, i18n)}
          {...service("llm")}
          anchor="refine_service"
          data-testid="models-ai"
          onOpen={() => {
            navigate(AI_ROUTE);
          }}
        />
        {state.models.length > 0 && (
          <SettingsLinkRow
            label={t("settings.page.speech_local")}
            help={t("settings.models.localHelp")}
            value={settingsSummary(["compute_device", "vad_trim"], state, i18n)}
            data-testid="models-local"
            onOpen={() => {
              navigate({ name: "speech", section: "local" });
            }}
          />
        )}
        {usage.builtin && (
          <SettingsLinkRow
            label={t("page.title.usage")}
            help={t("settings.models.usageHelp")}
            value={used.length > 0 ? used.join(" · ") : t("usage.card.own")}
            data-testid="models-usage"
            onOpen={() => {
              navigate({ name: "usage" });
            }}
          />
        )}
      </SettingsRows>
    </SettingsPart>
  );
}
