import {
  type EngineSettings,
  type EngineStatus,
  type ProviderDraft,
  type ProviderId,
  type TFunction,
  type UiState,
  checkProviderDraft,
  endpointHost,
  modelOptions,
  providerDraft,
  providerStatus,
  providersFor,
  serviceTarget,
} from "@voltip/shared";
import {
  Badge,
  ClosingTag,
  Input,
  Segmented,
  Select,
  Toggle,
  useBackend,
  useI18n,
  useModelRefresh,
  useUiState,
} from "@voltip/ui";
import { useEffect } from "react";
import { OnboardingChoice } from "./OnboardingChoice";

/** Whether step 3 sets the AI polish up as well, or leaves it for later. */
export type PolishChoice = "skip" | "setup";

/** What step 3 edits of the AI polish (docs/dictation.md §3.19). */
export interface PolishDraft {
  choice: PolishChoice;
  /** The service to set up; `undefined` until one is picked (`polishProvider`). */
  provider?: ProviderId | undefined;
  /** The form's fields for `provider`; read them with `polishService`. */
  service: ProviderDraft;
  /** Send every take's text to it: the user's own switch, off until they turn it on. */
  on: boolean;
}

/** What step 3 takes from its recognition part: the provider picked there and whether its key was
 *  typed, which its clean-up shares. */
export interface RecognitionPick {
  provider?: ProviderId | undefined;
  keyTyped: boolean;
}

const EMPTY: ProviderDraft = { model: "", baseUrl: "", key: "" };

/** The services step 3 chooses from. From the day the built-in AI polish closes on
 *  (docs/dictation.md §3.19) it is left to whoever runs on it already: nobody is set up with a
 *  service that is about to stop. */
export function guideEngines({
  engines,
  refine_closing: closing,
}: Pick<UiState, "engines" | "refine_closing">): EngineStatus {
  const running = engines.llm_provider === "builtin" && engines.refine_enabled;
  if (closing?.due !== true || running) return engines;
  return {
    ...engines,
    providers: engines.providers.map((provider) => {
      if (provider.id !== "builtin") return provider;
      const { llm: _closing, ...rest } = provider;
      return rest;
    }),
  };
}

/** The AI polish step 3 opens with: what the settings already run, else skipped and off. */
export function initialPolish(settings: EngineSettings, engines: EngineStatus): PolishDraft {
  const provider = engines.llm_provider;
  if (provider === undefined || !engines.refine_enabled || !engines.refine_ready)
    return { choice: "skip", provider, service: draftOf(settings, provider), on: false };
  return { choice: "setup", provider, service: draftOf(settings, provider), on: true };
}

function draftOf(settings: EngineSettings, provider: ProviderId | undefined): ProviderDraft {
  return provider === undefined ? EMPTY : providerDraft(settings, provider, "llm");
}

/** Who goes on polishing when step 3 is saved as it stands: the service that runs, while another one
 *  is only filled in. */
export function polisherKept(
  polish: PolishDraft,
  picked: RecognitionPick,
  engines: EngineStatus,
  settings: EngineSettings,
): ProviderId | undefined {
  const running = initialPolish(settings, engines);
  return !polish.on && running.on && running.provider !== polishProvider(polish, picked, engines)
    ? running.provider
    : undefined;
}

/** The service the form shows: the one picked, else the recognition's own vendor when it polishes
 *  too (its key is there already), else Groq. Shown, not used: nothing goes to it before the
 *  switch is turned on. */
export function polishProvider(
  polish: PolishDraft,
  picked: RecognitionPick,
  engines: EngineStatus,
): ProviderId | undefined {
  const offered = providersFor(engines, "llm").map((p) => p.id);
  return [polish.provider, picked.provider, "groq" as const, offered[0]].find(
    (id) => id !== undefined && offered.includes(id),
  );
}

/** What the form of `id`, the service shown, holds: the draft while it is that service's, else what
 *  is saved for it. The form may show another service than the draft's (the one in the settings is
 *  no longer offered, or another recognition vendor was picked above), and saving a draft writes
 *  its empty fields too. */
export function polishService(
  polish: PolishDraft,
  id: ProviderId,
  settings: EngineSettings,
): ProviderDraft {
  return polish.provider === id ? polish.service : providerDraft(settings, id, "llm");
}

/** The key typed for the recognition serves the clean-up too: a vendor's two services share one,
 *  the custom endpoint's do not. */
function sharesKey(provider: ProviderId, picked: RecognitionPick): boolean {
  return picked.keyTyped && picked.provider === provider && provider !== "custom";
}

/** Why the AI polish cannot be saved yet, if it cannot. */
export function polishProblem(
  polish: PolishDraft,
  picked: RecognitionPick,
  engines: EngineStatus,
  settings: EngineSettings,
  t: TFunction,
): string | undefined {
  if (polish.choice === "skip") return undefined;
  const id = polishProvider(polish, picked, engines);
  const provider = id === undefined ? undefined : providerStatus(engines, id);
  if (id === undefined || provider === undefined || id === "builtin") return undefined;
  const service = polishService(polish, id, settings);
  const draft = sharesKey(id, picked) ? { ...service, key: "shared" } : service;
  const issue = checkProviderDraft(draft, provider, "llm", t);
  return issue === undefined ? undefined : t("onboarding.polish.problem", { issue });
}

