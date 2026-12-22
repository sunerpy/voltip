import {
  type DeviceView,
  type EngineStatus,
  type RelayStatus,
  type Translator,
  type UiState,
  engineReady,
  formatCount,
  enginesReported,
  modelDisplayName,
  platformLabel,
  polishStatus,
  polishStatusText,
  relayLabel,
  shortModel,
  zhT,
} from "@voltip/shared";
import type { ToolbarReadout } from "@voltip/ui";
import { type BackgroundRoute, HOME_ROUTE, type Route } from "../app/router";

/** `Qwen/Qwen3-ASR-1.7B` → `Qwen3-ASR-1.7B` (`@voltip/shared`, which the phone's pages use too). */
export { shortModel };

export interface PageMeta {
  title: string;
  readouts: ToolbarReadout[];
}

/** Title-bar readout for the resolved recognition (`state.engines`), or a pending marker before
 *  the core reported. The model with a lamp that follows `asr_ready`; on-device a `本机` tag; the
 *  tooltip names the provider (never the built-in service's host) and why it cannot run. */
export function engineReadout(engines: EngineStatus, i18n: Translator = zhT): ToolbarReadout {
  const { t, locale } = i18n;
  if (!enginesReported(engines))
    return {
      label: t("shell.readout.engine"),
      value: t("shell.readout.waitingCore"),
      lamp: "idle",
    };
  const ready = engineReady(engines);
  const provider = t(`engines.provider.${engines.asr_provider}`);
  const state = ready
    ? t("engines.ready")
    : t(`engines.issue.${engines.asr_issue ?? "unavailable"}`);
  if (engines.asr_provider === "local") {
    // The core's display name (zh) or the dictionary's name by id under en.
    const model = modelDisplayName(engines.local_model ?? "", engines.asr_model, locale);
    return {
      label: t("shell.readout.engine"),
      value: model,
      lamp: ready ? "ok" : "danger",
      badge: t("shell.readout.local"),
      title: t("shell.readout.providerTitle", { provider, model, state }),
    };
  }
  return {
    label: t("shell.readout.engine"),
    value: shortModel(engines.asr_model),
    lamp: ready ? "ok" : "danger",
    title: t("shell.readout.providerTitle", { provider, model: engines.asr_model, state }),
  };
}

/** AI 与模型 › 语音模型's readouts: the recognition provider and how the text is inserted. */
function speechReadouts(engines: EngineStatus, i18n: Translator): ToolbarReadout[] {
  const { t } = i18n;
  return [
    engineReadout(engines, i18n),
    {
      label: t("page.readout.inject"),
      value:
        engines.inject === "paste"
          ? t("page.readout.injectPaste")
          : t("page.readout.injectClipboard"),
    },
  ];
}

/** AI 与模型 › AI 模型's readouts: whether the clean-up runs, and on which model, or what a take gets
 *  instead (`polishStatus`, docs/dictation.md §3.19). */
function aiReadouts(state: UiState, i18n: Translator): ToolbarReadout[] {
  const { t } = i18n;
  const { engines } = state;
  const status = polishStatus(state);
  const label = t("page.readout.polish");
  if (status.state === "off") return [{ label, value: t("page.readout.polishOff"), lamp: "idle" }];
  if (status.state === "ready" || !enginesReported(engines))
    return [
      {
        label,
        value: t("page.readout.polishOn", { model: shortModel(engines.refine_model) }),
        lamp: "ok",
      },
    ];
  const { label: value, detail: title } = polishStatusText(status, i18n);
  return [{ label, value, title, lamp: "warn" }];
}

/** Title-bar readout for the microphone the native meter is on (`microphoneReadoutValue`). */
export function microphoneReadout(value: string, i18n: Translator = zhT): ToolbarReadout {
  return { label: i18n.t("shell.readout.microphone"), value };
}

function devicesReadouts(
  devices: readonly DeviceView[],
  relay: RelayStatus,
  i18n: Translator,
): ToolbarReadout[] {
  const { t, locale } = i18n;
  const online = devices.filter((d) => d.connection.state === "online").length;
  const link = relayLabel(relay, locale);
  return [
    {
      label: t("page.readout.phones"),
      value: t("page.readout.phonesValue", { paired: devices.length, online }),
      lamp: online > 0 ? "ok" : "idle",
    },
    {
      label: t("page.readout.relay"),
      value: link.text,
      lamp: link.tone === "neutral" ? "idle" : link.tone,
    },
  ];
}

