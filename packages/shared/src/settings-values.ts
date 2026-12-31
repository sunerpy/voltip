// The current values the settings catalogue shows (settings-catalog.ts): one short text per
// setting, read from `UiState` in the interface's language.
import { megabytesLabel } from "./audio-cache";
import { shortModel, languageOptions, outputLanguageName } from "./engine-drafts";
import { fallbackSettingsOf } from "./fallback";
import { type TFunction, type Translator, localeLabel } from "./i18n";
import type { MessageKey } from "./i18n";
import {
  activationLabel,
  formatCount,
  modelDisplayName,
  outputModeLabel,
  presetLabel,
  recordingSourceLabel,
  relayLabel,
  themeName,
} from "./labels";
import { mcpAddress } from "./mcp";
import { polishNeedsSetup, polishService, polishStatus, polishStatusText } from "./polish";
import { offers } from "./providers";
import {
  OVERLAY_COLORS,
  OVERLAY_LAYOUTS,
  OVERLAY_SIZES,
  OVERLAY_SURFACES,
  OVERLAY_TEXTS,
  OVERLAY_WAVES,
  type OverlayStyle,
  PROVIDER_IDS,
  type Platform,
  type ServePhase,
  type ServiceKind,
  type SoloCombo,
  type SoloKey,
  type UiState,
  defaultOverlayStyle,
  doneDwellMs,
  enginesReported,
  overlayStyleUses,
} from "./schema";
import { SYSTEM_THEMES } from "./themes";

type Value = (state: UiState, i18n: Translator) => string | undefined;

/** `开` / `关`. */
export function onOff(read: (state: UiState) => boolean): Value {
  return (state, { t }) => t(read(state) ? "common.on" : "common.off");
}

/** A shortcut, or `未设置`. */
export function shortcut(read: (state: UiState) => string | null | undefined): Value {
  return (state, { t }) => read(state) ?? t("settingsSearch.unset");
}

export function milliseconds(read: (state: UiState) => number): Value {
  return (state, { t }) => `${formatCount(read(state))} ${t("settings.hotkey.ms")}`;
}

/** `60` → 「1 小时」, `30` → 「30 分钟」: a recording length as the settings say it. */
export function minutesLabel(minutes: number, t: TFunction): string {
  return minutes >= 60 && minutes % 60 === 0
    ? t("settings.dictation.hours", { n: minutes / 60 })
    : t("settings.dictation.minutes", { n: minutes });
}

/** How the settings name a lone key on `platform` (the modifiers carry their platform's name:
 *  Option and Command on macOS, Win on Windows, Super elsewhere). */
export function soloKeyLabel(key: SoloKey, platform: Platform | undefined, t: TFunction): string {
  switch (key) {
    case "right_alt":
      return t(
        platform === "macos"
          ? "settings.hotkey.solo.key.right_alt_mac"
          : "settings.hotkey.solo.key.right_alt",
      );
    case "right_meta":
      return t(
        platform === "macos"
          ? "settings.hotkey.solo.key.right_meta_mac"
          : platform === "windows"
            ? "settings.hotkey.solo.key.right_meta_windows"
            : "settings.hotkey.solo.key.right_meta_linux",
      );
    default:
      return t(`settings.hotkey.solo.key.${key}`);
  }
}

/** A secret store's name as the user knows it (`UiState.secret_backend`). */
const KEY_STORES: ReadonlyMap<string, MessageKey> = new Map<string, MessageKey>([
  ["keychain", "settings.brief.privacy.backend.keychain"],
  ["credential-manager", "settings.brief.privacy.backend.credential-manager"],
  ["secret-service", "settings.brief.privacy.backend.secret-service"],
  ["android-keystore", "settings.brief.privacy.backend.android-keystore"],
  ["memory", "settings.brief.privacy.backend.memory"],
]);

export function keyStoreLabel(backend: string, t: TFunction): string {
  return t(KEY_STORES.get(backend) ?? "settings.brief.privacy.backend.unknown");
}

export const keyStore: Value = (s, { t }) => keyStoreLabel(s.secret_backend, t);

export const soloKey: Value = (s, { t }) =>
  s.settings.solo_key === null
    ? t("settings.hotkey.solo.off")
    : soloKeyLabel(s.settings.solo_key, s.identity?.platform, t);

/** One of the second keys of a translation and a question (docs/dictation.md §39.4), or `关闭`. */
export function soloCombo(read: (state: UiState) => SoloCombo | null | undefined): Value {
  return (state, { t }) => {
    const combo = read(state);
    return t(
      combo == null ? "settings.hotkey.modes.comboOff" : `settings.hotkey.modes.combo.${combo}`,
    );
  };
}

