import {
  type ProviderId,
  type SaveResult,
  configuredPolishServices,
  saveResultText,
  setPolishEnabled,
  switchProvider,
} from "@voltip/shared";
import { useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Banner } from "../../components/Banner";
import { Button, buttonClass } from "../../components/Button";
import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { useI18n } from "../../i18n/I18nProvider";
import { useFeatureShell } from "../shell";

export interface RefineRetiredProps {
  /** Open `provider`'s form, or the list of the AI services without one (each shell navigates its
   *  own way). */
  onConfigure: (provider?: ProviderId) => void;
  /** Show the scenes: some of them turn the AI polish on by themselves. */
  onOpenScenes: () => void;
}

/** The built-in AI polish is no longer part of the app (docs/dictation.md §3.19): what still works
 *  and what to choose. A service of the user's own that is ready already takes over with one press,
 *  never by itself: its button names it, and the line above where the text goes. Without one, Groq's
 *  form is a press away. 「仅使用语音识别」 turns the polish off for every take. The core keeps the
 *  notice: it goes once another service is chosen, nothing asks for the polish any more, or it is
 *  closed. Home on the desktop. */
export function RefineRetired({ onConfigure, onOpenScenes }: RefineRetiredProps) {
  const { refine_retired: notice, engines, settings } = useUiState();
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t, locale } = useI18n();
  const [busy, setBusy] = useState<"use" | "off" | undefined>(undefined);
  if (notice === undefined) return null;
  const configured = configuredPolishServices(engines);
  const [first] = configured;
  const only = configured.length === 1 ? first : undefined;

  const run = async (what: "use" | "off", write: Promise<SaveResult>, done: string) => {
    setBusy(what);
    const result = await write;
    setBusy(undefined);
    if (result.ok) notify(done);
    else notify(saveResultText(result, { provider: "builtin", mode: "use" }, t), "danger");
  };
  const use = (provider: ProviderId) =>
    run(
      "use",
      switchProvider(backend, "llm", provider),
      t("engines.used", { provider: t(`engines.provider.${provider}`) }),
    );

  return (
    <Banner
      tone="info"
      marker="bar"
      title={t("refineRetired.title")}
      dismissLabel={t("refineRetired.close")}
      onDismiss={() => {
        void backend.invoke("refine_retired_close");
      }}>
      <div className="flex flex-col gap-2" data-testid="refine-retired">
        <p>{t("refineRetired.body")}</p>
        {only !== undefined && (
          <p data-testid="refine-retired-service">
            <span className="text-fg">
              {t("refineRetired.configured", {
                provider: t(`engines.provider.${only.provider}`),
                model: only.model,
              })}
            </span>
            <span className="ml-3">
              {only.host === undefined
                ? t("engines.privacy.textLocal")
                : t("engines.privacy.textSent", { target: only.host })}
            </span>
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          {first === undefined ? (
            <Button
              size="sm"
              variant="primary"
              onClick={() => {
                onConfigure("groq");
              }}>
              {t("refineRetired.configureGroq")}
            </Button>
          ) : only !== undefined ? (
            <Button
              size="sm"
              variant="primary"
              loading={busy === "use"}
              disabled={busy !== undefined}
              onClick={() => {
                void use(only.provider);
              }}>
              {t("refineRetired.useConfigured", {
                provider: t(`engines.provider.${only.provider}`),
              })}
            </Button>
          ) : (
            <Menu
              label={t("refineRetired.chooseConfigured")}
              trigger={
                <>
                  {t("refineRetired.chooseConfigured")}
                  <Icon name="chevronDown" size={13} />
                </>
              }
              triggerClassName={buttonClass("primary", "sm")}
              disabled={busy !== undefined}
              data-testid="refine-retired-choose"
              sections={[
                {
                  items: configured.map((s) => ({
                    kind: "action",
                    id: s.provider,
                    label: t("refineRetired.configured", {
                      provider: t(`engines.provider.${s.provider}`),
                      model: s.model,
                    }),
                  })),
                },
              ]}
              onSelect={(id) => {
                const service = configured.find((s) => s.provider === id);
                if (service !== undefined) void use(service.provider);
              }}
            />
          )}
          <Button
            size="sm"
            variant="outline"
            onClick={() => {
              onConfigure();
            }}>
            {first === undefined
              ? t("refineRetired.chooseOther")
              : t("refineRetired.configureOther")}
          </Button>
          {/* Off already: only the scenes below still ask for the polish. */}
          {settings.engines.refine_enabled && (
            <Button
              size="sm"
              variant="outline"
              loading={busy === "off"}
              disabled={busy !== undefined}
              onClick={() => {
                void run("off", setPolishEnabled(backend, false), t("refineRetired.turnedOff"));
              }}>
              {t("refineRetired.recognitionOnly")}
            </Button>
          )}
          <Button
            size="sm"
            variant="text"
            icon="external"
            className="ml-1"
            onClick={() => {
              backend.guideOpen("groq", locale).catch(() => undefined);
            }}>
            {t("refineRetired.guide")}
          </Button>
        </div>
        {notice.scenes > 0 && (
          <p
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
            data-testid="refine-retired-scenes">
            {t("refineRetired.scenes", { n: notice.scenes })}
            <Button size="sm" variant="text" onClick={onOpenScenes}>
              {t("refineRetired.openScenes")}
            </Button>
          </p>
        )}
      </div>
    </Banner>
  );
}
