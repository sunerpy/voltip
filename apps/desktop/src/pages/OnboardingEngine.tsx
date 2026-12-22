import {
  type EngineSettings,
  type EngineStatus,
  type ProviderDraft,
  type ProviderId,
  type SaveBackend,
  type SaveResult,
  type TFunction,
  checkCredentialDraft,
  credentialDraft,
  draftSecret,
  modelOptions,
  providerStatus,
  realtimeModel,
  saveProvider,
  setPolishEnabled,
  switchProvider,
} from "@voltip/shared";
import {
  Badge,
  CredentialFields,
  Input,
  Select,
  useI18n,
  useModelRefresh,
  useUiState,
} from "@voltip/ui";
import { shortModel } from "../shell/page-meta";
import {
  OnboardingPolish,
  type PolishDraft,
  type RecognitionPick,
  polishProvider,
  polishService,
} from "./OnboardingPolish";
import { providerDraft, providersFor } from "./settings/engines/helpers";
import { ModelCard } from "./settings/engines/LocalModels";

/** Step 3 choices: the build's own service, an on-device model, or another provider. */
export type EngineChoice = "builtin" | "local" | "provider";

/** What step 3 edits of the recognition beyond the choice: the vendor of the `provider` choice
 *  with its model, endpoint and key. The key is written through `provider_key_set` only. */
export interface EngineDraft extends ProviderDraft {
  provider: ProviderId;
}

/** The vendors step 3 offers under 其他服务商: every remote recognition provider but the built-in. */
export function vendorsFor(engines: EngineStatus): ProviderId[] {
  return providersFor(engines, "asr")
    .map((p) => p.id)
    .filter((id) => id !== "builtin" && id !== "local");
}

/** The choice step 3 opens with: what the settings already use. */
export function initialChoice(engines: EngineStatus): EngineChoice {
  if (engines.asr_provider === "local") return "local";
  if (engines.asr_provider === "builtin") return "builtin";
  return "provider";
}

/** The draft step 3 opens with: the provider the settings use (else the first vendor) with the
 *  model and endpoint saved for it, so saving again keeps them. */
export function initialDraft(settings: EngineSettings, engines: EngineStatus): EngineDraft {
  const provider =
    engines.asr_provider !== "builtin" && engines.asr_provider !== "local"
      ? engines.asr_provider
      : (vendorsFor(engines)[0] ?? "custom");
  return { provider, ...vendorDraft(settings, engines, provider) };
}

/** The model, endpoint and empty credential step 3 shows for `provider`: what is saved for it, and
 *  for a credential of several fields the set of the stored one (docs/dictation.md §3.15). */
export function vendorDraft(
  settings: EngineSettings,
  engines: EngineStatus,
  provider: ProviderId,
): ProviderDraft {
  const status = providerStatus(engines, provider);
  const credential = status === undefined ? undefined : credentialDraft(status, status.asr);
  const draft = providerDraft(settings, provider, "asr");
  return credential === undefined ? draft : { ...draft, credential };
}

/** What the AI polish part of the step needs to know of the recognition above it. */
export function recognitionPick(choice: EngineChoice, draft: EngineDraft): RecognitionPick {
  return choice === "provider"
    ? { provider: draft.provider, keyTyped: draftSecret(draft) !== undefined }
    : { keyTyped: false };
}

/** What 保存并继续 wrote: every part, or the parts before the one that failed. */
export type StepResult =
  | { ok: true }
  | {
      ok: false;
      /** The part that failed; the recognition is saved already when it is the polish. */
      part: "asr" | "llm";
      provider: ProviderId;
      result: Extract<SaveResult, { ok: false }>;
    };

/** Writes step 3 (docs/dictation.md §3.19): the recognition's key and settings, then the AI polish
 *  if it was set up. The recognition's choice never decides who polishes: a service gets the text
 *  of the takes only with its own switch on, and one that was only filled in is saved without
 *  becoming the one in use. Skipped, nothing of the polish is touched. */