/** The AI polish part of step 3: skipped until 配置 AI 润色 is chosen, then the service with its
 *  model and key, and a switch that names where the text would go. While the closing of the built-in
 *  service is known, whoever is set to it sees a service of their own first and the built-in one, with
 *  the day it closes, second; the built-in one is still what a new install starts with. */
export function OnboardingPolish({
  polish,
  picked,
  onPolish,
}: {
  polish: PolishDraft;
  picked: RecognitionPick;
  onPolish: (polish: PolishDraft) => void;
}) {
  const { t } = useI18n();
  const { backend } = useBackend();
  const state = useUiState();
  const { settings, refine_closing: closing } = state;
  const engines = guideEngines(state);
  const id = polishProvider(polish, picked, engines);
  const running = initialPolish(settings.engines, engines);
  // The app may bring no service of its own for the text: then the user's key is what it takes, for a
  // translation and a question too.
  const own = providerStatus(engines, "builtin")?.llm === undefined;
  const closes = !own && closing !== undefined && state.engines.llm_provider === "builtin";
  const choose = (provider: ProviderId) => {
    // Another service starts switched off: turning it on names where the text goes. Back on the one
    // that runs, it is as it was.
    onPolish(
      provider === running.provider && running.on
        ? running
        : {
            ...polish,
            provider,
            service: providerDraft(settings.engines, provider, "llm"),
            on: false,
          },
    );
  };
  // Whoever read the day here needs no dialog to say it again; the home page's card stays.
  const told = closes && polish.choice === "setup" && closing.reminder === "dialog";
  useEffect(() => {
    if (told) void backend.invoke("refine_reminder", { reminder: "reminded" });
  }, [told, backend]);
  return (
    <section
      className="flex flex-col gap-3 border-t border-border pt-4"
      data-testid="onboarding-polish">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <h3 className="text-body font-semibold text-fg">{t("onboarding.polish.title")}</h3>
        <Segmented<PolishChoice>
          size="sm"
          label={t("onboarding.polish.title")}
          value={polish.choice}
          onChange={(choice) => {
            onPolish({ ...polish, choice });
          }}
          options={[
            { value: "skip", label: t("onboarding.polish.skip") },
            { value: "setup", label: t("onboarding.polish.setup") },
          ]}
        />
      </div>
      <p className="text-aux leading-normal text-fg-muted">
        {polish.choice === "skip" && running.on && running.provider !== undefined
          ? t("onboarding.polish.keeps", {
              provider: t(`engines.provider.${running.provider}`),
            })
          : t(own && !running.on ? "onboarding.polish.ownService" : "onboarding.polish.help")}
      </p>
      {polish.choice === "setup" && id !== undefined && (
        <>
          {closes && <OwnOrBuiltin shown={id} onChoose={choose} />}
          <PolishService
            id={id}
            polish={polish}
            picked={picked}
            chosenAbove={closes}
            onPolish={onPolish}
            onChoose={choose}
          />
        </>
      )}
    </section>
  );
}

/** A service of the user's own, recommended, or the built-in one until it closes. */
function OwnOrBuiltin({
  shown,
  onChoose,
}: {
  /** The service the form below is for. */
  shown: ProviderId;
  onChoose: (provider: ProviderId) => void;
}) {
  const { t } = useI18n();
  const builtin = shown === "builtin";
  const groq = builtin || shown === "groq";
  const options = [
    {
      id: "groq" as const,
      selected: !builtin,
      title: t(groq ? "onboarding.polish.ownKey" : "onboarding.polish.ownOther"),
      badge: <Badge tone="ok">{t("onboarding.engine.recommended")}</Badge>,
      note: t(groq ? "onboarding.polish.ownKeyHelp" : "onboarding.polish.ownOtherHelp"),
    },
    {
      id: "builtin" as const,
      selected: builtin,
      title: t("usage.service.llm"),
      badge: <ClosingTag provider="builtin" />,
      note: t("onboarding.polish.builtinHelp"),
    },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={t("polish.service")}
      className="flex flex-col gap-2"
      data-testid="onboarding-polish-options">
      {options.map(({ id, selected, title, badge, note }) => (
        <OnboardingChoice
          key={id}
          selected={selected}
          onSelect={() => {
            // A press on the chosen one keeps what was filled in for it.
            if (!selected) onChoose(id);
          }}
          className="flex flex-col gap-0.5 px-3 py-2.5 text-left">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-body font-semibold text-fg">
            {title}
            {badge}
          </span>
          <span className="text-aux leading-normal text-fg-muted">{note}</span>
        </OnboardingChoice>
      ))}
    </div>
  );
}

