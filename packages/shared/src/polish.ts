// The AI polish on the pages (docs/dictation.md §3.19): which services of the user's own are ready
// to take over from the built-in one, and what the polish does now. Pure readings of the status the
// core resolved, shared by the desktop's and the phone's home and AI 模型 pages.
import { endpointHost } from "./engine-drafts";
import { fallbackRows, fallbackStatusOf } from "./fallback";
import { type TFunction, zhT } from "./i18n";
import type { EngineIssue, EngineStatus, ProviderId, SwitchReason } from "./schema";

/** A service of the user's own that could polish now (`configuredPolishServices`). */
export interface PolishService {
  provider: ProviderId;
  model: string;
  /** Where the text would go: the host of its address; absent for a service that runs on this
   *  device (Ollama). */
  host?: string;
}

/** The user's own services that are ready to polish — their credential and model in place, the
 *  built-in service left out — in the catalogue's order. The settings are not looked at: choosing
 *  one is the user's to do, a saved key alone switches nothing. */
export function configuredPolishServices(engines: EngineStatus): PolishService[] {
  return engines.providers.flatMap((p) => {
    const service = p.llm;
    if (service === undefined || service.issue !== undefined) return [];
    if (p.id === "builtin" || p.id === "local") return [];
    const host = p.on_device ? undefined : endpointHost(service.base_url ?? "");
    return [{ provider: p.id, model: service.model, ...(host === undefined ? {} : { host }) }];
  });
}

/** What the AI polish does with a take now. */
export type PolishState =
  /** The service chosen polishes. */
  | "ready"
  /** The user turned it off. */
  | "off"
  /** On, and the service chosen cannot run: `issue` says why. */
  | "unconfigured"
  /** On, and set to the built-in service, which the app no longer carries. */
  | "builtin_retired"
  /** On and ready, but 边说边输入 is in effect: the text goes in as it is recognised. */
  | "live_inject"
  /** A fallback model polishes for the one chosen (docs/dictation.md §3.5, §3.14). */
  | "stand_in";

/** `polishStatus`' reading of the engines' status. */
export interface PolishStatus {
  state: PolishState;
  /** The service chosen and its model; absent while none is. */
  provider?: ProviderId;
  model?: string;
  issue?: EngineIssue;
  /** `stand_in`: who polishes now, why, and when the one chosen is asked again. */
  standIn?: { provider: ProviderId; model: string };
  reason?: SwitchReason;
  retryAtMs?: number;
}

/** The one thing to say about the AI polish. The user's own switch comes first (off is off, set up
 *  or not), then what keeps it from running, then what takes its place. */
export function polishStatus(engines: EngineStatus): PolishStatus {
  const chosen =
    engines.llm_provider === undefined
      ? {}
      : { provider: engines.llm_provider, model: engines.refine_model };
  if (!engines.refine_enabled) return { state: "off", ...chosen };
  const issue = engines.refine_issue;
  if (issue === "builtin_retired") return { state: "builtin_retired", issue };
  if (issue !== undefined || !engines.refine_ready)
    return { state: "unconfigured", ...chosen, ...(issue === undefined ? {} : { issue }) };
  if (engines.effective_output_mode === "live_inject") return { state: "live_inject", ...chosen };
  const { active } = fallbackRows(engines, "llm");
  if (active !== undefined && active.index !== "selected") {
    const { selected_retry_at_ms: retryAtMs, selected_retry_reason: reason } = fallbackStatusOf(
      engines,
      "llm",
    );
    return {
      state: "stand_in",
      ...chosen,
      standIn: { provider: active.provider, model: active.model },
      reason: reason ?? "quota",
      ...(retryAtMs === undefined ? {} : { retryAtMs }),
    };
  }
  return { state: "ready", ...chosen };
}

/** Whether the pages offer 「配置 AI 服务」: something asks for the polish and nothing can run it.
 *  Off is the user's choice and is left alone. */
export function polishNeedsSetup(status: PolishStatus): boolean {
  return status.state === "unconfigured" || status.state === "builtin_retired";
}

/** `polishStatus` in words: the short state, and the line that goes with it. */
export function polishStatusText(
  status: PolishStatus,
  t: TFunction = zhT.t,
): { label: string; detail: string } {
  const name = (provider: ProviderId) => t(`engines.provider.${provider}`);
  const { provider, model = "", issue } = status;
  const detail = () => {
    switch (status.state) {
      case "ready":
        return provider === undefined
          ? ""
          : t("polish.detail.ready", { provider: name(provider), model });
      case "unconfigured":
        return provider === undefined
          ? t("polish.detail.noProvider")
          : t("polish.detail.unconfigured", {
              provider: name(provider),
              issue: t(`engines.issue.${issue ?? "unavailable"}`),
            });
      case "stand_in":
        return status.standIn === undefined || provider === undefined
          ? ""
          : t(`polish.detail.stand_in.${status.reason ?? "quota"}`, {
              selected: name(provider),
              provider: name(status.standIn.provider),
              model: status.standIn.model,
            });
      case "off":
      case "builtin_retired":
      case "live_inject":
        return t(`polish.detail.${status.state}`);
    }
  };
  return { label: t(`polish.state.${status.state}`), detail: detail() };
}
