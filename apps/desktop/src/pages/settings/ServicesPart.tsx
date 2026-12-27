import { type ServiceKind, serviceNote, settingValues } from "@voltip/shared";
import {
  ClosingTag,
  LampText,
  SettingsLinkRow,
  SettingsRows,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { AI_ROUTE, SPEECH_ROUTE, useRouter } from "../../app/router";

/** 设置 › AI 与模型 › 服务商与模型 (docs/frontend.md §4): what recognises and what polishes and answers
 *  now, in one row that leads to AI 与模型 of the main window, where they are chosen. Each says
 *  whether it runs, and while a fallback model does the selected one's work, which and why. With
 *  something wrong with the AI service alone, the row opens its tab. The built-in AI service comes
 *  with the day it closes (docs/dictation.md §3.19). */
export function ServicesPart() {
  const { navigate } = useRouter();
  const i18n = useI18n();
  const { t } = i18n;
  const state = useUiState();
  const service = (kind: ServiceKind) => {
    const note = serviceNote(state, kind, i18n);
    const value =
      kind === "asr"
        ? settingValues.speechService(state, i18n)
        : settingValues.refineService(state, i18n);
    return { kind, note, value };
  };
  const asr = service("asr");
  const llm = service("llm");
  return (
    <section
      aria-label={t("settings.part.serviceModels")}
      className="flex scroll-mt-2 flex-col outline-none"
      data-part="services"
      data-testid="part-services">
      <SettingsRows>
        <SettingsLinkRow
          icon="cpu"
          iconKind="polish"
          label={t("settings.part.serviceModels")}
          help={t("settings.models.servicesHelp")}
          anchor="refine_service"
          data-testid="services-link"
          value={
            <span className="flex min-w-0 flex-col items-end gap-1">
              {[asr, llm].map(({ kind, note, value }) => (
                <span
                  key={kind}
                  className="flex max-w-full min-w-0 flex-col items-end whitespace-normal"
                  data-testid={`services-${kind}`}>
                  <span className="flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-1">
                    <LampText tone={note === undefined ? "ok" : "warn"} size="sm">
                      <span className="mr-1.5 text-fg-subtle">{t(`usage.short.${kind}`)}</span>
                      {value}
                    </LampText>
                    {kind === "llm" && <ClosingTag provider={state.engines.llm_provider} />}
                  </span>
                  {note !== undefined && (
                    <span className="text-right text-caption text-fg-subtle">{note}</span>
                  )}
                </span>
              ))}
            </span>
          }
          onOpen={() => {
            navigate(asr.note === undefined && llm.note !== undefined ? AI_ROUTE : SPEECH_ROUTE);
          }}
        />
      </SettingsRows>
    </section>
  );
}
