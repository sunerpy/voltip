import {
  enginesReported,
  isBuiltinPreset,
  polishNeedsSetup,
  polishStatus,
  polishStatusText,
  presetLabel,
} from "@voltip/shared";
import {
  Icon,
  Toggle,
  UsageInline,
  useBackend,
  useI18n,
  useServiceUsage,
  useUiState,
} from "@voltip/ui";
import { AI_ROUTE, useRouter } from "../../app/router";
import { serviceTarget } from "../../pages/settings/engines/helpers";
import { shortModel } from "../../shell/page-meta";
import { PresetMenu } from "../presets/PresetMenu";
import { PolishModelMenu } from "../switchers/SwitcherMenus";

/** A card's detail line (the clean-up's model) as a menu button. */
const DETAIL_MENU =
  "-mx-1 inline-flex min-w-0 items-center gap-1 rounded-control px-1 text-[12px] text-fg-muted transition-colors hover:bg-inset";

/** The way from a row of the 识别与润色 card to its page: 「配置 ›」, the arrow alone where the card
 *  is narrow (beside 听写 in a window of middling width). */
export function RowLink({
  label,
  onClick,
  "data-testid": testId,
}: {
  label: string;
  onClick: () => void;
  "data-testid"?: string;
}) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      data-testid={testId}
      className="inline-flex h-6 shrink-0 items-center gap-0.5 rounded-control px-0.5 text-[12px] font-medium text-accent-text transition-colors hover:text-accent-text-hover lg:max-xl:-mr-1 lg:max-xl:-ml-2">
      <span aria-hidden className="lg:max-xl:hidden">
        {t("home.engine.configureShort")}
      </span>
      <Icon name="chevronRight" size={14} />
    </button>
  );
}

/** The AI 润色 row of the home page's 识别与润色 card (docs/dictation.md §3.19): its switch, the
 *  preset and the model while a service is ready, and what the polish does now (`polishStatus`).
 *  With nothing to run it the row says 「待配置 · 仅识别」, and 「配置 AI 服务」 is its way to the
 *  services; turned off, it says so and recommends nothing. */
export function PolishRow() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const engines = state.engines;
  const usage = useServiceUsage("llm");
  const status = polishStatus(engines);
  const text = polishStatusText(status, t);
  // Until the core has reported there is nothing to ask for.
  const setup = enginesReported(engines) && polishNeedsSetup(status);
  const service = engines.refine_ready || !enginesReported(engines);
  const on = engines.refine_enabled;
  const presetId = state.settings.engines.refine_preset;
  const target = serviceTarget(engines.llm_provider, engines.refine_host, t);
  const metered =
    on && state.usage.builtin && engines.llm_provider === "builtin" && usage.tone !== "pending";
  return (
    <div
      className="mt-2.5 flex min-w-0 items-start gap-2.5"
      data-testid="home-polish"
      data-state={status.state}>
      <Icon name="wand" size={16} className="mt-1 shrink-0 text-primary" />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1 text-[14px] font-medium text-fg">
          <span className="shrink-0">{t("shell.polish.label")}</span>
          {service && (
            <>
              <span aria-hidden className="text-fg-subtle">
                ·
              </span>
              <PresetMenu
                data-testid="home-preset"
                title={on ? undefined : t("home.engine.refineOff")}
                triggerClassName="-mx-1 inline-flex min-w-0 items-center gap-1 rounded-control px-1 text-[14px] font-medium transition-colors hover:bg-inset"
                trigger={
                  <>
                    <span
                      className="truncate"
                      data-testid="home-engine-preset"
                      {...(isBuiltinPreset(presetId) ? {} : { "data-user-text": "" })}>
                      {presetLabel(presetId, state.presets, locale)}
                    </span>
                    <Icon name="chevronDown" size={12} className="text-fg-subtle" />
                  </>
                }
              />
            </>
          )}
        </div>
        {setup ? (
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 text-[12px]">
            <span className="text-warning" title={text.detail} data-testid="home-polish-state">
              {text.label}
            </span>
            <button
              type="button"
              data-testid="home-polish-setup"
              className="font-medium text-accent-text transition-colors hover:text-accent-text-hover"
              onClick={() => {
                // The service chosen lacks something: its own form; none is chosen: the page.
                navigate(
                  status.provider === undefined
                    ? AI_ROUTE
                    : { name: "ai", provider: status.provider },
                );
              }}>
              {t("polish.configure")}
            </button>
          </div>
        ) : (
          <div className="flex min-w-0 items-center gap-0.5 text-[12px] text-fg-muted">
            {status.state === "off" && (
              <span className="shrink-0" title={text.detail} data-testid="home-polish-state">
                {text.label}
                {service && (
                  <span aria-hidden className="mx-1.5">
                    ·
                  </span>
                )}
              </span>
            )}
            {service && (
              <PolishModelMenu data-testid="home-refine-model" triggerClassName={DETAIL_MENU} />
            )}
            {status.state === "live_inject" || status.state === "stand_in" ? (
              <span
                className="ml-1 truncate text-warning"
                title={text.detail}
                data-testid="home-polish-state">
                {text.label}
              </span>
            ) : metered ? (
              <UsageInline
                usage={usage}
                prefix="· "
                className="ml-0.5"
                data-testid="home-refine-usage"
              />
            ) : (
              on &&
              target !== undefined && (
                <span
                  className="truncate"
                  title={t("engines.privacy.textSent", { target })}
                  data-testid="home-privacy">
                  {t("home.engine.privacyText", { target })}
                </span>
              )
            )}
          </div>
        )}
      </div>
      <span className="mt-1 shrink-0" data-testid="home-refine-toggle">
        <Toggle
          checked={on}
          onChange={(refine_enabled) => {
            void backend.invoke("settings_set_engines", {
              engines: { ...state.settings.engines, refine_enabled },
            });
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
      {!setup && (
        <RowLink
          label={t("home.engine.configureLlm")}
          data-testid="home-configure-llm"
          onClick={() => {
            navigate(AI_ROUTE);
          }}
        />
      )}
    </div>
  );
}
