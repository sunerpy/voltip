// One change to the engine settings (docs/frontend.md §3): what `settings_patch_engines` carries.
// The windows each hold a copy of the settings, and a copy that has not taken over the other
// window's change yet undid it when the whole block was written back for one switch. A patch
// names only what the user changed; the core puts it into the settings it holds.

import {
  type EngineSettings,
  type FallbackSettings,
  PROVIDER_IDS,
  type ProviderId,
  type ProviderSettings,
  type ServiceKind,
  engineSettingsSchema,
} from "./schema";

/** The fields a patch may take back to "not chosen" with `null`. */
type OptionalChoice =
  | "local_model"
  | "local_gpu"
  | "local_threads"
  | "language"
  | "output_language";

/** Some fields of `EngineSettings` with their new values. In `providers` an entry replaces that
 *  provider's settings and `null` removes them; the providers not named stay as they are. */
export type EngineSettingsPatch = {
  [K in Exclude<keyof EngineSettings, "providers" | OptionalChoice>]?: EngineSettings[K];
} & {
  [K in OptionalChoice]?: EngineSettings[K] | null;
} & {
  providers?: Partial<Record<ProviderId, ProviderSettings | null>>;
};

const FIELDS = new Set<string>(Object.keys(engineSettingsSchema.shape));

const NO_FALLBACK: FallbackSettings = { enabled: false, on_outage: false, models: [] };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Two JSON values the same; an absent field, `null` and `undefined` are one. */
function same(a: unknown, b: unknown): boolean {
  if (a === b || (a ?? null) === (b ?? null)) return true;
  if (Array.isArray(a) && Array.isArray(b))
    return a.length === b.length && a.every((item, i) => same(item, b[i]));
  if (!isRecord(a) || !isRecord(b)) return false;
  return Object.keys({ ...a, ...b }).every((key) => same(a[key], b[key]));
}

/** What a field that is not there holds: an optional choice none, the others their default. */
function absent(field: string): unknown {
  if (field === "asr_fallback" || field === "llm_fallback") return NO_FALLBACK;
  const defaults: Record<string, unknown> = engineSettingsSchema.parse({});
  return defaults[field] ?? null;
}

function providersPatch(
  before: EngineSettings["providers"] = {},
  after: EngineSettings["providers"] = {},
): Partial<Record<ProviderId, ProviderSettings | null>> {
  const patch: Partial<Record<ProviderId, ProviderSettings | null>> = {};
  for (const id of PROVIDER_IDS) {
    if (!same(before[id], after[id])) patch[id] = after[id] ?? null;
  }
  return patch;
}

/** The patch that makes `after` out of `before`: for a change whose new settings a helper works out
 *  (`withProvider`, `applyProviderDraft`, `withFallback`). A single switch names its field itself. */
export function enginePatch(before: EngineSettings, after: EngineSettings): EngineSettingsPatch {
  const patch: Record<string, unknown> = {};
  const [old, next]: Record<string, unknown>[] = [{ ...before }, { ...after }];
  for (const field of FIELDS) {
    if (same(old?.[field], next?.[field])) continue;
    patch[field] =
      field === "providers"
        ? providersPatch(before.providers, after.providers)
        : (next?.[field] ?? absent(field));
  }
  return patch;
}

/** `current` with `patch` in it, as the core does it (`EngineSettingsPatch::apply`): the mock
 *  backend's half. Throws on a field the settings do not have and on a value it cannot hold. */
export function applyEnginePatch(
  current: EngineSettings,
  patch: EngineSettingsPatch,
): EngineSettings {
  const next: Record<string, unknown> = { ...current };
  for (const [field, value] of Object.entries(patch)) {
    if (!FIELDS.has(field)) throw new Error(`settings_patch_engines: unknown field ${field}`);
    if (field === "providers") {
      const providers: Record<string, unknown> = { ...current.providers };
      for (const [id, entry] of Object.entries(value ?? {})) {
        if (entry === null) delete providers[id];
        else providers[id] = entry;
      }
      if (Object.keys(providers).length > 0) next[field] = providers;
      else delete next[field];
    } else if (value === null) delete next[field];
    else if (value !== undefined) next[field] = value;
  }
  return engineSettingsSchema.parse(next);
}

/** `provider` serving `kind` (设为当前). */
export function providerPatch(kind: ServiceKind, provider: ProviderId): EngineSettingsPatch {
  return kind === "asr" ? { asr_provider: provider } : { llm_provider: provider };
}

/** On-device recognition with the library's model `id` (使用此模型). */
export function localModelPatch(id: string): EngineSettingsPatch {
  return { ...providerPatch("asr", "local"), local_model: id };
}

/** `kind`'s fallback models (docs/dictation.md §3.5). */
export function fallbackPatch(kind: ServiceKind, fallback: FallbackSettings): EngineSettingsPatch {
  return kind === "asr" ? { asr_fallback: fallback } : { llm_fallback: fallback };
}