function PolishService({
  id,
  polish,
  picked,
  chosenAbove,
  onPolish,
  onChoose,
}: {
  id: ProviderId;
  polish: PolishDraft;
  picked: RecognitionPick;
  /** The built-in service is one of the cards above, not one of the list here. */
  chosenAbove: boolean;
  onPolish: (polish: PolishDraft) => void;
  onChoose: (provider: ProviderId) => void;
}) {
  const { t } = useI18n();
  const state = useUiState();
  const { settings } = state;
  const engines = guideEngines(state);
  // docs/dictation.md §3.3: with a key saved before, the vendor's own models as the list opens.
  const refreshModels = useModelRefresh(id, "llm");
  const provider = providerStatus(engines, id);
  const service = provider?.llm;
  if (provider === undefined || service === undefined) return null;
  const draft = polishService(polish, id, settings.engines);
  const edit = (change: Partial<ProviderDraft>) => {
    onPolish({ ...polish, provider: id, service: { ...draft, ...change } });
  };
  const url = draft.baseUrl.trim().length > 0 ? draft.baseUrl.trim() : service.default_base_url;
  const target = provider.on_device
    ? undefined
    : (serviceTarget(id, endpointHost(url ?? "") ?? "", t) ?? t(`engines.provider.${id}`));
  const kept = polisherKept(polish, picked, engines, settings.engines);
  const keyNote = sharesKey(id, picked)
    ? t("onboarding.polish.keyFromRecognition")
    : service.key.set
      ? t("engines.field.keyUseSaved")
      : undefined;
  return (
    <div className="flex flex-col gap-3" data-testid="onboarding-polish-service">
      {!(chosenAbove && id === "builtin") && (
        <div className="grid grid-cols-2 gap-2">
          <Select
            label={t("onboarding.engine.providerLabel")}
            size="sm"
            value={id}
            onChange={onChoose}
            options={providersFor(engines, "llm")
              .filter((p) => !(chosenAbove && p.id === "builtin"))
              .map((p) => ({ value: p.id, label: t(`engines.provider.${p.id}`) }))}
          />
          {id === "builtin" ? (
            <Input
              label={t("onboarding.engine.modelLabel")}
              mono
              size="sm"
              readOnly
              value={service.model}
            />
          ) : service.presets.length > 0 ? (
            <Select
              label={t("onboarding.engine.modelLabel")}
              size="sm"
              mono
              value={draft.model.length > 0 ? draft.model : service.model}
              onChange={(model) => {
                edit({ model });
              }}
              onOpen={refreshModels}
              options={modelOptions(service, [], t)}
            />
          ) : (
            <Input
              label={t("onboarding.engine.modelLabel")}
              mono
              size="sm"
              value={draft.model}
              onChange={(e) => {
                edit({ model: e.target.value });
              }}
            />
          )}
        </div>
      )}
      {!chosenAbove && <ClosingTag provider={id} />}
      {service.default_base_url === undefined && id !== "builtin" && (
        <Input
          label={t("onboarding.engine.baseUrl")}
          mono
          size="sm"
          value={draft.baseUrl}
          placeholder="http://192.168.1.20:8000/v1"
          onChange={(e) => {
            edit({ baseUrl: e.target.value });
          }}
        />
      )}
      {id !== "builtin" &&
        provider.key !== "none" &&
        (sharesKey(id, picked) ? (
          <p className="text-aux text-fg-muted" data-testid="onboarding-polish-key">
            {keyNote}
          </p>
        ) : (
          <Input
            label={
              provider.key === "required"
                ? t("onboarding.engine.key")
                : t("engines.field.keyOptional")
            }
            mono
            size="sm"
            type="password"
            autoComplete="off"
            value={draft.key}
            placeholder={
              service.key.set
                ? t("engines.field.keyPlaceholderSet")
                : t("onboarding.engine.keyPlaceholder")
            }
            help={draft.key.length === 0 ? keyNote : undefined}
            onChange={(e) => {
              edit({ key: e.target.value });
            }}
          />
        ))}
      <div className="flex items-center justify-between gap-3 rounded-inner bg-inset px-3 py-2">
        <div className="min-w-0">
          <div className="text-body text-fg">{t("onboarding.polish.enable")}</div>
          <div
            className="text-caption leading-normal text-fg-muted"
            data-testid="onboarding-polish-target">
            {target === undefined
              ? t("onboarding.polish.staysLocal")
              : t("onboarding.polish.sendsTo", { target })}
            {!polish.on &&
              ` ${
                kept === undefined
                  ? t("onboarding.polish.offNote")
                  : t("onboarding.polish.offKeeps", { provider: t(`engines.provider.${kept}`) })
              }`}
          </div>
        </div>
        <Toggle
          checked={polish.on}
          onChange={(on) => {
            onPolish({ ...polish, provider: id, service: draft, on });
          }}
          ariaLabel={t("onboarding.polish.enable")}
        />
      </div>
    </div>
  );
}
