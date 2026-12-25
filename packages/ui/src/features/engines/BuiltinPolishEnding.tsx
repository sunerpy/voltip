import {
  type PolishService,
  type ProviderId,
  type SaveResult,
  type UiState,
  configuredPolishServices,
  refineClosingText,
  saveResultText,
  setPolishEnabled,
  switchProvider,
} from "@voltip/shared";
import { useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Banner } from "../../components/Banner";
import { Button, buttonClass } from "../../components/Button";
import { Dialog } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Menu } from "../../components/Menu";
import { useI18n } from "../../i18n/I18nProvider";
import { useFeatureShell } from "../shell";

/** Open `provider`'s form, or the list of the AI services without one (each shell navigates its own
 *  way). */
type OnConfigure = (provider?: ProviderId) => void;

/** What the card and the dialog offer: the services of the user's own that could take over, and the
 *  two writes, each reported once it is known. */
function useWaysOut() {
  const { engines } = useUiState();
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t } = useI18n();
  const [busy, setBusy] = useState<"use" | "off" | undefined>(undefined);
  const configured = configuredPolishServices(engines);
  const run = async (what: "use" | "off", write: Promise<SaveResult>, done: string) => {
    setBusy(what);
    const result = await write;
    setBusy(undefined);
    if (result.ok) notify(done);
    else notify(saveResultText(result, { provider: "builtin", mode: "use" }, t), "danger");
    return result.ok;
  };
  return {
    busy,
    configured,
    /** The one service that is ready; with several the user picks. */
    only: configured.length === 1 ? configured[0] : undefined,
    use: (provider: ProviderId) =>
      run(
        "use",
        switchProvider(backend, "llm", provider),
        t("engines.used", { provider: t(`engines.provider.${provider}`) }),
      ),
    turnOff: () => run("off", setPolishEnabled(backend, false), t("refineRetired.turnedOff")),
  };
}

/** The main button: the one service that is ready takes over with one press, never by itself; of
 *  several, a menu; without one, Groq's form. */
function TakeOver({
  configured,
  only,
  busy,
  onUse,
  onConfigure,
}: Pick<ReturnType<typeof useWaysOut>, "configured" | "only" | "busy"> & {
  onUse: (provider: ProviderId) => void;
  onConfigure: OnConfigure;
}) {
  const { t } = useI18n();
  if (configured.length === 0)
    return (
      <Button
        size="sm"
        variant="primary"
        onClick={() => {
          onConfigure("groq");
        }}>
        {t("refineRetired.configureGroq")}
      </Button>
    );
  if (only !== undefined)
    return (
      <Button
        size="sm"
        variant="primary"
        loading={busy === "use"}
        disabled={busy !== undefined}
        onClick={() => {
          onUse(only.provider);
        }}>
        {t("refineRetired.useConfigured", { provider: t(`engines.provider.${only.provider}`) })}
      </Button>
    );
  return (
    <Menu
      label={t("refineRetired.chooseConfigured")}
      trigger={
        <>
          {t("refineRetired.chooseConfigured")}
          <Icon name="chevronDown" size={13} />
        </>
      }
      triggerClassName={buttonClass("primary", "sm")}
      disabled={busy !== undefined}
      data-testid="refine-retired-choose"
      sections={[
        {
          items: configured.map((s) => ({
            kind: "action",
            id: s.provider,
            label: t("refineRetired.configured", {
              provider: t(`engines.provider.${s.provider}`),
              model: s.model,
            }),
          })),
        },
      ]}
      onSelect={(id) => {
        const service = configured.find((s) => s.provider === id);
        if (service !== undefined) onUse(service.provider);
      }}
    />
  );
}

/** The list of the services: another one than those set up already, if any is. */
function ChooseOther({ first, onConfigure }: { first: boolean; onConfigure: OnConfigure }) {
  const { t } = useI18n();
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => {
        onConfigure();
      }}>
      {first ? t("refineRetired.chooseOther") : t("refineRetired.configureOther")}
    </Button>
  );
}

function Tutorial({ className }: { className?: string }) {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  return (
    <Button
      size="sm"
      variant="text"
      icon="external"
      className={className}
      onClick={() => {
        backend.guideOpen("groq", locale).catch(() => undefined);
      }}>
      {t("refineRetired.guide")}
    </Button>
  );
}

/** The one service that is ready, and where the text goes once it takes over. */
function ReadyService({ service }: { service: PolishService }) {
  const { t } = useI18n();
  return (
    <p data-testid="refine-retired-service">
      <span className="text-fg">
        {t("refineRetired.configured", {
          provider: t(`engines.provider.${service.provider}`),
          model: service.model,
        })}
      </span>
      <span className="ml-3">
        {service.host === undefined
          ? t("engines.privacy.textLocal")
          : t("engines.privacy.textSent", { target: service.host })}
      </span>
    </p>
  );
}

export interface BuiltinPolishCardProps {
  onConfigure: OnConfigure;
  /** Show the scenes: some of them turn the AI polish on by themselves. */
  onOpenScenes: () => void;
}