/** The language translations are written in now. */
export const translateTarget: Value = (s, { t }) =>
  outputLanguageName(s.settings.translate_target, t);

/** Whether the keys are the ones recommended for this computer (docs/dictation.md §39.5). */
export const recommendedKeys: Value = (s, { t }) =>
  t(
    s.recommended_keys
      ? "settings.hotkey.modes.recommendedInUse"
      : "settings.hotkey.modes.recommendedNotInUse",
  );

export const activation: Value = (s, { locale }) => activationLabel(s.settings.activation, locale);

export const phoneTalk: Value = (s, { t }) =>
  t(s.settings.phone_talk === "tap" ? "mobile.bubble.modeTap" : "mobile.bubble.modeHold");

export const recordingSource: Value = (s, { locale }) =>
  recordingSourceLabel(s.settings.recording.source, locale);

/** A chosen device is saved by its id, which some systems do not write for people: only the system
 *  default has words here. */
export const microphone: Value = (s, { t }) =>
  s.settings.microphone === null ? t("settings.microphone.followDefaultNone") : undefined;

export const outputDevice: Value = (s, { t }) =>
  s.settings.recording.output_device === null
    ? t("settings.microphone.outputDefaultNone")
    : undefined;

export const maxMinutes: Value = (s, { t }) => minutesLabel(s.settings.recording.max_minutes, t);

export const recognitionLanguage: Value = (s, { t }) => {
  const code = s.settings.engines.language ?? "";
  return languageOptions(t).find((o) => o.value === code)?.label ?? code;
};

export const chineseScript: Value = (s, { t }) => {
  const script = s.settings.engines.chinese_script;
  return t(`engines.chineseScript.${script === "as_is" ? "asIs" : script}`);
};

export const outputMode: Value = (s, { locale }) =>
  outputModeLabel(s.settings.engines.output_mode, locale);

export const inject: Value = (s, { t }) =>
  t(s.settings.engines.inject === "paste" ? "engines.inject.paste" : "engines.inject.clipboard");

export const clipboardAfter: Value = (s, { t }) =>
  t(`settings.dictation.clipboardAfter.${s.settings.engines.clipboard_after}`);

export const switchedWindow: Value = (s, { t }) =>
  t(
    s.settings.engines.switched_window === "copy_only"
      ? "settings.dictation.switched.copyOnly"
      : "settings.dictation.switched.pasteHere",
  );

/** 写入后保留提示 (docs/dictation.md §2): `关` when the pill closes at once, else how long it stays. */
export const doneDwell: Value = (s, { t }) => {
  const ms = doneDwellMs(s.settings.engines.done_dwell_ms);
  return ms === 0 ? t("common.off") : `${ms / 1000} ${t("settings.dictation.doneDwellUnit")}`;
};

export const outputLanguage: Value = (s, { t }) =>
  outputLanguageName(s.settings.engines.output_language, t);

export const preset: Value = (s, { locale }) =>
  presetLabel(s.settings.engines.refine_preset, s.presets, locale);

/** The names of the providers that offer `kind`, for the search. The built-in service is found under
 *  the recognition alone: the polish runs on the user's own services (docs/dictation.md §3.19). */
export function providerNames(kind: ServiceKind): (i18n: Translator) => string {
  return ({ t }) =>
    PROVIDER_IDS.filter((id) => offers(id, kind) && !(id === "builtin" && kind === "llm"))
      .map((id) => t(`engines.provider.${id}`))
      .join(" ");
}

function serviceText(
  provider: UiState["engines"]["llm_provider"],
  model: string,
  t: TFunction,
): string {
  if (provider === undefined) return t("settingsSearch.unset");
  const name = t(`engines.provider.${provider}`);
  return model.length > 0 ? `${name} · ${shortModel(model)}` : name;
}

/** `Groq · whisper-large-v3-turbo`: the selected recognition service and its model. */
export const speechService: Value = (s, { t }) =>
  serviceText(s.engines.asr_provider, s.engines.asr_model, t);

/** The selected AI service and its model; 待配置 in the model's place while it cannot run, and alone
 *  while none is chosen or the built-in one, which the app no longer has. */
export const refineService: Value = (s, { t }) => {
  const { llm_provider: provider, refine_model: model } = s.engines;
  if (!enginesReported(s.engines)) return undefined;
  if (!polishNeedsSetup(polishService(s.engines))) return serviceText(provider, model, t);
  const unset = t("polish.unset");
  return provider === undefined ? unset : `${t(`engines.provider.${provider}`)} · ${unset}`;
};

