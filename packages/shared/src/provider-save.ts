// Saving what a provider's form holds (docs/dictation.md §3.19), shared by the desktop's and the
// phone's forms and by whatever else switches a provider. The key goes to the secret store first
// and the settings second, one after the other and each answered (`core_commit`): a provider is
// never the current one while its key was refused, and a page says 「已保存」 only for what was saved.
// Of the settings only what the form changed is sent (`settings_patch_engines`), so that a change
// another window makes meanwhile stays.
import type { Backend } from "./backend";
import {
  type ChatDraft,
  type ProviderDraft,
  applyProviderDraft,
  draftSecret,
} from "./engine-drafts";
import { type EngineSettingsPatch, enginePatch, providerPatch } from "./engine-patch";
import { fallbackRows, fallbackStatusOf } from "./fallback";
import { type TFunction, zhT } from "./i18n";
import { coreMessageText } from "./labels";
import type { CommandArgs, EngineStatus, ProviderId, ServiceKind } from "./schema";

/** What saving needs of the backend. */
export type SaveBackend = Pick<Backend, "getState" | "invoke">;

/** What a form's button asks for besides the values: nothing (保存), the provider as the current one
 *  (设为当前), or that and the AI polish turned on (设为当前并开启润色; of the clean-up's form only). */
export type SaveMode = "save" | "use" | "use_and_polish";

/** What is written, in this order. */
export type SaveStep = "key" | "settings";

/** Why a write is not known to be done: it was refused, and the core's `reason` without its machine
 *  prefix says why; or the core did not answer in time (`unknown`), because the system may still be
 *  asking about its keychain, and the write may yet happen. */
type Unwritten = { unknown?: never; reason: string } | { unknown: true };

/** How a save ended: everything written, or what was written before `failed`, the step it stopped
 *  at, and why. Nothing is written after that step. The form then stays open with what was typed;
 *  only a key that was `saved` leaves its draft (`clearedSecret`), not one that may be stored. */
export type SaveResult =
  | { ok: true; saved: SaveStep[] }
  | ({ ok: false; saved: SaveStep[]; failed: SaveStep } & Unwritten);

/** How the text of `BridgeError::Unanswered` begins; every other error is a refusal. */
const UNANSWERED = "unanswered: ";

/** What an error of `core_commit` means. The desktop's shell and the phone's transport reject with
 *  the text itself, the preview with an `Error`. */
function unwritten(error: unknown): Unwritten {
  const text = error instanceof Error ? error.message : String(error);
  return text.startsWith(UNANSWERED) ? { unknown: true } : { reason: coreMessageText(text) };
}

/** Store (`value`) or delete (`null`) a provider's key and wait for the secret store's answer:
 *  why it is not known to be done, or `undefined` once it is. */
async function commitKey(
  backend: SaveBackend,
  args: CommandArgs["provider_key_set"],
): Promise<Unwritten | undefined> {
  try {
    await backend.invoke("core_commit", { command: { command: "provider_key_set", ...args } });
    return undefined;
  } catch (error) {
    return unwritten(error);
  }
}

/** Change some of the engines' settings and wait until they are written: why they are not known to
 *  be, or `undefined`. A `patch` that names nothing (保存 pressed on a form as it is saved) asks for
 *  no write: what the form shows is saved already. */
async function commitEngines(
  backend: SaveBackend,
  patch: () => EngineSettingsPatch | Promise<EngineSettingsPatch>,
): Promise<Unwritten | undefined> {
  try {
    const changed = await patch();
    if (Object.keys(changed).length > 0)
      await backend.invoke("core_commit", {
        command: { command: "settings_patch_engines", patch: changed },
      });
    return undefined;
  } catch (error) {
    return unwritten(error);
  }
}

/** The result once `step` has ended, `saved` before it. */
function stepResult(saved: SaveStep[], step: SaveStep, problem: Unwritten | undefined): SaveResult {
  return problem === undefined
    ? { ok: true, saved: [...saved, step] }
    : { ok: false, saved, failed: step, ...problem };
}

/** `provider` serving `kind` as `mode` asks. Named also where the settings seem to say so already:
 *  another window may have changed it a moment ago. */
function switchPatch(kind: ServiceKind, provider: ProviderId, mode: SaveMode): EngineSettingsPatch {
  if (mode === "save") return {};
  return {
    ...providerPatch(kind, provider),
    ...(mode === "use_and_polish" && kind === "llm" ? { refine_enabled: true } : {}),
  };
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
 *  settings with the switch in the same write. It stops at the first step that is not known to be
 *  done. */
export async function saveProvider(
  backend: SaveBackend,
  { provider, kind, draft, chat, mode }: ProviderSave,
): Promise<SaveResult> {
  const saved: SaveStep[] = [];
  const secret = draftSecret(draft);
  if (secret !== undefined) {
    const problem = await commitKey(backend, { provider, kind, value: secret });
    if (problem !== undefined) return stepResult(saved, "key", problem);
    saved.push("key");
  }
  const problem = await commitEngines(backend, async () => {
    // Against the core's latest block, not the page's copy: only the form's fields differ.
    const { engines } = (await backend.getState()).settings;
    return {
      ...enginePatch(engines, applyProviderDraft(engines, provider, kind, draft, chat)),
      ...switchPatch(kind, provider, mode),
    };
  });
  return stepResult(saved, "settings", problem);
}

/** Make a provider that is set up already the current one (「使用已配置的 …」, 设为当前 on a card);
 *  `use` leaves the AI polish switch as it is. */
export async function switchProvider(
  backend: SaveBackend,
  kind: ServiceKind,
  provider: ProviderId,
  mode: Exclude<SaveMode, "save"> = "use",
): Promise<SaveResult> {
  return stepResult(
    [],
    "settings",
    await commitEngines(backend, () => switchPatch(kind, provider, mode)),
  );
}

/** Turn the AI polish on or off for every take (「仅使用语音识别」); the service chosen stays. */
export async function setPolishEnabled(backend: SaveBackend, on: boolean): Promise<SaveResult> {
  return stepResult([], "settings", await commitEngines(backend, () => ({ refine_enabled: on })));
}

/** Delete a provider's saved key. A vendor's two services share one: ask first when `otherKeyUse`
 *  names the other one. */
export async function deleteProviderKey(
  backend: SaveBackend,
  provider: ProviderId,
  kind: ServiceKind,
): Promise<SaveResult> {
  return stepResult([], "key", await commitKey(backend, { provider, kind, value: null }));
}

/** What the page says after 删除密钥 (`deleteProviderKey`). */
export function keyDeletedText(
  result: SaveResult,
  provider: ProviderId,
  t: TFunction = zhT.t,
): string {
  if (result.ok) return t("engines.keyDeleted", { provider: t(`engines.provider.${provider}`) });
  return result.unknown === true
    ? t("engines.saveResult.deleteUnknown")
    : t("engines.keyDeleteFailed", { reason: result.reason });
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
 *  names what was saved and what was not. For a write without an answer that is one sentence of its
 *  own: neither 已保存 nor 未保存 is known to be true. */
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
  if (result.unknown === true) return t("engines.saveResult.unknown");
  // The core's sentence goes into one of ours, which ends it.
  const reason = result.reason.replace(/[。.]+$/u, "");
  if (result.failed === "key") return t("engines.saveResult.keyFailed", { reason });
  return result.saved.includes("key")
    ? t("engines.saveResult.keyOnly", { reason })
    : t("engines.saveResult.settingsFailed", { reason });
}
