// The provider cards' editing logic, shared by the desktop's engines pane and the phone's settings
// (user decision 2026-10-01: the phone configures its own providers): what a card's draft holds,
// how it folds into `EngineSettings` (`enginePatch` works out what is sent from it), the model
// choices, the checks before a save and the probe's answer as a line. Moved here from
// `apps/desktop/src/pages/settings/engines/helpers.ts`, which re-exports it.
import { zhT, type Messages, type TFunction } from "./i18n";
import type { Backend } from "./backend";
import { asrStreams, glossaryRoute } from "./providers";
import { isStreamingOutputMode, OUTPUT_LANGUAGE_SOURCE } from "./schema";
import type {
  ChatOptions,
  ChatThinking,
  EngineSettings,
  EngineStatus,
  LlmApi,
  OutputMode,
  ProbeReport,
  ProviderId,
  ProviderSettings,
  ProviderStatus,
  ReasoningEffort,
  ServiceKind,
  ServiceStatus,
  SiteId,
} from "./schema";

/** The providers that offer `kind` in this build, in display order. */
export function providersFor(status: EngineStatus, kind: ServiceKind): ProviderStatus[] {
  return status.providers.filter((p) => p[kind] !== undefined);
}

/** What one provider card edits for one service; `key` is never prefilled. `api` and
 *  `reasoning` belong to the custom provider's clean-up card alone (docs/dictation.md §3.7). */
export interface ProviderDraft {
  model: string;
  baseUrl: string;
  key: string;
  api?: LlmApi;
  /** `undefined` sends no effort. */
  reasoning?: ReasoningEffort;
  /** Only edits to the current Chat target travel with a save. */
  chat?: ChatDraft;
  /** A vendor whose credential has several fields edits it here instead of `key`. */
  credential?: CredentialDraft;
}

/** A credential of several fields as a form edits it (docs/dictation.md §3.15): the set chosen and
 *  what was typed in its fields. Nothing is prefilled: a stored value never reaches the interface. */
export interface CredentialDraft {
  set: string;
  fields: Readonly<Record<string, string>>;
}

/** The credential draft a form opens with for `provider`: the set of the stored credential, else
 *  the default set, every field empty; `undefined` for a vendor with a plain key. */
export function credentialDraft(
  provider: ProviderStatus,
  service: ServiceStatus | undefined,
): CredentialDraft | undefined {
  const sets = provider.credential ?? [];
  const first = sets[0];
  if (first === undefined) return undefined;
  const stored = storedSet(service);
  return { set: sets.find((s) => s.id === stored)?.id ?? first.id, fields: {} };
}

/** The set of the credential the user saved for `service`, if one is saved. */
function storedSet(service: ServiceStatus | undefined): string | undefined {
  const key = service?.key;
  return key?.set === true && key.source === "user" ? key.credential_set : undefined;
}

/** Why a credential draft cannot be saved, by the core's rule (`merge_credentials`): with the
 *  stored set chosen a blank field keeps its stored value; with another set, or none stored, every
 *  required field of the chosen set must be filled in. */
export function checkCredentialDraft(
  draft: CredentialDraft,
  provider: ProviderStatus,
  service: ServiceStatus | undefined,
  t: TFunction = zhT.t,
): string | undefined {
  const set = provider.credential?.find((s) => s.id === draft.set);
  if (set === undefined) return t("engines.check.missingKey");
  if (storedSet(service) === draft.set) return undefined;
  const missing = set.fields.filter((f) => f.required && typed(draft, f.id) === undefined);
  if (missing.length === 0) return undefined;
  return t("engines.credential.missing", {
    fields: missing
      .map((f) => credentialFieldLabel(f.id, t))
      .join(t("engines.credential.listSeparator")),
  });
}

/** The `provider_key_set` value of a credential draft: its set and the fields filled in, trimmed;
 *  `undefined` when none is (the stored credential stays as it is). */
export function credentialValue(draft: CredentialDraft): string | undefined {
  const fields = Object.keys(draft.fields).flatMap((id) => {
    const value = typed(draft, id);
    return value === undefined ? [] : [[id, value] as const];
  });
  if (fields.length === 0) return undefined;
  return JSON.stringify({ set: draft.set, ...Object.fromEntries(fields) });
}

/** The catalogue's credential fields, sets and vendors with a note on where they are found (the
 *  keys of `engines.credential`). */
const CREDENTIAL_FIELD_IDS = [
  "app_id",
  "api_key",
  "api_secret",
  "access_token",
  "secret_id",
  "secret_key",
] as const;
const CREDENTIAL_SET_IDS = ["api_key", "app_token"] as const;
const CREDENTIAL_HELP_IDS = [
  "volcengine_speech",
  "tencent",
  "iflytek",
  "iflytek_rtasr",
  "baidu",
] as const;

