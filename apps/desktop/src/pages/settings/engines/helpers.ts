import {
  DEFAULT_LOCALE,
  type EngineSettings,
  type EngineStatus,
  type LiveSource,
  type Locale,
  MODEL_TIERS,
  type ModelInstallState,
  type ModelState,
  type ModelTier,
  type ProviderId,
  type TFunction,
  isRecognitionModel,
  isStreamingModel,
  modelDescription as sharedModelDescription,
  previewSourceName,
  zhT,
  localeFormat,
} from "@voltip/shared";
import type { BadgeTone } from "@voltip/ui";

export {
  LANGUAGE_CODES,
  type ProviderDraft,
  applyProviderDraft,
  checkProviderDraft,
  languageOptions,
  modelChoices,
  probeText,
  providerDraft,
  providersFor,
  serviceTarget,
  withProvider,
} from "@voltip/shared";

// ---- local models (docs/dictation.md §10) ----------------------------------------------------

/** `239549735` → `239.5 MB`; below a megabyte the kilobytes (`315.9 KB`). */
export function formatBytes(bytes: number): string {
  if (bytes >= 1_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000).toFixed(1)} KB`;
}

/** Download progress as a fraction in 0..1 (`0` for an unknown total). */
export function downloadFraction(state: ModelInstallState): number {
  if (state.kind !== "downloading" || state.total <= 0) return 0;
  return Math.min(1, state.received / state.total);
}

export type StateTone = "ok" | "warn" | "idle" | "danger" | "accent";

/** Badge text and tone for one model's install state (the download percentage while streaming). */
export function modelStateCell(
  state: ModelInstallState,
  t: TFunction = zhT.t,
): { tone: StateTone; text: string } {
  switch (state.kind) {
    case "installed":
      return { tone: "ok", text: t("model.state.installed") };
    case "downloading":
      return {
        tone: "warn",
        text: t("model.state.downloading", {
          percent: Math.round(downloadFraction(state) * 100),
        }),
      };
    case "verifying":
      return { tone: "accent", text: t("model.state.verifying") };
    case "not_installed":
      return { tone: "idle", text: t("model.state.not_installed") };
    case "failed":
      return { tone: "danger", text: t("model.state.failed") };
    case "import_incomplete":
      return { tone: "warn", text: t("model.state.import_incomplete") };
  }
}

/** Why a download failed, as the card says it: the problem of the package the model comes in in
 *  the interface's words (docs/dictation.md §29.12), else the core's message. */
export function modelFailureText(
  state: Extract<ModelInstallState, { kind: "failed" }>,
  t: TFunction = zhT.t,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const files = (names: readonly string[]) => names.join(localeFormat(locale).separator);
  switch (state.package?.kind) {
    case undefined:
      return state.message;
    case "broken":
      return t("model.package.broken");
    case "missing":
      return t("model.package.missing", { files: files(state.package.files) });
    case "mismatched":
      return t("model.package.mismatched", { files: files(state.package.files) });
  }
}

/** Lamp tone of `modelStateCell` → badge tone (idle has no lamp, so it is the neutral chip). */
export const STATE_BADGE_TONE: Readonly<Record<StateTone, BadgeTone>> = {
  ok: "ok",
  warn: "warn",
  idle: "neutral",
  danger: "danger",
  accent: "accent",
};

/** What the primary button on a model card does, per install state. `installed` is the streaming
 *  preview model once on disk: it is not a recognition model, so there is nothing to activate. */
export type ModelAction = "download" | "cancel" | "retry" | "use" | "current" | "installed";

export function modelAction(model: ModelState): ModelAction {
  switch (model.state.kind) {
    case "not_installed":
      return "download";
    case "downloading":
    case "verifying":
      return "cancel";
    case "failed":
      return "retry";
    // The manual download stays open below with what is missing; downloading still works.
    case "import_incomplete":
      return "download";
    case "installed":
      if (!isRecognitionModel(model)) return "installed";
      return model.active ? "current" : "use";
  }
}

/** The core's own catalogue text, localised by id when the dictionary knows the model. */
export function modelDescription(model: ModelState, locale: Locale = DEFAULT_LOCALE): string {
  return sharedModelDescription(model.id, model.description, locale);
}

/** Languages a model card shows before it folds the rest into「等」. */
export const CARD_LANGUAGES = 5;

/** The card's language badge: every language up to [`CARD_LANGUAGES`], else the first ones and
 *  「等」(`zh · en · ja · ko · yue 等`), with the rest in `title`. No count: the catalogue lists a
 *  model's main languages, not all of them (Qwen3-ASR lists 10 of its 30). A ten-language badge
 *  does not wrap and pushed the card out of its grid column (2026-09-27). */
export function languageSummary(
  languages: readonly string[],
  t: TFunction = zhT.t,
): { text: string | undefined; title: string | undefined } {
  if (languages.length <= CARD_LANGUAGES) return { text: languages.join(" · "), title: undefined };
  return {
    text: t("model.moreLanguages", { shown: languages.slice(0, CARD_LANGUAGES).join(" · ") }),
    title: t("model.allLanguages", { languages: languages.join(", ") }),
  };
}

/** `sense_voice` → `SenseVoice`, `transcribe_cpp` → `transcribe.cpp`. */
export function modelEngineLabel(engine: ModelState["engine"], t: TFunction = zhT.t): string {
  return t(`model.engine.${engine}`);
}

/** Display order of the product tiers (docs/dictation.md §10): 均衡 → 高精度 → 轻量; the streaming
 *  tier is shown in its own block, never among the recognition models. */
export const TIER_ORDER: readonly ModelTier[] = MODEL_TIERS;

/** The recognition models (`capabilities` includes `offline`) grouped by tier order, catalogue
 *  order within a tier (`轻量` before `轻量 · 中文`). */
export function offlineModelsByTier(models: readonly ModelState[]): ModelState[] {
  const offline = models.filter((m) => isRecognitionModel(m));
  return TIER_ORDER.flatMap((tier) => offline.filter((m) => m.tier === tier));
}

/** Where a model of the library is listed: the one in use, the ones on this computer, the rest. */
export type LibraryGroup = "inUse" | "downloaded" | "available";
export const LIBRARY_GROUPS: readonly LibraryGroup[] = ["inUse", "downloaded", "available"];

export function libraryGroup(model: Pick<ModelState, "active" | "state">): LibraryGroup {
  if (model.state.kind !== "installed") return "available";
  return model.active ? "inUse" : "downloaded";
}

/** The live-preview model (`capabilities: ["streaming"]`); `undefined` on a core without one. */
export function streamingModel(models: readonly ModelState[]): ModelState | undefined {
  return models.find((m) => isStreamingModel(m));
}

/** What the 实时预览 block says (docs/dictation.md §11.10): whose words the pill shows (`showing`,
 *  with the service standing in when one does, §3.5); nothing shown while a realtime model or the
 *  built-in service in a streaming mode still recognises the take (`hidden`: the provider's words
 *  are off); nothing while a fallback model taking whole recordings stands in for the realtime
 *  model, or any fallback model for the built-in service (`paused`, `builtIn` saying which, except
 *  for the built-in service in 整段输出 with its words off, which previews nothing anyway);
 *  本地模型预览 waiting for its model (`missing`); or off. */
export type LivePreviewState =
  | { kind: "showing"; source: LiveSource; provider?: ProviderId }
  | { kind: "paused"; builtIn?: true }
  | { kind: "hidden" | "missing" | "off" };

export function livePreviewState(
  settings: Pick<EngineSettings, "local_preview"> &
    Partial<Pick<EngineSettings, "provider_preview" | "output_mode">>,
  status: Pick<EngineStatus, "live_ready" | "live_source" | "preview_source" | "preview_provider"> &
    Partial<Pick<EngineStatus, "asr_provider">>,
): LivePreviewState {
  if (status.preview_source !== undefined)
    return {
      kind: "showing",
      source: status.preview_source,
      ...(status.preview_provider === undefined ? {} : { provider: status.preview_provider }),
    };
  // §3.5: the realtime model ran out and a model taking whole recordings only stands in for it,
  // or a fallback model stands in for the built-in service (2026-11-24); downloading a model would
  // not help. The built-in service in 整段输出 with its words off previews nothing anyway: the
  // switches say why (the review of 2026-11-24).
  const builtIn = status.live_source === "cloud";
  const idle =
    builtIn && settings.output_mode === "whole_take" && settings.provider_preview === false;
  if ((status.live_source === "stream" || builtIn) && !status.live_ready) {
    if (!idle)
      return status.asr_provider === "builtin"
        ? { kind: "paused", builtIn: true }
        : { kind: "paused" };
    return { kind: settings.local_preview ? "missing" : "off" };
  }
  // Nothing shows although 本地模型预览 is on: its model is not downloaded.
  if (settings.local_preview) return { kind: "missing" };
  // A realtime model, or the built-in service writing a streaming take, recognises unseen.
  const unseen = status.live_source === "stream" || status.live_source === "cloud";
  return { kind: unseen ? "hidden" : "off" };
}

/** The 实时预览 status line's text for `state`. */
export function livePreviewStateText(
  state: LivePreviewState,
  t: TFunction,
  locale: Locale,
): string {
  return state.kind === "showing"
    ? t("engines.livePreview.state.showing", {
        source: previewSourceName(state.source, state.provider, locale),
      })
    : state.kind === "paused" && state.builtIn
      ? t("engines.livePreview.state.pausedBuiltIn")
      : t(`engines.livePreview.state.${state.kind}`);
}

/** `Settings.engines` after picking a local model: on-device recognition with that model. */
export function activateLocalModel(current: EngineSettings, id: string): EngineSettings {
  return { ...current, asr_provider: "local", local_model: id };
}
