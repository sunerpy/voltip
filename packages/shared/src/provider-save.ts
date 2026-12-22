// Saving what a provider's form holds (docs/dictation.md §3.19), shared by the desktop's and the
// phone's forms and by whatever else switches a provider. The key goes to the secret store first
// and the settings second, one after the other and each answered (`core_commit`): a provider is
// never the current one while its key was refused, and a page says 「已保存」 only for what was saved.
import type { Backend } from "./backend";
import {
  type ChatDraft,
  type ProviderDraft,
  applyProviderDraft,
  draftSecret,
  withProvider,
} from "./engine-drafts";
import { fallbackRows, fallbackStatusOf } from "./fallback";
import { type TFunction, zhT } from "./i18n";
import { coreMessageText } from "./labels";
import type { CommandArgs, EngineSettings, EngineStatus, ProviderId, ServiceKind } from "./schema";

/** What saving needs of the backend. */
export type SaveBackend = Pick<Backend, "getState" | "invoke">;

/** What a form's button asks for besides the values: nothing (保存), the provider as the current one
 *  (设为当前), or that and the AI polish turned on (设为当前并开启润色; of the clean-up's form only). */
export type SaveMode = "save" | "use" | "use_and_polish";

/** What is written, in this order. */
export type SaveStep = "key" | "settings";

/** How a save ended: everything written, or what was written before `failed` and the core's reason
 *  for it, without its machine prefix. A form whose key was `saved` clears it from its draft
 *  (`clearedSecret`) and stays open on a failure. */
export type SaveResult =
  | { ok: true; saved: SaveStep[] }
  | { ok: false; saved: SaveStep[]; failed: SaveStep; reason: string };

/** The error text of a refused call: the desktop's shell rejects with the text, the phone's bridge
 *  and the preview with an `Error`. */
function reasonOf(error: unknown): string {
  return coreMessageText(error instanceof Error ? error.message : String(error));
}

/** Store (`value`) or delete (`null`) a provider's key and wait for the secret store's answer:
 *  why it refused, or `undefined` once it is done. */
async function commitKey(
  backend: SaveBackend,
  args: CommandArgs["provider_key_set"],
): Promise<string | undefined> {
  try {
    await backend.invoke("core_commit", { command: { command: "provider_key_set", ...args } });
    return undefined;
  } catch (error) {
    return reasonOf(error);
  }
}

/** Change the engines' settings as they are now and wait until they are written: why they were not,
 *  or `undefined`. `change` gets the core's latest block, so a change made elsewhere since the page
 *  was drawn is kept. */
async function commitEngines(
  backend: SaveBackend,
  change: (engines: EngineSettings) => EngineSettings,
): Promise<string | undefined> {
  try {
    const { settings } = await backend.getState();
    await backend.invoke("core_commit", {
      command: { command: "settings_set_engines", engines: change(settings.engines) },
    });
    return undefined;
  } catch (error) {
    return reasonOf(error);
  }
}

function settingsResult(saved: SaveStep[], reason: string | undefined): SaveResult {
  return reason === undefined
    ? { ok: true, saved: [...saved, "settings"] }
    : { ok: false, saved, failed: "settings", reason };
}

/** `engines` with `provider` serving `kind` as `mode` asks. */
function switched(
  engines: EngineSettings,
  kind: ServiceKind,
  provider: ProviderId,
  mode: SaveMode,
): EngineSettings {
  if (mode === "save") return engines;
  const next = withProvider(engines, kind, provider);
  return mode === "use_and_polish" && kind === "llm" ? { ...next, refine_enabled: true } : next;
}

/** One save of a provider's form. */
export interface ProviderSave {
  provider: ProviderId;
  kind: ServiceKind;
  /** Checked before (`checkProviderDraft`, `chatDraftIssue`): the core checks again. */
  draft: ProviderDraft;
  /** The form's 高级设置 (`chatDraft`), if it has them. */
  chat?: ChatDraft | undefined;
  mode: SaveMode;
}

/** 保存 / 设为当前 / 设为当前并开启润色: the key typed (none typed keeps the saved one), then the
 *  settings with the switch in the same write. It stops at the first step that fails. */