/** 「识别 Groq · whisper-large-v3 · 润色 …」: what recognises and what polishes, in one line. */
export const services: Value = (s, i18n) =>
  [["asr", speechService(s, i18n)] as const, ["llm", refineService(s, i18n)] as const]
    .flatMap(([kind, value]) =>
      value === undefined ? [] : [`${i18n.t(`usage.short.${kind}`)} ${value}`],
    )
    .join(" · ");

/** The AI polish's switch, or what the polish does instead (`polishStatus`): on with nothing to run
 *  it is not 「开」. */
export const polish: Value = (s, i18n) => {
  const status = polishStatus(s);
  if (status.state === "off") return i18n.t("common.off");
  return status.state === "ready" ? i18n.t("common.on") : polishStatusText(status, i18n).label;
};

export function fallback(field: "asr_fallback" | "llm_fallback"): Value {
  return (s, { t }) => {
    const { enabled, models } = fallbackSettingsOf(
      s.settings.engines,
      field === "asr_fallback" ? "asr" : "llm",
    );
    return enabled ? t("settingsSearch.models", { n: models.length }) : t("common.off");
  };
}

/** The build has local models to choose from (never the phone's). */
export function modelsWithChoice(s: UiState): boolean {
  return s.models.length > 0;
}

export const localModel: Value = (s, { locale }) => {
  const model = s.models.find((m) => m.id === s.settings.engines.local_model);
  return model === undefined ? undefined : modelDisplayName(model.id, model.name, locale);
};

export const computeDevice: Value = (s, { t }) =>
  t(`engines.compute.${s.settings.engines.local_device}`);

export const threads: Value = (s, { t }) => {
  const n = s.settings.engines.local_threads;
  return n == null ? t("engines.compute.auto") : String(n);
};

/** `3 / 5 启用`. */
export function enabledOf(
  list: readonly { enabled: boolean }[],
  { t }: Pick<Translator, "t">,
): string {
  return t("page.readout.enabledValue", {
    enabled: list.filter((x) => x.enabled).length,
    total: list.length,
  });
}

export const scenes: Value = (s, i18n) => enabledOf(s.scenes, i18n);

export const historyKeep: Value = (s, { t }) =>
  t("settings.brief.privacy.keepOption", { n: formatCount(s.settings.history.keep) });

export function keepsRecordings(s: UiState): boolean {
  return s.settings.history.enabled && s.settings.audio_cache.enabled;
}

export const recordingsLimit: Value = (s, { t }) =>
  t("settings.brief.privacy.recordings.limitOption", { n: s.settings.audio_cache.keep });

export const recordingsSize: Value = (s) => megabytesLabel(s.settings.audio_cache.max_mb);

export const phones: Value = (s, { t }) =>
  t("page.readout.phonesValue", {
    paired: s.devices.length,
    online: s.devices.filter((d) => d.connection.state === "online").length,
  });

export const relay: Value = (s, { t, locale }) =>
  s.settings.relay_enabled ? relayLabel(s.relay, locale).text : t("common.off");

export const proxy: Value = (s, { t }) => {
  const { mode, server } = s.settings.proxy;
  switch (mode) {
    case "system":
      return t("settings.network.modeSystem");
    case "off":
      return t("settings.network.modeOff");
    case "manual":
      return server ?? t("settings.network.modeManual");
  }
};

/** A local service's row: off, starting, failed, or the address it listens on. Both services take
 *  connections from this computer only (`127.0.0.1`), which the address says. */
export function listening(
  status: { phase: ServePhase; address?: string },
  t: TFunction,
): { tone: "ok" | "warn" | "danger" | "idle"; text: string } {
  switch (status.phase) {
    case "off":
      return { tone: "idle", text: t("settings.networkOverview.off") };
    case "starting":
      return { tone: "warn", text: t("settings.networkOverview.starting") };
    case "failed":
      return { tone: "danger", text: t("settings.networkOverview.failed") };
    case "running":
      return {
        tone: "ok",
        text: t("settings.networkOverview.listening", { address: hostPort(status.address) }),
      };
  }
}

/** `http://127.0.0.1:47840/v1` → `127.0.0.1:47840`. */
function hostPort(address: string | undefined): string {
  return /^https?:\/\/([^/]+)/.exec(address ?? "")?.[1] ?? "127.0.0.1";
}

export const serve: Value = (s, { t }) => listening(s.serve, t).text;

/** The MCP service's row; a running service whose status names no address is on the configured
 *  port, as its own page has it. */