function oneOf<T extends string>(ids: readonly T[], id: string): id is T {
  return (ids as readonly string[]).includes(id);
}

/** A credential field's label (`engines.credential.<id>`); the id itself for one without. */
export function credentialFieldLabel(id: string, t: TFunction = zhT.t): string {
  return oneOf(CREDENTIAL_FIELD_IDS, id) ? t(`engines.credential.${id}`) : id;
}

/** A credential set's name (`engines.credential.set.<id>`); the id itself for one without. */
export function credentialSetLabel(id: string, t: TFunction = zhT.t): string {
  return oneOf(CREDENTIAL_SET_IDS, id) ? t(`engines.credential.set.${id}`) : id;
}

/** Where a vendor's credential fields are found, for one with several. */
export function credentialHelp(provider: ProviderId, t: TFunction = zhT.t): string | undefined {
  return oneOf(CREDENTIAL_HELP_IDS, provider)
    ? t(`engines.credential.help.${provider}`)
    : undefined;
}

/** A draft's field, trimmed, when it holds something. */
function typed(draft: CredentialDraft, id: string): string | undefined {
  const value = draft.fields[id]?.trim() ?? "";
  return value.length > 0 ? value : undefined;
}

/** What a form's save and 测试连接 send as the provider's credential: the fields of a credential
 *  of several fields, else the key typed; `undefined` when nothing was typed. */
export function draftSecret(draft: ProviderDraft): string | undefined {
  if (draft.credential !== undefined) return credentialValue(draft.credential);
  const key = draft.key.trim();
  return key.length > 0 ? key : undefined;
}

/** `draft` after a save: what was typed is cleared, the set chosen stays. */
export function clearedSecret(draft: ProviderDraft): ProviderDraft {
  return draft.credential === undefined
    ? { ...draft, key: "" }
    : { ...draft, key: "", credential: { set: draft.credential.set, fields: {} } };
}

/** Whether a card chooses its interface: the custom provider's clean-up (§3.7). */
export function choosesInterface(provider: ProviderId, kind: ServiceKind): boolean {
  return provider === "custom" && kind === "llm";
}

/** An empty model field removes the old override. The next request uses the first
 *  preset (custom endpoints and Ollama have none), even while the old model is in effect. */
export function draftModel(
  draft: ProviderDraft,
  service: ServiceStatus,
  kind: ServiceKind,
): string {
  return draft.model.trim() || (kind === "llm" ? (service.presets[0] ?? "") : service.model);
}

const TOKEN_LIMITS = ["4096", "8192", "16384", "32768"];

/** A key-free edit for one provider, endpoint and model. Keep unvalidated input as
 *  text until the user saves, including a custom limit that happens to equal a preset. */
export interface ChatDraft {
  provider: ProviderId;
  baseUrl: string;
  model: string;
  thinking: ChatThinking | undefined;
  limit: string;
  customTokens: string;
}

function sameTarget(row: ChatOptions, chat: Pick<ChatDraft, "baseUrl" | "model">): boolean {
  return row.base_url === chat.baseUrl && row.model === chat.model;
}

/** Read the pair the form would save, never the previous effective model or URL.
 *  Credentials, query and fragment data do not belong in a second setting or a lookup. */
