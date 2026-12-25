// The AI polish on every page of both apps (docs/dictation.md §3.19, docs/frontend.md §4): which
// services of the user's own could do it, and what happens to a take started now, also where that is
// not what the switch says. One reading of the status the core resolved and one set of words for it:
// the home pages, the title bar, the settings, the model pages and the phone's pages all say the
// same of the same state.
import { endpointHost, shortModel } from "./engine-drafts";
import { fallbackRows, fallbackStatusOf } from "./fallback";
import { type Translator, formatDateTime, zhT } from "./i18n";
import { modelDisplayName } from "./labels";
import {
  type EngineIssue,
  type EngineStatus,
  type MirrorProfile,
  type ProviderId,
  type Scene,
  type ServiceKind,
  type SwitchReason,
  type UiState,
  enginesReported,
} from "./schema";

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

/** The scene a page may name, and why it is the one: `picked` the user chose it for the takes to
 *  come (the phone's talk card, `Settings.pinned_scene`), `matched` the newest take ran with it.
 *  Nothing else says which scene the next take gets, so otherwise there is none. */
export interface SceneInEffect {
  scene: Scene;
  from: "picked" | "matched";
}

type SceneSource = Pick<UiState, "scenes" | "dictation" | "identity"> & {
  settings: Pick<UiState["settings"], "pinned_scene">;
};

export function sceneInEffect(state: SceneSource): SceneInEffect | undefined {
  const byId = (id: string | undefined) =>
    id === undefined ? undefined : state.scenes.find((s) => s.id === id);
  // Only a phone runs its takes with a picked scene, even one that is switched off; a computer
  // always goes by the application in front (docs/dictation.md §18.11).
  const platform = state.identity?.platform;
  if (platform === "android" || platform === "ios") {
    const picked = byId(state.settings.pinned_scene);
    return picked === undefined ? undefined : { scene: picked, from: "picked" };
  }
  const matched = byId(state.dictation.context?.scene?.id);
  return matched?.enabled === true ? { scene: matched, from: "matched" } : undefined;
}

/** The selected model, and the one doing its requests while a fallback stands in for it. */
export interface StandIn {
  selected: { provider: ProviderId; model: string };
  used: { provider: ProviderId; model: string };
  reason: SwitchReason | undefined;
  /** When the selected model is asked again. */
  retryAtMs: number;
}

/** The fallback model standing in for `kind`'s selected one now (docs/dictation.md §3.5, §3.14);
 *  `undefined` while the selected one does its own requests. */
export function standInOf(engines: EngineStatus, kind: ServiceKind): StandIn | undefined {
  const { rows, active } = fallbackRows(engines, kind);
  const selected = rows.find((r) => r.index === "selected");
  // The selected model is passed over only until it is asked again.
  if (selected?.retryAtMs === undefined || active === undefined) return undefined;
  return {
    selected: { provider: selected.provider, model: selected.model },
    used: { provider: active.provider, model: active.model },
    reason: fallbackStatusOf(engines, kind).selected_retry_reason,
    retryAtMs: selected.retryAtMs,
  };
}

/** What the AI polish does with a take now. */
export type PolishState =
  /** The service chosen polishes. */
  | "ready"
  /** The user turned it off. */
  | "off"
  /** On, and the service chosen cannot run: `issue` says why. */
  | "unconfigured"
  /** On, and set to the built-in service, which has closed or is not in this build. */
  | "builtin_retired"
  /** On and ready, but 边说边输入 is in effect: the text goes in as it is recognised, neither
   *  polished nor translated. The mode in effect counts, not the one chosen: a 边说边输入 that runs
   *  as a whole take is polished (docs/dictation.md §12). */
  | "live_inject"
  /** A fallback model polishes for the one chosen (docs/dictation.md §3.5, §3.14). */
  | "stand_in";

/** `polishStatus`' reading. */
export interface PolishStatus {
  state: PolishState;
  /** The service chosen and its model; absent while none is. */
  provider?: ProviderId;
  model?: string;
  issue?: EngineIssue;
  /** `stand_in`: who polishes now, why, and when the one chosen is asked again. */
  standIn?: StandIn;
  /** The scene in effect has a switch of its own, which says otherwise than the global one; `state`
   *  stays what the global one leads to. `on` with nothing to run it polishes nothing either. */
  scene?: SceneInEffect & { on: boolean };
}

/** What the service chosen does with a take that asks for the polish. The switch is not looked at:
 *  voice edit and the presets use the service with the polish off as well. */
export function polishService(engines: EngineStatus): PolishStatus {
  const chosen =
    engines.llm_provider === undefined
      ? {}
      : { provider: engines.llm_provider, model: engines.refine_model };
  const issue = engines.refine_issue;
  if (issue === "builtin_retired") return { state: "builtin_retired", issue };
  if (issue !== undefined || !engines.refine_ready)
    return { state: "unconfigured", ...chosen, ...(issue === undefined ? {} : { issue }) };
  if (engines.effective_output_mode === "live_inject") return { state: "live_inject", ...chosen };
  const standIn = standInOf(engines, "llm");
  return standIn === undefined
    ? { state: "ready", ...chosen }
    : { state: "stand_in", ...chosen, standIn };
}