export async function saveProvider(
  backend: SaveBackend,
  { provider, kind, draft, chat, mode }: ProviderSave,
): Promise<SaveResult> {
  const saved: SaveStep[] = [];
  const secret = draftSecret(draft);
  if (secret !== undefined) {
    const refused = await commitKey(backend, { provider, kind, value: secret });
    if (refused !== undefined) return { ok: false, saved, failed: "key", reason: refused };
    saved.push("key");
  }
  const refused = await commitEngines(backend, (engines) =>
    switched(applyProviderDraft(engines, provider, kind, draft, chat), kind, provider, mode),
  );
  return settingsResult(saved, refused);
}

/** Make a provider that is set up already the current one (「使用已配置的 …」, 设为当前 on a card);
 *  `use` leaves the AI polish switch as it is. */
export async function switchProvider(
  backend: SaveBackend,
  kind: ServiceKind,
  provider: ProviderId,
  mode: Exclude<SaveMode, "save"> = "use",
): Promise<SaveResult> {
  return settingsResult(
    [],
    await commitEngines(backend, (engines) => switched(engines, kind, provider, mode)),
  );
}

/** Turn the AI polish on or off for every take (「仅使用语音识别」); the service chosen stays. */
export async function setPolishEnabled(backend: SaveBackend, on: boolean): Promise<SaveResult> {
  return settingsResult(
    [],
    await commitEngines(backend, (engines) => ({ ...engines, refine_enabled: on })),
  );
}

/** Delete a provider's saved key. A vendor's two services share one: ask first when `otherKeyUse`
 *  names the other one. */
export async function deleteProviderKey(
  backend: SaveBackend,
  provider: ProviderId,
  kind: ServiceKind,
): Promise<SaveResult> {
  const refused = await commitKey(backend, { provider, kind, value: null });
  return refused === undefined
    ? { ok: true, saved: ["key"] }
    : { ok: false, saved: [], failed: "key", reason: refused };
}

/** How the vendor's other service uses the key `kind`'s form shows: it is the current one
 *  (`selected`), or a fallback model of it is (`fallback`); `undefined` when deleting the key takes
 *  nothing else down. The custom provider keeps one key per service. */
export function otherKeyUse(
  engines: EngineStatus,
  provider: ProviderId,
  kind: ServiceKind,
): { service: ServiceKind; as: "selected" | "fallback" } | undefined {
  if (provider === "custom") return undefined;
  const service: ServiceKind = kind === "asr" ? "llm" : "asr";
  const row = engines.providers.find((p) => p.id === provider)?.[service];
  if (row?.key.set !== true || row.key.source !== "user") return undefined;
  if (row.active) return { service, as: "selected" };
  const listed =
    fallbackStatusOf(engines, service).enabled &&
    fallbackRows(engines, service).rows.some(
      (r) => r.index !== "selected" && r.provider === provider && r.issue === undefined,
    );
  return listed ? { service, as: "fallback" } : undefined;
}

/** What the page says after a save: the toast of a success, or the form's line on a failure, which
 *  names what was saved and what was not. */
export function saveResultText(
  result: SaveResult,
  { provider, mode }: { provider: ProviderId; mode: SaveMode },
  t: TFunction = zhT.t,
): string {
  const name = t(`engines.provider.${provider}`);
  if (result.ok) {
    const done =
      mode === "save"
        ? t("engines.saved", { provider: name })
        : mode === "use"
          ? t("engines.used", { provider: name })
          : t("engines.saveResult.usedAndPolish", { provider: name });
    return result.saved.includes("key") ? `${done}${t("engines.savedKey")}` : done;
  }
  // The core's sentence goes into one of ours, which ends it.
  const reason = result.reason.replace(/[。.]+$/u, "");
  if (result.failed === "key") return t("engines.saveResult.keyFailed", { reason });
  return result.saved.includes("key")
    ? t("engines.saveResult.keyOnly", { reason })
    : t("engines.saveResult.settingsFailed", { reason });
}