export function chatDraft(
  settings: EngineSettings,
  provider: ProviderStatus,
  kind: ServiceKind,
  draft: ProviderDraft,
): ChatDraft | undefined {
  const service = provider.llm;
  if (kind !== "llm" || !service || provider.id === "builtin" || draft.api === "responses")
    return undefined;
  const model = draftModel(draft, service, kind);
  const baseUrl = (draft.baseUrl.trim() || service.default_base_url || "").replace(/\/+$/, "");
  if (
    !model ||
    Array.from(model).length > 512 ||
    Array.from(baseUrl).length > 2048 ||
    !/^https?:\/\/[^/?#@\\\s]+(?:\/[^?#\\\s]*)?$/.test(baseUrl) ||
    (typeof URL.canParse === "function" && !URL.canParse(baseUrl))
  )
    return undefined;
  const edit = draft.chat;
  if (edit?.provider === provider.id && edit.model === model && edit.baseUrl === baseUrl)
    return edit;
  const saved = settings.providers?.[provider.id]?.chat_options?.find((row) =>
    sameTarget(row, { baseUrl, model }),
  );
  const limit = saved?.max_tokens?.toString();
  const custom = limit !== undefined && !TOKEN_LIMITS.includes(limit);
  return {
    provider: provider.id,
    baseUrl,
    model,
    thinking: saved?.thinking,
    limit: custom ? "custom" : (limit ?? "auto"),
    customTokens: custom ? limit : "",
  };
}

export function automaticChat(chat: ChatDraft): ChatDraft {
  return { ...chat, thinking: undefined, limit: "auto", customTokens: "" };
}

export function chatTokenChoices(t: TFunction) {
  return [
    { value: "auto", label: t("engines.chat.auto") },
    ...TOKEN_LIMITS.map((value) => ({ value, label: value })),
    { value: "custom", label: t("engines.chat.custom") },
  ];
}

export function chatThinkingChoices(modes: ChatThinking[], t: TFunction) {
  return [
    { value: "auto" as const, label: t("engines.chat.auto") },
    ...modes.map((value) => ({ value, label: t(`engines.chat.mode.${value}`) })),
  ];
}

/** The local core owns model capabilities. An older answer cannot replace the
 *  choices of a newly selected model. The provider key never enters this query. */
export function loadChatThinking(
  backend: Backend,
  baseUrl: string,
  model: string,
  show: (modes: ChatThinking[]) => void,
): () => void {
  let current = true;
  void backend.chatThinkingOptions({ baseUrl, model }).then(
    (modes) => {
      if (current) show(modes);
    },
    () => undefined,
  );
  return () => {
    current = false;
  };
}

function manualChatLimit(chat: ChatDraft): number | undefined {
  const input = chat.limit === "custom" ? chat.customTokens.trim() : chat.limit;
  const limit = Number(input);
  return /^\d+$/.test(input) && limit >= 256 && limit <= 65536 ? limit : undefined;
}

/** A hint, separate from validation: the user can keep a small output budget.
 *  In automatic mode only warn if the core recognizes reasoning controls. */
export function chatReasoningWarning(chat: ChatDraft, modes: readonly ChatThinking[]): boolean {
  const limit = manualChatLimit(chat);
  const mayThink = chat.thinking === undefined ? modes.length > 0 : chat.thinking !== "off";
  return mayThink && limit !== undefined && limit < 2048;
}

export function chatDraftIssue(
  settings: EngineSettings,
  chat: ChatDraft | undefined,
  t: TFunction,
): string | undefined {
  if (!chat) return undefined;
  if (chat.limit !== "auto" && manualChatLimit(chat) === undefined)
    return t("engines.chat.invalidTokens");
  const rows = settings.providers?.[chat.provider]?.chat_options ?? [];
  if (
    (chat.limit !== "auto" || chat.thinking !== undefined) &&
    rows.length >= 64 &&
    !rows.some((row) => sameTarget(row, chat))
  )
    return t("engines.chat.tooMany");
  return undefined;
}

/** Change just this pair. An automatic pair takes up no space. */
function setChatOptions(current: ProviderSettings, chat: ChatDraft) {
  const rows = [...(current.chat_options ?? [])];
  const index = rows.findIndex((row) => sameTarget(row, chat));
  const limit = manualChatLimit(chat);
  if (chat.thinking === undefined && limit === undefined) {
    if (index < 0) return;
    rows.splice(index, 1);
  } else {
    const row: ChatOptions = { base_url: chat.baseUrl, model: chat.model };
    if (chat.thinking !== undefined) row.thinking = chat.thinking;
    if (limit !== undefined) row.max_tokens = limit;
    rows[index < 0 ? rows.length : index] = row;
  }
  if (rows.length > 0) current.chat_options = rows;
  else delete current.chat_options;
}

/** The draft a card opens with: the user's saved choices (never the presets, which are the
 *  placeholders) and an empty key. */
export function providerDraft(
  settings: EngineSettings,
  provider: ProviderId,
  kind: ServiceKind,
): ProviderDraft {
  const saved = settings.providers?.[provider];
  const draft: ProviderDraft = {
    model: (kind === "asr" ? saved?.asr_model : saved?.llm_model) ?? "",
    baseUrl: (kind === "asr" ? saved?.asr_url : saved?.llm_url) ?? "",
    key: "",
  };
  if (choosesInterface(provider, kind)) {
    draft.api = saved?.llm_api ?? "chat_completions";
    if (saved?.llm_reasoning !== undefined) draft.reasoning = saved.llm_reasoning;
  }
  return draft;
}

/** Fold one card's draft into the full `EngineSettings`; `enginePatch` names what it changed.
 *  Empty fields remove the override; a provider left without overrides leaves the map. */
export function applyProviderDraft(
  settings: EngineSettings,
  provider: ProviderId,
  kind: ServiceKind,
  draft: Pick<ProviderDraft, "model" | "baseUrl" | "api" | "reasoning">,
  chat?: ChatDraft,
): EngineSettings {
  const current: ProviderSettings = { ...settings.providers?.[provider] };
  const model = draft.model.trim();
  const url = draft.baseUrl.trim();
  const modelKey = kind === "asr" ? "asr_model" : "llm_model";
  const urlKey = kind === "asr" ? "asr_url" : "llm_url";
  if (model.length > 0) current[modelKey] = model;
  else delete current[modelKey];
  if (url.length > 0) current[urlKey] = url;
  else delete current[urlKey];
  if (kind === "llm" && draft.api !== "responses" && chat?.provider === provider)
    setChatOptions(current, chat);
  if (choosesInterface(provider, kind)) {
    // Chat completions is the default and is not written; the effort goes with Responses only.
    if (draft.api === "responses") current.llm_api = "responses";
    else delete current.llm_api;
    if (draft.api === "responses" && draft.reasoning !== undefined)
      current.llm_reasoning = draft.reasoning;
    else delete current.llm_reasoning;
  }
  const providers: Partial<Record<ProviderId, ProviderSettings>> = { ...settings.providers };
  if (Object.keys(current).length > 0) providers[provider] = current;
  else delete providers[provider];
  const next: EngineSettings = { ...settings };
  if (Object.keys(providers).length > 0) next.providers = providers;
  else delete next.providers;
  return next;
}

/** `settings` with `provider` serving `kind`. */
export function withProvider(
  settings: EngineSettings,
  kind: ServiceKind,
  provider: ProviderId,
): EngineSettings {
  return kind === "asr"
    ? { ...settings, asr_provider: provider }
    : { ...settings, llm_provider: provider };
}

/** The suggested models of a service: the one in effect, the presets, then `probed`, without
 *  duplicates. The title bar's quick menus offer these; the card's select also offers every model
 *  the provider lists (`modelOptions`). */
export function modelChoices(service: ServiceStatus, probed: readonly string[] = []): string[] {
  const out: string[] = [];
  for (const m of [service.model, ...service.presets, ...probed])
    if (m.length > 0 && !out.includes(m)) out.push(m);
  return out;
}

/** One option of a card's model select; `group` heads the options of one kind. */
export interface ModelOption {
  value: string;
  label: string;
  group?: string;
}

/** The options of a card's model select (docs/dictation.md §3.3): the model in effect and the
 *  presets, then `other` (其他模型…, for a select that has it), then, once the provider has listed
 *  its models (`ServiceStatus.listed`, or what a 测试连接 in the form found, `probed`), those as a
 *  group headed with their count, the count 测试连接 reports; a suggested model the provider lists
 *  shows twice. A list only ever adds options after the ones shown: WebKit's native select reports
 *  a choice by its position, so a list arriving while it is open must not move what it shows. */
export function modelOptions(
  service: ServiceStatus,
  probed: readonly string[] = [],
  t: TFunction = zhT.t,
  other?: ModelOption,
  realtime?: (model: string) => boolean,
): ModelOption[] {
  // docs/dictation.md §3.15: a recognition select marks the models that recognise while the take
  // is spoken.
  const label = (m: string) =>
    realtime?.(m) === true ? t("engines.field.modelRealtime", { model: m }) : m;
  const suggested = uniqueIds([service.model, ...service.presets]).map((m) =>
    modelOption(m, label(m)),
  );
  const offered = uniqueIds(probed.length > 0 ? probed : (service.listed ?? []));
  offered.sort();
  const group = t("engines.field.modelOffered", { n: offered.length });
  return [
    ...suggested,
    ...(other === undefined ? [] : [other]),
    ...offered.map((m) => modelOption(m, label(m), group)),
  ];
}

/** `ids` without blanks and repeats, in their order. */
function uniqueIds(ids: readonly string[]): string[] {
  return ids.filter((m, i) => m.length > 0 && ids.indexOf(m) === i);
}

function modelOption(model: string, label: string, group?: string): ModelOption {
  return group === undefined ? { value: model, label } : { value: model, label, group };
}

/** What a recognition model does with a take and with the dictionary (docs/dictation.md §3.15),
 *  as the provider cards, the model selects and the drawers say it: it recognises while the take
 *  is spoken (`realtime`, `AsrProtocol::streams` through `asrStreams`), the built-in service
 *  previews the take where the shell shows its preview (`preview`, §11.8), or the recording goes
 *  whole after release (`whole`); the dictionary's terms go as hot words, as a prompt, or nowhere
 *  (`GlossaryRoute::for_service` through `glossaryRoute`). */
export interface AsrAbilities {
  live: "realtime" | "preview" | "whole";
  glossary: "hotwords" | "prompt" | "not_supported";
}

/** `model`'s abilities at `url` for `provider`. `previews`: the shell shows a live preview while
 *  recording (the desktop, `CoreConfig.shows_live_preview`). The on-device models take no terms;
 *  their own cards describe them. */
export function asrAbilities(
  provider: ProviderId,
  url: string,
  model: string,
  previews = false,
): AsrAbilities {
  if (provider === "local") return { live: "whole", glossary: "not_supported" };
  const route = glossaryRoute(provider, url, model);
  const glossary = route === "hotwords" || route === "prompt" ? route : "not_supported";
  if (provider === "builtin") return { live: previews ? "preview" : "whole", glossary };
  return { live: asrStreams(provider, url, model) ? "realtime" : "whole", glossary };
}

/** Whether a recognition select marks `model` 边说边识别 for `provider` at `url`. */
export function realtimeModel(provider: ProviderId, url: string): (model: string) => boolean {
  return (model) => asrAbilities(provider, url, model).live === "realtime";
}

/** The abilities a recognition card names (docs/dictation.md §3.15): 边说边识别 when one of its
 *  models recognises while the take is spoken, 实时预览 on the built-in service where the shell
 *  shows its preview, 热词 when one of them receives the dictionary's terms. None on the on-device
 *  provider, whose model cards describe each model. */
export function asrCardAbilities(
  provider: ProviderStatus,
  previews = false,
  t: TFunction = zhT.t,
): string[] {
  const service = provider.asr;
  if (service === undefined || provider.id === "local") return [];
  const url = service.base_url ?? "";
  const models = uniqueIds([service.model, ...service.presets, ...(service.listed ?? [])]);
  const all = (models.length > 0 ? models : [""]).map((m) =>
    asrAbilities(provider.id, url, m, previews),
  );
  const out: string[] = [];
  if (all.some((a) => a.live === "realtime")) out.push(t("engines.ability.realtime"));
  else if (all.some((a) => a.live === "preview")) out.push(t("engines.ability.preview"));
  if (all.some((a) => a.glossary !== "not_supported")) out.push(t("engines.ability.hotwords"));
  return out;
}

/** What the shell's local model preview can do for a take the service gives no words of: nothing
 *  (`none`, a phone), nothing while 本地模型预览 is off (`off`), once the Live preview model is
 *  downloaded (`missing`), or now (`installed`). */
export type LocalPreview = "none" | "off" | "missing" | "installed";

/** The lines under a recognition drawer's model (docs/dictation.md §3.15): how `model` hears a
 *  take — a realtime model recognises it as it is spoken whatever the switches say, and the pill
 *  shows its words while 服务商的实时文字 (`providerPreview`) is on (§11.10); the built-in service
 *  recognises each sentence of a take in a streaming output mode (`outputMode`) whatever that
 *  switch says — and where the dictionary's terms go; for iFlytek dictation on a computer, that it
 *  settles one sentence per session, so 边说边输入 types at the release. */
export function asrAbilityHelp(
  provider: ProviderId,
  url: string,
  model: string,
  shell: {
    previews: boolean;
    providerPreview: boolean;
    localPreview: LocalPreview;
    /** The output mode a take with `provider` runs in (§12); a whole take when absent. */
    outputMode?: OutputMode;
  },
  t: TFunction = zhT.t,
): string[] {
  const { live, glossary } = asrAbilities(provider, url, model, shell.previews);
  // A shell without a live preview (the phone) shows no words, so the switch says nothing there.
  const shown = !shell.previews || shell.providerPreview;
  // §11.10: in the streaming output modes the built-in service writes the text sentence by
  // sentence; 服务商的实时文字 decides only whose words the pill shows.
  const sentences = live === "preview" && isStreamingOutputMode(shell.outputMode ?? "whole_take");
  const hears =
    live === "realtime"
      ? shown
        ? t("engines.ability.realtimeHelp")
        : t("engines.ability.realtimeHiddenHelp")
      : sentences
        ? shown
          ? t("engines.ability.streamingPreviewHelp")
          : shell.localPreview === "installed"
            ? t("engines.ability.streamingLocalHelp")
            : t("engines.ability.streamingHiddenHelp")
        : live === "preview" && shown
          ? t("engines.ability.previewHelp")
          : shell.localPreview === "installed"
            ? t("engines.ability.wholeLocalHelp")
            : shell.localPreview !== "none"
              ? t("engines.ability.wholePreviewHelp")
              : t("engines.ability.wholeHelp");
  const terms =
    glossary === "hotwords"
      ? t("engines.ability.hotwordsHelp")
      : glossary === "prompt"
        ? t("engines.ability.promptHelp")
        : t("engines.ability.noGlossaryHelp");
  // §12: iFlytek dictation settles a sentence only when its session ends (a 10 s pause or 55 s of
  // speech), so 边说边输入 types at the release; the phone types nothing.
  const sessions = provider === "iflytek" && shell.previews;
  return sessions ? [hears, terms, t("engines.ability.iflytekSentenceHelp")] : [hears, terms];
}

/** The line under a card's model select (docs/dictation.md §3.3): how many models the provider
 *  lists for this service (测试连接's count), or where the list's models come from. */
export function modelListHelp(
  provider: ProviderStatus,
  service: ServiceStatus,
  t: TFunction = zhT.t,
): string {
  if (provider.lists_models === false) return t("engines.field.modelHelpPresets");
  const n = service.listed?.length ?? 0;
  if (n > 0) return t("engines.field.modelListed", { n });
  return provider.key === "required"
    ? t("engines.field.modelHelp")
    : t("engines.field.modelHelpKeyless");
}

/** docs/dictation.md §3.2: the site a card's URL field points at — the default site while the
 *  field is empty, the site whose address it holds, or none for any other address (a proxy, a
 *  plan's own endpoint). `undefined` too for a vendor with one site. */
export function siteOf(service: ServiceStatus, baseUrl: string): SiteId | undefined {
  const sites = service.sites ?? [];
  const url = comparableUrl(baseUrl);
  if (sites.length === 0) return undefined;
  if (url.length === 0) return sites[0]?.id;
  return sites.find((site) => comparableUrl(site.base_url) === url)?.id;
}

/** What the URL field holds for `site`: nothing for the default site, whose address the catalogue
 *  keeps up to date, the site's address otherwise. */
export function siteUrl(service: ServiceStatus, site: SiteId): string {
  const sites = service.sites ?? [];
  const index = sites.findIndex((s) => s.id === site);
  return index <= 0 ? "" : (sites[index]?.base_url ?? "");
}

/** `https://API.example.com/v1/` and `https://api.example.com/v1` are one address. */
function comparableUrl(url: string): string {
  return url.trim().replace(/\/+$/, "").toLowerCase();
}

/** Client-side checks before a save (the core validates again). */
export function checkProviderDraft(
  draft: ProviderDraft,
  provider: ProviderStatus,
  kind: ServiceKind,
  t: TFunction = zhT.t,
): string | undefined {
  const service = provider[kind];
  const url = draft.baseUrl.trim();
  if (url.length > 0 && !HTTP_URL_PATTERN.test(url)) return t("engines.check.badUrl");
  if (url.length === 0 && service?.default_base_url === undefined)
    return t("engines.check.missingUrl");
  const credential = draft.credential ?? credentialDraft(provider, service);
  if (credential !== undefined) {
    const issue = checkCredentialDraft(credential, provider, service, t);
    if (issue !== undefined) return issue;
  } else if (provider.key === "required" && !service?.key.set && draft.key.trim().length === 0)
    return t("engines.check.missingKey");
  const model = service ? draftModel(draft, service, kind) : draft.model;
  if (model.trim().length === 0) return t("engines.check.missingModel");
  return undefined;
}

/** What stops 测试连接 before the core is asked (docs/dictation.md §3.15): a credential of several
 *  fields missing a field of the set shown, by `checkCredentialDraft`'s rule. Left blank, the
 *  stored set is tested. A single key is not checked here: blank, the core tests the saved key or
 *  answers that none is saved. */
export function checkProbeDraft(
  draft: ProviderDraft,
  provider: ProviderStatus,
  kind: ServiceKind,
  t: TFunction = zhT.t,
): string | undefined {
  const service = provider[kind];
  const credential = draft.credential ?? credentialDraft(provider, service);
  return credential === undefined
    ? undefined
    : checkCredentialDraft(credential, provider, service, t);
}

const HTTP_URL_PATTERN = /^https?:\/\/[^/\s]+/;

/** The probe answer as one line and a lamp tone. For a vendor that lists no models (`checked`)
 *  测试连接 checked the credential, and says so instead of counting the presets it returns. */
export function probeText(
  report: ProbeReport,
  t: TFunction = zhT.t,
  checked = false,
): { text: string; ok: boolean } {
  if (report.result === "ok")
    return {
      ok: true,
      text: checked
        ? t("engines.probeResult.okChecked", { ms: report.latency_ms ?? 0 })
        : t("engines.probeResult.ok", {
            n: report.models?.length ?? 0,
            ms: report.latency_ms ?? 0,
          }),
    };
  const reason = report.reason ?? "unreachable";
  const result = t(`engines.probeResult.${reason}`, { status: report.status ?? 0 });
  // docs/dictation.md §3.12: what the service said, so the user knows what to fix.
  const detail = report.detail?.trim();
  return {
    ok: false,
    text:
      detail === undefined || detail.length === 0
        ? result
        : t("engines.probeResult.withDetail", { result, detail }),
  };
}

/** Where a service sends its data, for the privacy lines: nothing for on-device, the built-in
 *  service by name (its host is never shown), a user endpoint by host. */
export function serviceTarget(
  provider: ProviderId | undefined,
  host: string,
  t: TFunction = zhT.t,
): string | undefined {
  if (provider === undefined || provider === "local") return undefined;
  if (provider === "builtin") return t("engines.provider.builtin");
  if (provider === "ollama") return undefined;
  return host.length > 0 ? host : t(`engines.provider.${provider}`);
}

/** `Qwen/Qwen3-ASR-1.7B` → `Qwen3-ASR-1.7B`: the model id without its vendor prefix. */
export function shortModel(model: string): string {
  const tail = model.split("/").at(-1) ?? model;
  return tail.length > 0 ? tail : model;
}

/** `https://api.groq.com/openai/v1` → `api.groq.com`, `http://127.0.0.1:11434/v1` →
 *  `127.0.0.1:11434`: the host and port of an http(s) address, without a user name; `undefined`
 *  for anything else. Unlike `labels.ts`' `hostOf`, a user name and password in the address never
 *  come out (React Native's `URL` throws on `host`, and its fallback would keep them). */
export function endpointHost(url: string): string | undefined {
  return /^https?:\/\/(?:[^@/?#\s]*@)?([^/?#\s]+)/i.exec(url.trim())?.[1];
}

/** The line under a provider card's name: the host its requests go to, or what it is when it has
 *  no address to show — the built-in service (its host is never shown), the on-device models, and
 *  a custom endpoint not filled in yet. */
export function providerTagline(
  provider: ProviderStatus,
  kind: ServiceKind,
  t: TFunction = zhT.t,
): string {
  if (provider.id === "builtin") return t("engines.tagline.builtin");
  if (provider.id === "local") return t("engines.tagline.local");
  const url = provider[kind]?.base_url;
  return (url === undefined ? undefined : endpointHost(url)) ?? t("engines.tagline.custom");
}

export type ProviderBadgeTone = "accent" | "ok" | "warn";

/** What a provider card says of one service: 使用中 on the one in use, then why it cannot run, or
 *  就绪 on one that can and is not in use. */
export function providerBadges(
  service: ServiceStatus,
  t: TFunction = zhT.t,
): { tone: ProviderBadgeTone; text: string }[] {
  const out: { tone: ProviderBadgeTone; text: string }[] = [];
  if (service.active) out.push({ tone: "accent", text: t("engines.inUse") });
  if (service.issue !== undefined)
    out.push({ tone: "warn", text: t(`engines.issue.${service.issue}`) });
  else if (!service.active) out.push({ tone: "ok", text: t("engines.ready") });
  return out;
}

/** What a service still needs before it can run, as the field of its form that takes it: the key,
 *  the address, a model, or, for the on-device provider, a downloaded one. */
export type MissingField = "key" | "url" | "model" | "local_model";

/** The field to fill in before `service` can serve; `undefined` when it can, or when nothing in its
 *  form would help (a service this build does not carry). */
export function missingField(
  service: Pick<ServiceStatus, "issue"> | undefined,
): MissingField | undefined {
  switch (service?.issue) {
    case "key_missing":
      return "key";
    case "url_missing":
      return "url";
    case "model_missing":
      return "model";
    case "model_not_installed":
      return "local_model";
    case "unavailable":
    case "no_provider":
    case "builtin_retired":
    case undefined:
      return undefined;
  }
}

/** Where a provider stands for one service: the one in use, a fallback model's, one the user has
 *  filled something in for (or that needs nothing), or one never set up. */
export type ProviderStanding = "in_use" | "listed" | "set_up" | "untouched";

export function providerStanding(
  provider: ProviderStatus,
  kind: ServiceKind,
  settings: EngineSettings,
): ProviderStanding {
  const service = provider[kind];
  if (service?.active === true) return "in_use";
  const fallback = kind === "asr" ? settings.asr_fallback : settings.llm_fallback;
  if (fallback?.models.some((m) => m.provider === provider.id) === true) return "listed";
  const saved = settings.providers?.[provider.id];
  const filled =
    kind === "asr"
      ? [saved?.asr_model, saved?.asr_url]
      : [saved?.llm_model, saved?.llm_url, saved?.llm_api];
  // The app's own models need nothing filled in: they are downloaded.
  return provider.id === "local" ||
    service?.issue === undefined ||
    service.key.source === "user" ||
    filled.some((value) => value !== undefined)
    ? "set_up"
    : "untouched";
}

/** A card's badge: `muted` is plain text, for what asks nothing of the user. */
export type ProviderCardBadge = { tone: ProviderBadgeTone | "neutral" | "muted"; text: string };

/** What a card among many says of its service: only the provider in use and the fallback models'
 *  warn about what is missing; one that is set up says it quietly, and one never set up is 未配置. */
export function providerCardBadges(
  provider: ProviderStatus,
  kind: ServiceKind,
  settings: EngineSettings,
  t: TFunction = zhT.t,
): ProviderCardBadge[] {
  const service = provider[kind];
  if (service === undefined) return [];
  const badges = providerBadges(service, t);
  switch (providerStanding(provider, kind, settings)) {
    case "in_use":
    case "listed":
      return badges;
    case "set_up":
      return badges.map((b) => (b.tone === "warn" ? { ...b, tone: "neutral" } : b));
    case "untouched":
      return missingField(service) === undefined
        ? badges.map((b) => (b.tone === "warn" ? { ...b, tone: "muted" } : b))
        : [{ tone: "muted", text: t("engines.notSetUp") }];
  }
}

export const LANGUAGE_CODES = ["", "zh", "en", "yue", "ja", "ko"] as const;

/** Recognition language hints: the auto-detect label is localized, the language names are their own. */
export function languageOptions(t: TFunction = zhT.t): { value: string; label: string }[] {
  return LANGUAGE_CODES.map((value) => ({
    value,
    label: value === "" ? t("language.auto") : t(`language.${value}`),
  }));
}

/** The languages 输出语言 offers (docs/dictation.md §21.7), in the list's order. */
export const OUTPUT_LANGUAGE_CODES = ["zh", "en", "ja", "ko", "fr", "de", "es"] as const;
export type OutputLanguageCode = (typeof OUTPUT_LANGUAGE_CODES)[number];

/** An output language's name: the language's own for the listed codes (中文 · zh, English · en),
 *  跟随原文 for none or `source`, the code itself for anything else the core accepted. */
export function outputLanguageName(code: string | null | undefined, t: TFunction = zhT.t): string {
  if (code == null || code === "" || code === OUTPUT_LANGUAGE_SOURCE)
    return t("engines.outputLanguage.source");
  for (const known of OUTPUT_LANGUAGE_CODES) if (known === code) return t(`language.${known}`);
  return code;
}

/** The same name inside a sentence or a label, without its code: 中文, English. */
export function outputLanguageShortName(
  code: string | null | undefined,
  t: TFunction = zhT.t,
): string {
  return outputLanguageName(code, t).split(" · ")[0] ?? "";
}

/** 输出语言 choices: 跟随原文 (`""`, no setting), then the listed languages, and `current` when the
 *  settings hold another code (a settings file edited by hand) so the select still shows it. */
export function outputLanguageOptions(
  t: TFunction = zhT.t,
  current = "",
): { value: string; label: string }[] {
  const out = [
    { value: "", label: t("engines.outputLanguage.source") },
    ...OUTPUT_LANGUAGE_CODES.map((value) => ({ value, label: t(`language.${value}`) })),
  ];
  if (current !== "" && current !== OUTPUT_LANGUAGE_SOURCE && !out.some((o) => o.value === current))
    out.push({ value: current, label: current });
  return out;
}

/** `settings` with 输出语言 set to `code` (docs/dictation.md §21.7); `""` or `source` removes the
 *  key: following the speaker is the default, which the core does not write. */
export function withOutputLanguage(settings: EngineSettings, code: string): EngineSettings {
  const { output_language: _old, ...rest } = settings;
  const clean = code.trim();
  return clean.length > 0 && clean !== OUTPUT_LANGUAGE_SOURCE
    ? { ...rest, output_language: clean }
    : rest;
}

/** The steps of `provider`'s 配置方法 in the language of `messages` (docs/dictation.md §3.16), in
 *  order: what to activate at the vendor, where its credential is and what goes into the form.
 *  None for the built-in service and this device, which need no setting up. */
export function setupSteps(provider: ProviderId, messages: Messages): string[] {
  const steps: Partial<Record<ProviderId, Readonly<Record<string, string>>>> =
    messages.engines.setup.steps;
  return Object.values(steps[provider] ?? {});
}

/** What the button that opens `provider`'s setup page (`provider_console_open` with `page:
 *  "setup"`) says that page is for: activating the service, creating the app, adding credit or
 *  downloading the program (§3.16). */
export function setupPageLabel(provider: ProviderId, messages: Messages): string {
  const labels: Partial<Record<ProviderId, string>> = messages.engines.setup.page;
  return labels[provider] ?? messages.engines.setup.console;
}