export async function saveEngineStep(
  backend: SaveBackend,
  {
    choice,
    draft,
    polish,
    engines,
    settings,
  }: {
    choice: EngineChoice;
    draft: EngineDraft;
    polish: PolishDraft;
    engines: EngineStatus;
    /** What is saved: the values of a polish service shown without being edited. */
    settings: EngineSettings;
  },
): Promise<StepResult> {
  const asr = choice === "provider" ? draft.provider : choice;
  const recognition =
    choice === "provider"
      ? await saveProvider(backend, { provider: asr, kind: "asr", draft, mode: "use" })
      : await switchProvider(backend, "asr", asr);
  if (!recognition.ok) return { ok: false, part: "asr", provider: asr, result: recognition };
  const llm = polishProvider(polish, recognitionPick(choice, draft), engines);
  if (polish.choice === "skip" || llm === undefined) return { ok: true };
  const service = polishService(polish, llm, settings);
  const failed = (result: SaveResult): StepResult =>
    result.ok ? { ok: true } : { ok: false, part: "llm", provider: llm, result };
  if (!polish.on) {
    const off = await setPolishEnabled(backend, false);
    if (!off.ok || llm === "builtin") return failed(off);
    return failed(
      await saveProvider(backend, {
        provider: llm,
        kind: "llm",
        draft: service,
        mode: "save",
      }),
    );
  }
  return failed(
    llm === "builtin"
      ? await switchProvider(backend, "llm", llm, "use_and_polish")
      : await saveProvider(backend, {
          provider: llm,
          kind: "llm",
          draft: service,
          mode: "use_and_polish",
        }),
  );
}

/** Why 保存并继续 is not possible yet, if it is not. */
export function engineDraftProblem(
  choice: EngineChoice,
  draft: EngineDraft,
  engines: EngineStatus,
  t: TFunction,
): string | undefined {
  if (choice !== "provider") return undefined;
  const provider = providerStatus(engines, draft.provider);
  const service = provider?.asr;
  if (provider === undefined || service === undefined) return undefined;
  const url = draft.baseUrl.trim();
  if (
    (url.length > 0 && !/^https?:\/\/[^/\s]+/.test(url)) ||
    (url.length === 0 && service.default_base_url === undefined)
  )
    return t("onboarding.engine.needUrl");
  // docs/dictation.md §3.15: the stored set's blank fields keep their values, another set needs all.
  const credential = draft.credential ?? credentialDraft(provider, service);
  if (credential !== undefined) {
    const issue = checkCredentialDraft(credential, provider, service, t);
    if (issue !== undefined) return issue;
  } else if (provider.key === "required" && !service.key.set && draft.key.trim().length === 0)
    return t("onboarding.engine.needKey");
  // What the save leaves in effect: an empty field drops the saved override and falls back to the
  // provider's default model, which the custom endpoint does not have (the core would refuse every take).
  const model = draft.model.trim().length > 0 ? draft.model.trim() : (service.presets[0] ?? "");
  if (model.length === 0) return t("onboarding.engine.needModel");
  return undefined;
}

export interface OnboardingEngineStepProps {
  choice: EngineChoice;
  onChoice: (choice: EngineChoice) => void;
  draft: EngineDraft;
  onDraft: (draft: EngineDraft) => void;
  polish: PolishDraft;
  onPolish: (polish: PolishDraft) => void;
}

/** Step 3 of the setup guide: three radio cards for the recognition, the chosen one's details
 *  underneath (the recommended local model with its download button; the vendor, model, endpoint
 *  and key), then the AI polish as a part of its own. */