const ONBOARDING_STEP_KEYS = ["permissions", "hotkey", "engine", "trial"] as const;

export interface PageMetaExtras {
  /** The microphone the native meter is on (`microphoneReadoutValue`), never a fixture. */
  microphone: string;
}

/** Title and human-readable readouts for each route. The settings and feedback dialogs float over
 *  `background`, so a dialog route describes that page, not itself. The title bar's subtitle shows
 *  only the speech model and the microphone (home: today's summary instead). */
export function pageMeta(
  route: Route,
  state: UiState,
  extras: PageMetaExtras,
  background: BackgroundRoute = HOME_ROUTE,
  i18n: Translator = zhT,
): PageMeta {
  const { t, locale } = i18n;
  switch (route.name) {
    case "home":
      return {
        title: t("page.title.home"),
        readouts: [engineReadout(state.engines, i18n), microphoneReadout(extras.microphone, i18n)],
      };
    case "history":
      return {
        title: t("page.title.history"),
        readouts: [
          {
            label: t("page.readout.history"),
            value: t("page.readout.historyValue", {
              n: formatCount(state.history_total),
              limit: formatCount(state.settings.history.keep),
            }),
            lamp: state.history_total > 0 ? "ok" : "idle",
          },
          { label: t("page.readout.storage"), value: "history.sqlite3", mono: true },
        ],
      };
    case "dictionary": {
      const enabled = state.dictionary.filter((e) => e.enabled).length;
      return {
        title: t("page.title.dictionary"),
        readouts: [
          engineReadout(state.engines, i18n),
          {
            label: t("page.readout.dictionary"),
            value: t("page.readout.enabledValue", { enabled, total: state.dictionary.length }),
            lamp: enabled > 0 ? "ok" : "idle",
          },
          { label: t("page.readout.storage"), value: "dictionary.json", mono: true },
        ],
      };
    }
    case "rules": {
      const enabled = state.rules.filter((r) => r.enabled).length;
      return {
        title: t("page.title.rules"),
        readouts: [
          {
            label: t("page.readout.rules"),
            value: t("page.readout.enabledValue", { enabled, total: state.rules.length }),
            lamp: enabled > 0 ? "ok" : "idle",
          },
          { label: t("page.readout.storage"), value: "rules.json", mono: true },
          engineReadout(state.engines, i18n),
        ],
      };
    }
    case "devices":
      return {
        title: t("page.title.devices"),
        readouts: devicesReadouts(state.devices, state.relay, i18n),
      };
    case "usage":
      return { title: t("page.title.usage"), readouts: [engineReadout(state.engines, i18n)] };
    case "speech":
      return {
        title: t("page.title.models"),
        readouts: speechReadouts(state.engines, i18n),
      };
    case "ai":
      return {
        title: t("page.title.models"),
        readouts: aiReadouts(state, i18n),
      };
    case "feedback":
    case "settings":
      return pageMeta(background, state, extras, HOME_ROUTE, i18n);
    // 设置's own window has no title bar of the shell; its header names the group.
    case "settings_window":
      return { title: t("settings.title"), readouts: [] };
    case "onboarding": {
      const stepKey = ONBOARDING_STEP_KEYS[route.step - 1];
      return {
        title: t("page.title.onboarding", { n: route.step }),
        readouts: [
          {
            label: t("page.readout.step"),
            value: t("page.readout.stepValue", {
              n: route.step,
              name: stepKey ? t(`onboarding.steps.${stepKey}`) : "",
            }),
          },
          {
            label: t("page.readout.system"),
            value: state.identity
              ? platformLabel(state.identity.platform, locale)
              : t("common.unknown"),
          },
        ],
      };
    }
    case "overlay":
      return {
        title: t("page.title.overlay"),
        readouts: [
          {
            label: t("page.readout.position"),
            // docs/dictation.md §38: a pill dragged somewhere reads as its own place.
            value: t(
              `page.readout.overlay.${state.settings.overlay !== "off" && state.settings.overlay_position !== undefined ? "custom" : state.settings.overlay}`,
            ),
            mono: true,
          },
          engineReadout(state.engines, i18n),
        ],
      };
    case "notfound":
      return { title: t("page.title.notfound"), readouts: [] };
  }
}