/** The one thing to say about the AI polish. The user's own switch comes first (off is off, set up
 *  or not), then what keeps it from running, then what takes its place. A scene that decides
 *  otherwise comes with it. */
export function polishStatus(state: SceneSource & Pick<UiState, "engines">): PolishStatus {
  const { engines } = state;
  const on = engines.refine_enabled;
  const effect = sceneInEffect(state);
  const override = effect?.scene.overrides.refine_enabled;
  const scene =
    effect !== undefined && typeof override === "boolean" && override !== on
      ? { scene: { ...effect, on: override } }
      : {};
  if (on) return { ...polishService(engines), ...scene };
  const { llm_provider: provider, refine_model: model } = engines;
  return { state: "off", ...(provider === undefined ? {} : { provider, model }), ...scene };
}

/** The AI polish of a computer as a phone shows it, from the settings it copied: whether the service
 *  chosen there can run, not what a take there would do. A computer released before it sent
 *  `refine_issue` leaves only a missing service to be seen. */
export function mirrorPolishStatus(profile: MirrorProfile): PolishStatus {
  const { llm_provider: provider, refine_model: model, refine_issue: issue } = profile;
  const chosen = provider === undefined ? {} : { provider, model };
  if (!profile.refine_enabled) return { state: "off", ...chosen };
  if (issue === "builtin_retired") return { state: "builtin_retired", issue };
  if (issue !== undefined || provider === undefined)
    return { state: "unconfigured", ...chosen, ...(issue === undefined ? {} : { issue }) };
  return { state: "ready", ...chosen };
}

/** Whether the pages offer 「配置 AI 服务」: something asks for the polish and nothing can run it.
 *  Off is the user's choice and is left alone. */
export function polishNeedsSetup(status: PolishStatus): boolean {
  return status.state === "unconfigured" || status.state === "builtin_retired";
}

/** Nothing can run a voice edit, a translation or a question, which need an AI service whatever the
 *  switch of the polish says (docs/dictation.md §19.4, §39). `false` before the core has reported. */
export function aiServiceMissing(engines: EngineStatus): boolean {
  return enginesReported(engines) && polishNeedsSetup(polishService(engines));
}

/** Why a take that asks for the polish would not get it: the service's status while the switch, or
 *  the scene in effect, asks for it and nothing can run it. `undefined` otherwise, and before the
 *  core has reported. */
export function polishGap(state: SceneSource & Pick<UiState, "engines">): PolishStatus | undefined {
  const { engines } = state;
  if (!enginesReported(engines)) return undefined;
  const status = polishStatus(state);
  if (status.state === "off" && status.scene?.on !== true) return undefined;
  const service = polishService(engines);
  return polishNeedsSetup(service) ? service : undefined;
}

/** `polishStatus` in words: the short state, and the line that goes with it. */
export function polishStatusText(
  status: PolishStatus,
  i18n: Translator = zhT,
): { label: string; detail: string } {
  const { t } = i18n;
  const name = (provider: ProviderId) => t(`engines.provider.${provider}`);
  const { provider, model = "", issue, standIn } = status;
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
        return standIn === undefined ? "" : standInLine(standIn, [], i18n);
      case "off":
      case "builtin_retired":
      case "live_inject":
        return t(`polish.detail.${status.state}`);
    }
  };
  return { label: t(`polish.state.${status.state}`), detail: detail() };
}

/** The preferred model, the one in use, why, and when the preferred one is asked again. */
function standInLine(
  { selected, used, reason, retryAtMs }: StandIn,
  models: UiState["models"],
  { t, locale }: Translator,
): string {
  const name = ({ provider, model }: { provider: ProviderId; model: string }) => {
    const local = provider === "local" ? models.find((m) => m.id === model) : undefined;
    return local === undefined ? shortModel(model) : modelDisplayName(local.id, local.name, locale);
  };
  const text = t(
    reason === "quota"
      ? "settings.models.standInQuota"
      : reason === "outage"
        ? "settings.models.standInOutage"
        : "settings.models.standIn",
    { preferred: name(selected), used: name(used) },
  );
  const time = formatDateTime(locale, retryAtMs, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
  return `${text} · ${t("settings.models.retry", { time })}`;
}

/** While a fallback model does the requests of `kind`'s selected one, that in one line. */
export function standInText(
  state: Pick<UiState, "engines" | "models">,
  kind: ServiceKind,
  i18n: Translator,
): string | undefined {
  const standIn = standInOf(state.engines, kind);
  return standIn === undefined ? undefined : standInLine(standIn, state.models, i18n);
}

/** What is wrong with the service that does `kind`'s requests, or which model stands in for it, for
 *  its row in the settings; `undefined` while there is nothing to say. The AI service's words are
 *  `polishStatusText`'s. */
export function serviceNote(
  state: Pick<UiState, "engines" | "models">,
  kind: ServiceKind,
  i18n: Translator,
): string | undefined {
  const { engines } = state;
  if (enginesReported(engines)) {
    if (kind === "llm") {
      const service = polishService(engines);
      if (polishNeedsSetup(service)) return polishStatusText(service, i18n).detail;
    } else if (!engines.asr_ready)
      return i18n.t("settings.models.notReady", {
        issue: i18n.t(`engines.issue.${engines.asr_issue ?? "unavailable"}`),
      });
  }
  return standInText(state, kind, i18n);
}