export function OnboardingEngineStep({
  choice,
  onChoice,
  draft,
  onDraft,
  polish,
  onPolish,
}: OnboardingEngineStepProps) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const engines = state.engines;
  const builtin = providerStatus(engines, "builtin")?.asr;
  const recommended = state.models.find((m) => m.recommended);
  const options: { id: EngineChoice; title: string; subtitle: string; recommended: boolean }[] = [
    ...(builtin === undefined
      ? []
      : [
          {
            id: "builtin" as const,
            title: t("onboarding.engine.builtin"),
            subtitle: t("onboarding.engine.builtinSubtitle", { model: shortModel(builtin.model) }),
            recommended: true,
          },
        ]),
    {
      id: "local",
      title: t("onboarding.engine.local"),
      subtitle: t("onboarding.engine.localSubtitle"),
      recommended: builtin === undefined,
    },
    {
      id: "provider",
      title: t("onboarding.engine.provider"),
      subtitle: t("onboarding.engine.providerSubtitle"),
      recommended: false,
    },
  ];
  const vendor = providerStatus(engines, draft.provider);
  const vendorAsr = vendor?.asr;
  // docs/dictation.md §3.3: with a key saved before, the vendor's own models as the list opens.
  const refreshModels = useModelRefresh(draft.provider, "asr");
  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label={t("onboarding.engine.group")}
        className="flex flex-col gap-2">
        {options.map((opt) => {
          const selected = choice === opt.id;
          return (
            <button
              key={opt.id}
              type="button"
              role="radio"
              aria-checked={selected}
              onClick={() => {
                onChoice(opt.id);
              }}
              className={`flex items-start gap-3 rounded-inner bg-surface p-3 text-left ${selected ? "border-2 border-primary" : "hairline"}`}>
              <span
                className={`mt-1 inline-block h-3.5 w-3.5 rounded-full border ${selected ? "border-[4px] border-primary" : "border-border-strong"}`}
              />
              <span className="flex-1">
                <span className="flex items-center gap-2 text-body font-semibold text-fg">
                  {opt.title}
                  {opt.recommended && <Badge tone="ok">{t("onboarding.engine.recommended")}</Badge>}
                </span>
                <span className="block text-aux text-fg-muted">{opt.subtitle}</span>
              </span>
            </button>
          );
        })}
      </div>
      {choice === "local" && recommended !== undefined && (
        <div className="flex flex-col gap-2" data-testid="onboarding-local">
          <ModelCard model={recommended} />
          {recommended.state.kind !== "installed" && (
            <p className="text-caption text-fg-subtle">{t("onboarding.engine.localDownload")}</p>
          )}
        </div>
      )}
      {choice === "provider" && vendorAsr !== undefined && (
        <div className="flex flex-col gap-2" data-testid="onboarding-provider">
          <div className="grid grid-cols-2 gap-2">
            <Select
              label={t("onboarding.engine.providerLabel")}
              size="sm"
              value={draft.provider}
              onChange={(provider) => {
                const { credential: _previous, ...rest } = draft;
                onDraft({
                  ...rest,
                  provider,
                  ...vendorDraft(state.settings.engines, engines, provider),
                });
              }}
              options={vendorsFor(engines).map((id) => ({
                value: id,
                label: t(`engines.provider.${id}`),
              }))}
            />
            {/* A provider without presets (the custom endpoint) takes any model name. */}
            {vendorAsr.presets.length > 0 ? (
              <Select
                label={t("onboarding.engine.modelLabel")}
                size="sm"
                mono
                value={draft.model.length > 0 ? draft.model : vendorAsr.model}
                onChange={(model) => {
                  onDraft({ ...draft, model });
                }}
                onOpen={refreshModels}
                options={modelOptions(
                  vendorAsr,
                  [],
                  t,
                  undefined,
                  realtimeModel(
                    draft.provider,
                    draft.baseUrl.trim().length > 0
                      ? draft.baseUrl.trim()
                      : (vendorAsr.default_base_url ?? ""),
                  ),
                )}
              />
            ) : (
              <Input
                label={t("onboarding.engine.modelLabel")}
                mono
                size="sm"
                value={draft.model}
                onChange={(e) => {
                  onDraft({ ...draft, model: e.target.value });
                }}
              />
            )}
          </div>
          {vendorAsr.default_base_url === undefined && (
            <Input
              label={t("onboarding.engine.baseUrl")}
              mono
              size="sm"
              value={draft.baseUrl}
              placeholder="http://192.168.1.20:8000/v1"
              onChange={(e) => {
                onDraft({ ...draft, baseUrl: e.target.value });
              }}
            />
          )}
          {vendor !== undefined && draft.credential !== undefined ? (
            <CredentialFields
              size="sm"
              provider={vendor}
              service={vendorAsr}
              draft={draft.credential}
              onChange={(credential) => {
                onDraft({ ...draft, credential });
              }}
            />
          ) : (
            vendor?.key !== "none" && (
              <Input
                label={t("onboarding.engine.key")}
                mono
                size="sm"
                type="password"
                autoComplete="off"
                value={draft.key}
                placeholder={t("onboarding.engine.keyPlaceholder")}
                onChange={(e) => {
                  onDraft({ ...draft, key: e.target.value });
                }}
              />
            )
          )}
        </div>
      )}
      <OnboardingPolish
        polish={polish}
        picked={recognitionPick(choice, draft)}
        onPolish={onPolish}
      />
      <p className="text-caption text-fg-subtle" data-locale={locale}>
        {t("onboarding.engine.note")}
      </p>
    </div>
  );
}