/** The end of the built-in AI polish on the home page (docs/dictation.md §3.19), in one of three
 *  forms: it closes on a day that is named (`announced`), that day has come (`due`), it has stopped
 *  (`stopped`). Each says that recognition goes on, and what to choose. 「仅使用语音识别」 turns the
 *  polish off for every take. The core keeps the card: it goes once another service is chosen or it
 *  is closed; that the polish stopped is said once more even if the card before it was closed, unless
 *  nothing asks for the polish any more. */
export function BuiltinPolishCard({ onConfigure, onOpenScenes }: BuiltinPolishCardProps) {
  const { refine_retired: stopped, refine_closing: closing, settings } = useUiState();
  const { backend } = useBackend();
  const i18n = useI18n();
  const { t } = i18n;
  const ways = useWaysOut();
  const form = formOf(stopped, closing);
  if (form === undefined) return null;
  const text = closing === undefined ? undefined : refineClosingText(closing, i18n);
  const close = () => {
    if (form === "stopped") void backend.invoke("refine_retired_close");
    else void backend.invoke("refine_reminder", { reminder: "dismissed" });
  };

  return (
    <Banner
      tone={form === "due" ? "warn" : "info"}
      marker="bar"
      title={form === "stopped" ? t("refineRetired.title") : text?.cardTitle}
      dismissLabel={t("refineRetired.close")}
      onDismiss={close}>
      <div className="flex flex-col gap-2" data-testid="refine-retired" data-form={form}>
        <p>{form === "stopped" ? t("refineRetired.body") : text?.cardBody}</p>
        {ways.only !== undefined && <ReadyService service={ways.only} />}
        <div className="flex flex-wrap items-center gap-2">
          <TakeOver {...ways} onUse={(id) => void ways.use(id)} onConfigure={onConfigure} />
          <ChooseOther first={ways.configured.length === 0} onConfigure={onConfigure} />
          {/* Off already: only the scenes below still ask for the polish. */}
          {settings.engines.refine_enabled && (
            <Button
              size="sm"
              variant="outline"
              loading={ways.busy === "off"}
              disabled={ways.busy !== undefined}
              onClick={() => {
                void ways.turnOff().then((done) => {
                  // The core drops the notice that it stopped by itself; the card before it asks
                  // for a service that is no longer wanted.
                  if (done && form !== "stopped") close();
                });
              }}>
              {t("refineRetired.recognitionOnly")}
            </Button>
          )}
          <Tutorial className="ml-1" />
        </div>
        {stopped !== undefined && stopped.scenes > 0 && (
          <p
            className="flex flex-wrap items-center gap-x-3 gap-y-1"
            data-testid="refine-retired-scenes">
            {t("refineRetired.scenes", { n: stopped.scenes })}
            <Button size="sm" variant="text" onClick={onOpenScenes}>
              {t("refineRetired.openScenes")}
            </Button>
          </p>
        )}
      </div>
    </Banner>
  );
}

/** Which of the card's forms is due, if any. It stands while the dialog is still to come as well: a
 *  take, or something else over the page, may keep that waiting. */
function formOf(
  stopped: UiState["refine_retired"],
  closing: UiState["refine_closing"],
): "announced" | "due" | "stopped" | undefined {
  if (stopped !== undefined) return "stopped";
  if (closing?.reminder === undefined) return undefined;
  return closing.due ? "due" : "announced";
}

export interface BuiltinPolishDialogProps {
  /** The app has room for it now: nothing else is open, and no take is running. */
  open: boolean;
  /** It was answered, one way or another, and does not come back; the card stays. */
  onAnswered: () => void;
  onConfigure: OnConfigure;
}

/** The closing of the built-in AI polish, told once to whoever uses it (docs/dictation.md §3.19):
 *  why, what it means, that recognition is not affected, and what to choose. Nothing is chosen for
 *  the user, and no button has the focus: the dialog comes unasked, and a key meant for something
 *  else must not answer it. */
export function BuiltinPolishDialog({ open, onAnswered, onConfigure }: BuiltinPolishDialogProps) {
  const { refine_closing: closing } = useUiState();
  const i18n = useI18n();
  const { t } = i18n;
  const ways = useWaysOut();
  if (closing === undefined) return null;
  const { title, lines } = refineClosingText(closing, i18n);
  const [why, recognition, groq] = lines;
  const configure: OnConfigure = (provider) => {
    onAnswered();
    if (provider === undefined) onConfigure();
    else onConfigure(provider);
  };
  return (
    <Dialog
      open={open}
      title={title}
      width={560}
      onClose={onAnswered}
      hint={<Tutorial />}
      actions={
        <>
          <Button size="sm" variant="ghost" onClick={onAnswered}>
            {t("refineClosing.later")}
          </Button>
          <ChooseOther first={ways.configured.length === 0} onConfigure={configure} />
          <TakeOver
            {...ways}
            onUse={(id) => {
              void ways.use(id).then((done) => {
                if (done) onAnswered();
              });
            }}
            onConfigure={configure}
          />
        </>
      }>
      <div className="flex flex-col gap-2.5" data-testid="polish-closing">
        <p>{why}</p>
        <p className="text-fg">{recognition}</p>
        {ways.only !== undefined ? <ReadyService service={ways.only} /> : null}
        {ways.configured.length === 0 && <p>{groq}</p>}
      </div>
    </Dialog>
  );
}