export function mcpListening(s: UiState, t: TFunction): ReturnType<typeof listening> {
  return listening(
    s.mcp.phase === "running" && s.mcp.address === undefined
      ? { ...s.mcp, address: mcpAddress(s.settings.mcp.port) }
      : s.mcp,
    t,
  );
}

export const mcp: Value = (s, { t }) => mcpListening(s, t).text;

export const mcpAccess: Value = (s, { t }) => t(`settings.mcp.read.${s.settings.mcp.read}`);

/** Whether a home take can reach the user's Home Assistant (docs/dictation.md §36). */
export function homeSetUp(s: UiState): boolean {
  return s.settings.home.url !== undefined && s.home.token_saved;
}

export const smartHome: Value = (s, { t }) =>
  t(homeSetUp(s) ? "settings.networkOverview.homeSet" : "settings.networkOverview.homeUnset");

export const interfaceLanguage: Value = (s, { t }) => localeLabel(s.settings.locale, t);

export const theme: Value = (s, { t, locale }) =>
  s.settings.follow_system_theme
    ? t("settings.appearance.followSystem")
    : themeName(s.settings.theme, locale);

export const systemThemePair: Value = (s, { locale }) => {
  const { light, dark } = SYSTEM_THEMES[s.settings.system_theme_pair];
  return `${themeName(light, locale)} / ${themeName(dark, locale)}`;
};

export const overlay: Value = (s, { t }) => {
  if (s.settings.overlay === "off") return t("settings.appearance.overlayOff");
  if (s.settings.overlay_position !== undefined) return t("settings.appearance.overlayCustom");
  return t(
    s.settings.overlay === "top"
      ? "settings.appearance.overlayTop"
      : "settings.appearance.overlayBottom",
  );
};

/** A choice about the look of the pill (docs/dictation.md §39.6) and what it can be. */
export interface OverlayStyleRow {
  field: keyof OverlayStyle;
  label: MessageKey;
  options: { value: string; label: string }[];
}

/** The look of the pill, one row per choice that changes something with the others as they are, for
 *  the settings page and the search. A colour of the user's own, which the list does not have,
 *  comes last while it is the one in use. */
export function overlayStyleRows(style: OverlayStyle, t: TFunction): OverlayStyleRow[] {
  const named = (OVERLAY_COLORS as readonly string[]).includes(style.color);
  const rows: OverlayStyleRow[] = [
    {
      field: "layout",
      label: "settings.appearance.overlayStyle.layout",
      options: OVERLAY_LAYOUTS.map((value) => ({
        value,
        label: t(`settings.appearance.overlayStyle.layouts.${value}`),
      })),
    },
    {
      field: "wave",
      label: "settings.appearance.overlayStyle.wave",
      options: OVERLAY_WAVES.map((value) => ({
        value,
        label: t(`settings.appearance.overlayStyle.waves.${value}`),
      })),
    },
    {
      field: "color",
      label: "settings.appearance.overlayStyle.color",
      options: [
        ...OVERLAY_COLORS.map((value) => ({
          value: value as string,
          label: t(`settings.appearance.overlayStyle.colors.${value}`),
        })),
        ...(named
          ? []
          : [
              {
                value: style.color,
                label: t("settings.appearance.overlayStyle.customColor", { color: style.color }),
              },
            ]),
      ],
    },
    {
      field: "surface",
      label: "settings.appearance.overlayStyle.surface",
      options: OVERLAY_SURFACES.map((value) => ({
        value,
        label: t(`settings.appearance.overlayStyle.surfaces.${value}`),
      })),
    },
    {
      field: "size",
      label: "settings.appearance.overlayStyle.size",
      options: OVERLAY_SIZES.map((value) => ({
        value,
        label: t(`settings.appearance.overlayStyle.sizes.${value}`),
      })),
    },
    {
      field: "text",
      label: "settings.appearance.overlayStyle.text",
      options: OVERLAY_TEXTS.map((value) => ({
        value,
        label: t(`settings.appearance.overlayStyle.texts.${value}`),
      })),
    },
  ];
  return rows.filter((row) => overlayStyleUses(style, row.field));
}

/** The settings page shows this choice about the pill's look now. */
export function overlayUses(field: keyof OverlayStyle): (state: UiState) => boolean {
  return (s) => overlayStyleUses(s.settings.overlay_style ?? defaultOverlayStyle(), field);
}

export function overlayStyle(field: keyof OverlayStyle): Value {
  return (s, { t }) => {
    const style = s.settings.overlay_style ?? defaultOverlayStyle();
    const row = overlayStyleRows(style, t).find((r) => r.field === field);
    return row?.options.find((o) => o.value === style[field])?.label;
  };
}
