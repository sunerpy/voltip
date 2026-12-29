import {
  type LocalPreview,
  type MissingField,
  type ProviderDraft,
  type ProviderId,
  type ProviderStatus,
  type ServiceKind,
  type ServiceStatus,
  type SiteId,
  REASONING_EFFORTS,
  type ReasoningEffort,
  type SaveMode,
  type SaveResult,
  automaticChat,
  asrAbilityHelp,
  asrCardAbilities,
  checkProbeDraft,
  chatDraft,
  chatDraftIssue,
  checkProviderDraft,
  choosesInterface,
  clearedSecret,
  credentialDraft,
  deleteProviderKey,
  draftModel,
  draftSecret,
  isStreamingModel,
  keyDeletedText,
  missingField,
  modelDisplayName,
  modelListHelp,
  modelOptions,
  otherKeyUse,
  probeText,
  providerCardBadges,
  providerDraft,
  providerStanding,
  providerTagline,
  realtimeModel,
  saveProvider,
  saveResultText,
  secretStateLabel,
  setupPageLabel,
  setupSteps,
  siteOf,
  siteUrl,
  switchProvider,
  standInTakesWhole,
} from "@voltip/shared";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { Drawer, DrawerBody, DrawerFooter } from "../../components/Drawer";
import { Icon, type IconName } from "../../components/Icon";
import { IconButton } from "../../components/IconButton";
import { Input } from "../../components/Input";
import { LampText } from "../../components/LampText";
import { Segmented } from "../../components/Segmented";
import { Select } from "../../components/Select";
import { CardGrid } from "../../components/SettingsLayout";
import { cx } from "../../cx";
import { useI18n } from "../../i18n/I18nProvider";
import { useFeatureShell } from "../shell";
import { BuiltinUsage, UsageInline, useServiceUsage } from "../usage/Usage";
import { CredentialFields } from "./CredentialFields";
import { ChatFields } from "./ChatFields";
import { ClosingTag } from "./ClosingTag";
import { providerTutorial } from "./KeyLinks";
import { ProviderMark, hasProviderMark } from "./ProviderMark";
import { useModelRefresh } from "./useModelRefresh";
import { useProviderProbe } from "./useProviderProbe";

/** The model select's last option: type any other model id. */
const OTHER_MODEL = "__other__";

/** The effort select's "not set" choice (no `reasoning` in the request). */
const NO_EFFORT = "";

/** The app's own icon of each provider: the on-device and custom ones always, a vendor when it has
 *  no mark of its own (`PROVIDER_MARKS`). */
const ICONS: Readonly<Record<ProviderId, IconName>> = {
  builtin: "cloud",
  local: "cpu",
  openai: "cloud",
  groq: "cloud",
  google: "cloud",
  xai: "cloud",
  mistral: "cloud",
  siliconflow: "cloud",
  aliyun: "cloud",
  volcengine_speech: "cloud",
  tencent: "cloud",
  iflytek: "cloud",
  iflytek_rtasr: "cloud",
  baidu: "cloud",
  stepfun: "cloud",
  deepseek: "cloud",
  kimi: "cloud",
  glm: "cloud",
  volcengine: "cloud",
  hunyuan: "cloud",
  mimo: "cloud",
  openrouter: "cloud",
  trustedrouter: "cloud",
  ollama: "monitor",
  custom: "link",
};

/** How wide a provider's drawer gets: the on-device models need two columns of model cards. */
const DRAWER_WIDTH = 480;
const LOCAL_DRAWER_WIDTH = 720;

export interface ProviderCardsProps {
  /** The desktop fits the configured services and trial on one surface.
   * The phone keeps its cards with a full summary of each service. */
  layout?: "grid" | "rows";
  footer?: ReactNode;
  kind: ServiceKind;
  providers: readonly ProviderStatus[];
  /** The grid's name: the section's title. */
  label: string;
  /** The on-device provider's settings (the desktop's model library); a shell without local
   *  models never lists that provider. */
  localBody?: ReactNode;
  /** The provider whose drawer is open at first (a usage notice's 下载本机模型), and the one a link
   *  opens on a page that is up already: a new value opens that drawer. */
  initialOpen?: ProviderId;
  /** A drawer was closed: the page forgets the link that opened it, so that it opens again. */
  onClosed?: () => void;
  /** The shell shows a live preview while recording (the desktop, `CoreConfig.shows_live_preview`):
   *  the built-in service's own, or the downloaded Live preview model's (docs/dictation.md §3.15). */
  previews?: boolean;
}

/** The providers of one service (docs/dictation.md §3) as a grid of cards: each card names the
 *  provider, where its requests go, whether it can run and the model in effect, with 设为当前 to
 *  switch to it. One that lacks its key, address or model is never switched to: its card has 填写密钥
 *  (or what else is missing) instead, which opens its settings on that field. The providers in use,
 *  on the fallback list or set up come first, the others under 更多服务商. A click on a card opens its
 *  settings in a drawer: the built-in service explains itself, the on-device provider holds the
 *  shell's `localBody`, every other one is the form for its key, endpoint and model, one field per
 *  row, with 测试连接. The desktop's two model pages and the phone's webview settings both use it. */
export function ProviderCards({
  layout = "grid",
  footer,
  kind,
  providers,
  label,
  localBody,
  initialOpen,
  onClosed,
  previews = false,
}: ProviderCardsProps) {
  const { t } = useI18n();
  const settings = useUiState().settings.engines;
  const [openId, setOpenId] = useState<ProviderId | undefined>(initialOpen);
  // Whether the drawer opens on what the provider lacks: a link and 填写… ask for that, a click on
  // the card does not.
  const [filling, setFilling] = useState(initialOpen !== undefined);
  const [linked, setLinked] = useState(initialOpen);
  if (linked !== initialOpen) {
    setLinked(initialOpen);
    if (initialOpen !== undefined) {
      setOpenId(initialOpen);
      setFilling(true);
    }
  }
  const open = providers.find((p) => p.id === openId);
  const [expanded, setExpanded] = useState(false);
  const more = providers.filter((p) => providerStanding(p, kind, settings) === "untouched");
  const set = providers.filter((p) => !more.includes(p));
  const root = useRef<HTMLDivElement>(null);
  const [closed, setClosed] = useState<ProviderId | undefined>(undefined);
  // A save may move the card to the first list, and the focus the drawer gave back goes with the
  // old one: it returns to the card where that is now.
  const closedIn = closed === undefined ? undefined : set.some((p) => p.id === closed);
  useEffect(() => {
    if (closedIn === undefined || document.activeElement !== document.body) return;
    root.current
      ?.querySelector<HTMLElement>(`[data-testid="provider-${kind}-${closed}"] button`)
      ?.focus();
  }, [closed, closedIn, kind]);
  const rows = layout === "rows";
  const hasMore = more.length > 0 && set.length > 0;
  const fold = rows && more.length > 6;
  // Even in the short catalogue, a user-supplied endpoint stays reachable.
  const custom = more.find((p) => p.id === "custom");
  const preview = custom
    ? [...more.filter((p) => p !== custom).slice(0, 5), custom]
    : more.slice(0, 6);
  // A deep link into a folded part of the catalogue needs a mounted focus
  // target when the drawer closes.
  const needsFullList = (key: ProviderId | undefined) =>
    key !== undefined && more.some((p) => p.id === key) && !preview.some((p) => p.id === key);
  const showAll = expanded || !fold || needsFullList(openId);
  const grid = (list: readonly ProviderStatus[], name: string, extra = false) => {
    const items = list.map((p) => (
      <div role="listitem" key={p.id} className="flex min-w-0">
        <ProviderTile
          provider={p}
          kind={kind}
          layout={rows ? (extra ? "catalogue" : "row") : "grid"}
          previews={previews}
          open={p.id === openId}
          onOpen={(fill) => {
            setFilling(fill);
            setClosed(undefined);
            setOpenId(p.id);
          }}
        />
      </div>
    ));
    return rows ? (
      <div
        role="list"
        aria-label={name}
        className={extra ? "provider-catalogue desktop-card" : "provider-rows"}
        data-expanded={extra ? showAll : undefined}>
        {items}
      </div>
    ) : (
      <CardGrid min={280} role="list" aria-label={name} className="gap-4">
        {items}
      </CardGrid>
    );
  };
  const primary = grid(hasMore ? set : providers, label);
  return (
    <div ref={root} className="contents">
      {rows ? (
        <div className="provider-stack desktop-card">
          {primary}
          {footer}
        </div>
      ) : (
        <>
          {primary}
          {footer}
        </>
      )}
      {hasMore && (
        <>
          {rows ? (
            <div className="desktop-section-heading">
              <h3>{t("engines.moreProviders")}</h3>
              {fold && (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={expanded}
                  onClick={() => setExpanded((value) => !value)}>
                  {expanded ? t("common.collapse") : t("engines.showAllProviders")}
                  <Icon name="chevronDown" className={expanded ? "rotate-180" : ""} size={15} />
                </Button>
              )}
            </div>
          ) : (
            <h4 className="mt-3 text-body font-semibold text-fg">{t("engines.moreProviders")}</h4>
          )}
          {grid(showAll ? more : preview, t("engines.moreProviders"), true)}
        </>
      )}
      {open !== undefined && (
        <ProviderDetail
          key={`${open.id}-${kind}`}
          provider={open}
          kind={kind}
          localBody={localBody}
          previews={previews}
          focus={filling ? missingField(open[kind]) : undefined}
          onClose={() => {
            setOpenId(undefined);
            if (rows && needsFullList(open.id)) setExpanded(true);
            setClosed(open.id);
            onClosed?.();
          }}
        />
      )}
    </div>
  );
}

/** The provider's icon on a block: a soft accent one for the provider in use, never a solid one. A
 *  vendor shows its own mark in its own colours, the built-in service the app's; the on-device and
 *  custom providers keep the app's icons. */
function ProviderIcon({ id, active }: { id: ProviderId; active: boolean }) {
  const mark = hasProviderMark(id);
  return (
    <span
      className={cx(
        "flex size-8 shrink-0 items-center justify-center rounded-control",
        active ? "bg-accent-soft" : "bg-inset",
        mark ? "text-fg" : active ? "text-accent-text" : "text-fg-muted",
      )}>
      {mark ? <ProviderMark id={id} size={18} /> : <Icon name={ICONS[id]} size={16} />}
    </span>
  );
}

function StateBadges({ provider, kind }: { provider: ProviderStatus; kind: ServiceKind }) {
  const { t } = useI18n();
  const settings = useUiState().settings.engines;
  return (
    <>
      {providerCardBadges(provider, kind, settings, t).map((b) =>
        b.tone === "muted" ? (
          <span
            key={b.text}
            data-tone="muted"
            className="text-caption leading-normal whitespace-nowrap text-fg-muted">
            {b.text}
          </span>
        ) : (
          <Badge key={b.text} tone={b.tone}>
            {b.text}
          </Badge>
        ),
      )}
      {kind === "llm" && <ClosingTag provider={provider.id} />}
    </>
  );
}

/** Reports that `provider` serves `kind` now, with 撤销 back to the one before it. */
function useSwitched(provider: ProviderStatus, kind: ServiceKind) {
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t } = useI18n();
  const { asr_provider: asr, llm_provider: llm } = useUiState().engines;
  const before = kind === "asr" ? asr : llm;
  return (text: string) => {
    if (before === undefined || before === provider.id) {
      notify(text);
      return;
    }
    notify(text, "neutral", {
      label: t("engines.undo"),
      onClick: () => {
        void switchProvider(backend, kind, before).then((result) => {
          notify(
            saveResultText(result, { provider: before, mode: "use" }, t),
            ...failureTone(result),
          );
        });
      },
    });
  };
}

/** Switches `kind` to `provider` and reports it once it is written, or why it was not; `done` runs
 *  after a switch that was. `switching` is true meanwhile. */
function useSwitch(provider: ProviderStatus, kind: ServiceKind) {
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t } = useI18n();
  const switched = useSwitched(provider, kind);
  const [switching, setSwitching] = useState(false);
  const use = async (done?: () => void) => {
    setSwitching(true);
    const result = await switchProvider(backend, kind, provider.id);
    setSwitching(false);
    const text = saveResultText(result, { provider: provider.id, mode: "use" }, t);
    if (!result.ok) {
      notify(text, "danger");
      return;
    }
    switched(text);
    done?.();
  };
  return { use, switching };
}

/** `notify`'s tone for a result: a failure is a danger one, a success the plain one. */
function failureTone(result: SaveResult): ["danger"] | [] {
  return result.ok ? [] : ["danger"];
}

/** One card: the whole card opens the drawer (its name is the button, stretched over the card), and
 *  its action sits above that: 设为当前, or what to fill in before it can be. */
function ProviderTile({
  layout,
  provider,
  kind,
  previews,
  open,
  onOpen,
}: {
  layout: "grid" | "catalogue" | "row";
  provider: ProviderStatus;
  kind: ServiceKind;
  previews: boolean;
  open: boolean;
  /** `fill`: on the field the provider lacks. */
  onOpen: (fill: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const { use, switching } = useSwitch(provider, kind);
  const service = provider[kind];
  if (service === undefined) return null;
  const name = t(`engines.provider.${provider.id}`);
  const missing = missingField(service);
  // docs/dictation.md §3.15: what its recognition models can do, before the card is opened.
  const abilities = kind === "asr" ? asrCardAbilities(provider, previews, t) : [];
  const model =
    provider.id === "local"
      ? modelDisplayName(
          service.model,
          state.models.find((m) => m.id === service.model)?.name ?? service.model,
          locale,
        )
      : service.model;
  return (
    <article
      aria-label={name}
      title={providerTagline(provider, kind, t)}
      data-testid={`provider-${kind}-${provider.id}`}
      data-selected={service.active || undefined}
      data-open={open || undefined}
      className={cx(
        "relative flex min-w-0 flex-1 flex-col gap-3 rounded-inner border p-4 transition-colors",
        service.active
          ? "border-accent/40 bg-accent-soft/40"
          : "border-line bg-inner hover:border-fg-subtle",
        open && "inset-ring-2 inset-ring-accent",
      )}>
      <div className="provider-heading flex items-start gap-3">
        <ProviderIcon id={provider.id} active={service.active} />
        <div className="provider-name flex min-w-0 flex-1 flex-col gap-0.5">
          <button
            type="button"
            aria-haspopup="dialog"
            aria-expanded={open}
            onClick={() => {
              onOpen(false);
            }}
            className="line-clamp-2 text-left text-body leading-normal font-semibold text-fg outline-none after:absolute after:inset-0 after:rounded-inner focus-visible:after:inset-ring-2 focus-visible:after:inset-ring-accent">
            {name}
          </button>
          <span className="provider-tagline line-clamp-2 wrap-anywhere text-aux leading-normal text-fg-muted">
            {providerTagline(provider, kind, t)}
          </span>
          {abilities.length > 0 && (
            <span
              className="provider-abilities mt-1 flex flex-wrap gap-1"
              data-testid="provider-abilities">
              {abilities.map((a) => (
                <Badge key={a} tone="neutral">
                  {a}
                </Badge>
              ))}
            </span>
          )}
        </div>
        <span className="provider-badges flex shrink-0 flex-wrap items-center justify-end gap-1">
          <StateBadges provider={provider} kind={kind} />
        </span>
      </div>
      <div className="provider-actions mt-auto flex flex-wrap items-end gap-x-3 gap-y-2 border-t border-border pt-3">
        {/* The day's use on a line of its own: beside the model it left the model's name three
            letters. */}
        {provider.id === "builtin" && state.usage.builtin && <TileUsage kind={kind} />}
        <div className="provider-title flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-caption leading-normal text-fg-subtle">
            {t("engines.field.model")}
          </span>
          <span
            className={cx(
              "mono truncate text-aux leading-normal",
              model.length > 0 ? "text-fg" : "text-fg-subtle",
            )}
            data-testid="provider-model"
            title={model}>
            {model.length > 0 ? model : "—"}
          </span>
        </div>
        {layout === "row" &&
          !open &&
          !service.active &&
          missing === undefined &&
          service.issue === undefined &&
          provider.id !== "local" &&
          provider.id !== "builtin" && <SavedProbe provider={provider} kind={kind} />}
        {missing !== undefined ? (
          <Button
            size="sm"
            variant="text"
            className="relative z-10"
            aria-haspopup="dialog"
            onClick={() => {
              onOpen(true);
            }}>
            {t(`engines.fill.${missing}`)}
          </Button>
        ) : (
          !service.active &&
          service.issue === undefined && (
            <Button
              size="sm"
              variant="text"
              className="relative z-10"
              loading={switching}
              onClick={() => {
                void use();
              }}
              title={t("engines.useTitle", {
                provider: name,
                service: t(`engines.service.${kind}`),
              })}>
              {t("engines.setCurrent")}
            </Button>
          )
        )}
      </div>
      {layout !== "grid" && (
        <Icon
          name={provider.id === "custom" && layout === "catalogue" ? "plus" : "chevronRight"}
          size={15}
          className="provider-tail"
        />
      )}
    </article>
  );
}

/** Test only the values the user already saved. The drawer owns edited values. */
function SavedProbe({ provider, kind }: { provider: ProviderStatus; kind: ServiceKind }) {
  const { t } = useI18n();
  const probe = useProviderProbe(provider.id, kind);
  const answer = probe.report
    ? probeText(probe.report, t, provider.lists_models === false)
    : undefined;
  return (
    <div className="provider-test">
      <Button size="sm" variant="text" loading={probe.pending} onClick={() => probe.run({})}>
        {probe.pending ? t("engines.probing") : t("engines.probe")}
      </Button>
      {answer && !probe.pending && (
        <span role="status">
          <LampText tone={answer.ok ? "ok" : "danger"} size="sm">
            {answer.text}
          </LampText>
        </span>
      )}
    </div>
  );
}

/** The built-in service's card: today's use on one line, once the service reported. */
function TileUsage({ kind }: { kind: ServiceKind }) {
  const usage = useServiceUsage(kind);
  if (usage.tone === "pending") return null;
  return (
    <UsageInline
      usage={usage}
      barWidth={56}
      className="provider-quota w-full justify-between"
      data-testid={`provider-${kind}-usage`}
    />
  );
}

export interface ProviderDetailProps {
  provider: ProviderStatus;
  kind: ServiceKind;
  onClose: () => void;
  localBody?: ReactNode;
  /** `ProviderCardsProps.previews`. */
  previews?: boolean;
  /** The field the drawer opens on. */
  focus?: MissingField | undefined;
}

/** One provider's settings for one service, in the drawer a card opens. */
export function ProviderDetail({
  provider,
  kind,
  onClose,
  localBody,
  previews = false,
  focus,
}: ProviderDetailProps) {
  const { t } = useI18n();
  const service = provider[kind];
  if (service === undefined) return null;
  const name = t(`engines.provider.${provider.id}`);
  return (
    <Drawer
      open
      onClose={onClose}
      title={name}
      icon={ICONS[provider.id]}
      {...(hasProviderMark(provider.id)
        ? { mark: <ProviderMark id={provider.id} size={20} /> }
        : {})}
      iconTone={service.active ? "accent" : "neutral"}
      badges={<StateBadges provider={provider} kind={kind} />}
      description={t(`engines.providerNote.${provider.id}`)}
      width={provider.id === "local" ? LOCAL_DRAWER_WIDTH : DRAWER_WIDTH}
      data-testid={`provider-${kind}-${provider.id}-detail`}>
      {provider.id === "builtin" ? (
        <BuiltinDetail
          provider={provider}
          kind={kind}
          service={service}
          previews={previews}
          onClose={onClose}
        />
      ) : provider.id === "local" ? (
        <>
          <DrawerBody>{localBody}</DrawerBody>
          <UseFooter provider={provider} kind={kind} service={service} onClose={onClose} />
        </>
      ) : (
        <ProviderForm
          provider={provider}
          kind={kind}
          service={service}
          previews={previews}
          focus={focus}
          onClose={onClose}
        />
      )}
    </Drawer>
  );
}

/** 设为当前 alone, for a provider with nothing to save; nothing for the one in use or one that cannot
 *  run yet. */
function UseFooter({
  provider,
  kind,
  service,
  onClose,
}: {
  provider: ProviderStatus;
  kind: ServiceKind;
  service: ServiceStatus;
  onClose: () => void;
}) {
  const { t } = useI18n();
  const { use, switching } = useSwitch(provider, kind);
  if (service.active || service.issue !== undefined) return null;
  return (
    <DrawerFooter className="justify-end">
      <Button
        variant="primary"
        loading={switching}
        onClick={() => {
          void use(onClose);
        }}>
        {switching ? t("engines.saving") : t("engines.setCurrent")}
      </Button>
    </DrawerFooter>
  );
}

/** The eyebrow over one group of fields, with an action beside it. */
function Group({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3">
      <div className="flex min-h-5 items-center justify-between gap-3">
        <h3 className="eyebrow first-letter:uppercase">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

function Help({ children, ...rest }: { children: ReactNode; "data-testid"?: string }) {
  return (
    <p className="text-aux leading-normal text-fg-muted" data-testid={rest["data-testid"]}>
      {children}
    </p>
  );
}

/** 配置方法 (docs/dictation.md §3.16): what to do at the vendor before the form works, with its
 *  pages: where the service is activated, where the key is made, and this provider's section of
 *  the guide, and its illustrated tutorial where there is one. The shell opens the catalogue's
 *  addresses; the webview only names them. */
function SetupGuide({ provider, site }: { provider: ProviderStatus; site: SiteId | undefined }) {
  const { backend } = useBackend();
  const { t, locale, messages } = useI18n();
  const steps = setupSteps(provider.id, messages);
  const tutorial = providerTutorial(provider.id);
  return (
    <Group
      title={t("engines.setup.title")}
      action={
        tutorial !== undefined && (
          <Button
            size="sm"
            variant="text"
            icon="external"
            data-testid="provider-tutorial"
            onClick={() => {
              backend.guideOpen(tutorial, locale).catch(() => undefined);
            }}>
            {t("engines.setup.tutorial")}
          </Button>
        )
      }>
      {steps.length > 0 && (
        <ol
          className="flex list-decimal flex-col gap-1 pl-5 text-aux leading-normal text-fg-muted"
          data-testid="provider-setup-steps">
          {steps.map((step) => (
            <li key={step}>{step}</li>
          ))}
        </ol>
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {provider.setup === true && (
          <Button
            size="sm"
            variant="text"
            icon="external"
            data-testid="provider-setup"
            onClick={() => {
              void backend.providerConsoleOpen(provider.id, "setup");
            }}>
            {setupPageLabel(provider.id, messages)}
          </Button>
        )}
        {provider.console && (
          <Button
            size="sm"
            variant="text"
            icon="external"
            data-testid="provider-console"
            onClick={() => {
              void backend.providerConsoleOpen(provider.id, undefined, site);
            }}>
            {t("engines.getKey")}
          </Button>
        )}
        <Button
          size="sm"
          variant="text"
          icon="external"
          data-testid="provider-guide"
          onClick={() => {
            backend.guideOpen("providers", locale, provider.id).catch(() => undefined);
          }}>
          {t("engines.setup.guide")}
        </Button>
      </div>
    </Group>
  );
}

/** Under a recognition model (docs/dictation.md §3.15): how `model` hears a take and where the
 *  dictionary's terms go, for the shell this is. */
function AbilityHelp({
  provider,
  url,
  model,
  previews,
}: {
  provider: ProviderId;
  url: string;
  model: string;
  previews: boolean;
}) {
  const { t } = useI18n();
  const state = useUiState();
  const engines = state.settings.engines;
  const preview = previews ? state.models.find(isStreamingModel) : undefined;
  // docs/dictation.md §11.10: 本地模型预览 has its own switch.
  const localPreview: LocalPreview =
    preview === undefined
      ? "none"
      : !engines.local_preview
        ? "off"
        : preview.state.kind === "installed"
          ? "installed"
          : "missing";
  // §11.10: the built-in service writes the text of the streaming output modes itself, so its line
  // follows the mode a take with this provider runs in: the one in effect for the provider in
  // use, the one the settings choose for another (on a computer the built-in service runs both
  // streaming modes, while a realtime model runs 整段输出 as 边说边识别).
  // While a fallback model stands in and the streaming modes run whole, the selected service is
  // not in use: its line says what it does in the mode the settings choose (the review of
  // 2026-11-24).
  const outputMode =
    provider === state.engines.asr_provider && !standInTakesWhole(state.engines)
      ? state.engines.effective_output_mode
      : engines.output_mode;
  const lines = asrAbilityHelp(
    provider,
    url,
    model,
    { previews, providerPreview: engines.provider_preview, localPreview, outputMode },
    t,
  );
  return (
    <div className="flex flex-col gap-0.5" data-testid="provider-abilities-help">
      {lines.map((line) => (
        <Help key={line}>{line}</Help>
      ))}
    </div>
  );
}

function BuiltinDetail({
  provider,
  kind,
  service,
  previews,
  onClose,
}: {
  provider: ProviderStatus;
  kind: ServiceKind;
  service: ServiceStatus;
  previews: boolean;
  onClose: () => void;
}) {
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t } = useI18n();
  const probe = useProviderProbe(provider.id, kind);
  // The build may offer several models (user request 2026-10-08); the first is its default, kept
  // as no choice at all so that a newer build's default follows.
  const choose = async (model: string) => {
    const result = await saveProvider(backend, {
      provider: provider.id,
      kind,
      draft: { model: model === service.presets[0] ? "" : model, baseUrl: "", key: "" },
      mode: "save",
    });
    notify(
      saveResultText(result, { provider: provider.id, mode: "save" }, t),
      ...failureTone(result),
    );
  };
  return (
    <>
      <DrawerBody>
        <BuiltinUsage kind={kind} />
        <Group title={t(`engines.service.${kind}`)}>
          <Help>{t("engines.builtinBody")}</Help>
          {service.presets.length > 1 ? (
            <Select
              label={t("engines.field.model")}
              mono
              wrap
              value={service.model}
              onChange={(model) => {
                void choose(model);
              }}
              options={service.presets.map((m) => ({ value: m, label: m }))}
              data-testid={`builtin-${kind}-model`}
            />
          ) : (
            <div className="mono text-aux break-all text-fg">
              {t("engines.model", { model: service.model })}
            </div>
          )}
          {kind === "asr" && (
            <AbilityHelp provider={provider.id} url="" model={service.model} previews={previews} />
          )}
          <ProbePanel
            probe={probe}
            onRun={() => {
              probe.run({});
            }}
          />
        </Group>
      </DrawerBody>
      <UseFooter provider={provider} kind={kind} service={service} onClose={onClose} />
    </>
  );
}

/** 测试连接 and what it answered, or that it has not run yet. */
function ProbePanel({
  probe,
  onRun,
  checked = false,
  issue,
}: {
  probe: ReturnType<typeof useProviderProbe>;
  onRun: () => void;
  /** The vendor lists no models: an answer checked the credential. */
  checked?: boolean;
  /** Why the last 测试连接 was not sent (a credential field left empty), shown instead of an
   *  earlier answer. */
  issue?: string | undefined;
}) {
  const { t } = useI18n();
  const result =
    issue !== undefined
      ? { ok: false, text: issue }
      : probe.report
        ? probeText(probe.report, t, checked)
        : undefined;
  return (
    <div className="flex flex-wrap items-center gap-3 rounded-inner bg-inset px-3 py-2.5">
      <Button size="sm" variant="outline" icon="refresh" loading={probe.pending} onClick={onRun}>
        {probe.pending ? t("engines.probing") : t("engines.probe")}
      </Button>
      {result !== undefined && !probe.pending ? (
        <span role="status" data-testid="probe-result">
          <LampText tone={result.ok ? "ok" : "danger"} size="sm">
            {result.text}
          </LampText>
        </span>
      ) : (
        !probe.pending && <span className="text-aux text-fg-subtle">{t("engines.probeIdle")}</span>
      )}
    </div>
  );
}

function ProviderForm({
  provider,
  kind,
  service,
  previews,
  focus,
  onClose,
}: {
  provider: ProviderStatus;
  kind: ServiceKind;
  service: ServiceStatus;
  previews: boolean;
  focus: MissingField | undefined;
  onClose: () => void;
}) {
  const { backend } = useBackend();
  const { notify, confirm } = useFeatureShell();
  const switched = useSwitched(provider, kind);
  /** Where the drawer puts the focus as it opens (`Drawer`). */
  const autofocus = (field: MissingField) => (focus === field ? { "data-autofocus": "" } : {});
  const { t, locale } = useI18n();
  const state = useUiState();
  const name = t(`engines.provider.${provider.id}`);
  // A credential of several fields is edited field by field (docs/dictation.md §3.15).
  const opened = () => {
    const credential = credentialDraft(provider, service);
    const draft = providerDraft(state.settings.engines, provider.id, kind);
    return credential === undefined ? draft : { ...draft, credential };
  };
  const [draft, updateDraft] = useState(opened);
  const [chatOpen, setChatOpen] = useState(false);
  const chat = chatDraft(state.settings.engines, provider, kind, draft);
  const [showKey, setShowKey] = useState(false);
  const [problem, setProblem] = useState<string | undefined>(undefined);
  const setDraft = (next: ProviderDraft) => {
    updateDraft(next);
    setProblem(undefined);
  };
  const [probeIssue, setProbeIssue] = useState<string | undefined>(undefined);
  const probe = useProviderProbe(provider.id, kind);
  const probed = probe.report?.result === "ok" ? (probe.report.models ?? []) : [];
  // The address the form's requests would go to: what it holds, else the official one.
  const url =
    draft.baseUrl.trim().length > 0 ? draft.baseUrl.trim() : (service.default_base_url ?? "");
  const options = modelOptions(
    service,
    probed,
    t,
    { value: OTHER_MODEL, label: t("engines.field.modelOther") },
    kind === "asr" ? realtimeModel(provider.id, url) : undefined,
  );
  const choices = options.filter((o) => o.value !== OTHER_MODEL).map((o) => o.value);
  const effectiveModel = draftModel(draft, service, kind);
  const [typing, setTyping] = useState(() => choices.length === 0);
  const selectValue = typing || !choices.includes(effectiveModel) ? OTHER_MODEL : effectiveModel;
  const takesKey = provider.key !== "none";
  const shared =
    provider.asr !== undefined && provider.llm !== undefined && provider.id !== "custom";
  const secret = secretStateLabel(service.key, locale);
  // docs/dictation.md §3.2: a vendor with a Chinese and an international site.
  const sites = service.sites ?? [];
  const site = siteOf(service, draft.baseUrl);
  // docs/dictation.md §3.3: the provider's latest models as the drawer opens, and again each time
  // the model list opens.
  const refreshModels = useModelRefresh(provider.id, kind);
  useEffect(() => {
    refreshModels();
  }, [refreshModels]);

  /** What is being written now, by the button pressed; every action waits for it. */
  const [busy, setBusy] = useState<SaveMode | "reset" | "delete" | undefined>(undefined);
  const shown = useRef(true);
  useEffect(() => {
    shown.current = true;
    return () => {
      shown.current = false;
    };
  }, []);
  /** The form's line about a write that failed; the toast once the form is closed. */
  const failed = (text: string) => {
    if (shown.current) setProblem(text);
    else notify(text, "danger");
  };

  /** Checks the draft and writes it as `mode` asks (docs/dictation.md §3.19): the key first, then the
   *  settings. The form reports and closes once both are written; on a failure it stays, with what
   *  was typed, and says how far it came. */
  const save = async (mode: SaveMode) => {
    const chatIssue = chatDraftIssue(state.settings.engines, chat, t);
    if (chatIssue !== undefined) setChatOpen(true);
    const issue = chatIssue ?? checkProviderDraft(draft, provider, kind, t);
    setProblem(issue);
    if (issue !== undefined) return;
    setBusy(mode);
    const result = await saveProvider(backend, { provider: provider.id, kind, draft, chat, mode });
    setBusy(undefined);
    // A stored key leaves the form, unless the fields were edited meanwhile.
    if (result.saved.includes("key"))
      updateDraft((now) => (now === draft ? clearedSecret(now) : now));
    const text = saveResultText(result, { provider: provider.id, mode }, t);
    if (!result.ok) {
      failed(text);
      return;
    }
    // The list for the endpoint and key just saved.
    refreshModels();
    if (mode === "use") switched(text);
    else notify(text);
    if (shown.current) onClose();
  };
  const deleteKey = async () => {
    setBusy("delete");
    const result = await deleteProviderKey(backend, provider.id, kind);
    setBusy(undefined);
    notify(keyDeletedText(result, provider.id, t), ...failureTone(result));
  };
  // The vendor's other service may run on the same key (docs/dictation.md §3.2).
  const elsewhere = otherKeyUse(state.engines, provider.id, kind);
  const askDeleteKey = () => {
    if (elsewhere === undefined) {
      void deleteKey();
      return;
    }
    confirm({
      title: t("engines.deleteKeyConfirm.title", { provider: name }),
      body: t(`engines.deleteKeyConfirm.${elsewhere.as}`, {
        service: t(`engines.service.${elsewhere.service}`),
      }),
      confirmLabel: t("engines.deleteKey"),
      tone: "danger",
      onConfirm: () => {
        void deleteKey();
      },
    });
  };
  const reset = async () => {
    setProblem(undefined);
    setBusy("reset");
    const result = await saveProvider(backend, {
      provider: provider.id,
      kind,
      draft: { model: "", baseUrl: "", key: "" },
      chat: chat && automaticChat(chat),
      mode: "save",
    });
    setBusy(undefined);
    if (!result.ok) {
      failed(saveResultText(result, { provider: provider.id, mode: "save" }, t));
      return;
    }
    const credential = credentialDraft(provider, service);
    const cleared: ProviderDraft = choosesInterface(provider.id, kind)
      ? { model: "", baseUrl: "", key: "", api: "chat_completions" }
      : { model: "", baseUrl: "", key: "" };
    setDraft(credential === undefined ? cleared : { ...cleared, credential });
    setTyping(false);
    notify(t("engines.resetDone", { provider: name }));
  };
  // docs/dictation.md §3.19: with the AI polish off, choosing its service may turn it on as well.
  const offersPolish = kind === "llm" && !service.active && !state.engines.refine_enabled;
  const action = (mode: SaveMode, variant: "primary" | "outline", label: string) => (
    <Button
      variant={variant}
      loading={busy === mode}
      disabled={busy !== undefined}
      onClick={() => {
        void save(mode);
      }}>
      {busy === mode ? t("engines.saving") : label}
    </Button>
  );

  // The key first where one is needed: it is what a new provider lacks. An address that has to be
  // typed comes before a key that may stay empty.
  const keyFields = takesKey && (
    <>
      {draft.credential !== undefined ? (
        <CredentialFields
          provider={provider}
          service={service}
          draft={draft.credential}
          autoFocus={focus === "key"}
          onChange={(credential) => {
            setDraft({ ...draft, credential });
          }}
        />
      ) : (
        <Input
          label={
            provider.key === "required" ? t("engines.field.key") : t("engines.field.keyOptional")
          }
          mono
          {...autofocus("key")}
          type={showKey ? "text" : "password"}
          autoComplete="off"
          value={draft.key}
          placeholder={
            service.key.set
              ? t("engines.field.keyPlaceholderSet")
              : t("engines.field.keyPlaceholderUnset")
          }
          onChange={(e) => {
            setDraft({ ...draft, key: e.target.value });
          }}
          help={
            !shared ? (
              t("engines.field.keyHelp")
            ) : service.key.set && draft.key.length === 0 ? (
              <span data-testid="provider-key-saved">
                <span className="mr-2 font-medium text-fg">{t("engines.field.keyUseSaved")}</span>
                {elsewhere === undefined
                  ? t("engines.field.keyShared", { provider: name })
                  : t("engines.field.keyUseSavedHelp", {
                      service: t(`engines.service.${elsewhere.service}`),
                    })}
              </span>
            ) : (
              t("engines.field.keyShared", { provider: name })
            )
          }
          trailing={
            <IconButton
              icon="eye"
              label={showKey ? t("engines.field.hideKey") : t("engines.field.showKey")}
              onClick={() => {
                setShowKey(!showKey);
              }}
            />
          }
        />
      )}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-aux empty:hidden">
        {/* An empty field says 尚未设置 itself. */}
        {service.key.set && (
          <>
            <span className="text-fg-subtle">{t("engines.field.keyState")}</span>
            <LampText tone={secret.tone} size="sm">
              <span data-testid="provider-key-state">{secret.text}</span>
            </LampText>
          </>
        )}
        {provider.quota === true && (
          <Button
            size="sm"
            variant="text"
            icon="external"
            data-testid="provider-quota"
            onClick={() => {
              void backend.providerConsoleOpen(provider.id, "quota");
            }}>
            {t("engines.viewQuota")}
          </Button>
        )}
        {service.key.source === "user" && (
          <Button
            size="sm"
            variant="text-danger"
            icon="trash"
            loading={busy === "delete"}
            disabled={busy !== undefined}
            onClick={askDeleteKey}>
            {t("engines.deleteKey")}
          </Button>
        )}
      </div>
      {provider.quota === true && (
        <Help data-testid="provider-quota-help">{t("engines.quotaHelp")}</Help>
      )}
    </>
  );
  const modelGroup = (
    <Group title={t(`engines.service.${kind}`)}>
      {choices.length > 0 && (
        <Select
          label={t("engines.field.model")}
          mono
          wrap
          value={selectValue}
          onChange={(value) => {
            if (value === OTHER_MODEL) {
              // A fresh field: the current model stays the placeholder.
              setTyping(true);
              setDraft({ ...draft, model: "" });
              return;
            }
            setTyping(false);
            setDraft({ ...draft, model: value });
          }}
          onOpen={refreshModels}
          options={options}
          {...(selectValue === OTHER_MODEL ? {} : autofocus("model"))}
          data-testid="provider-model-select"
        />
      )}
      {selectValue === OTHER_MODEL && (
        <Input
          label={t("engines.field.modelCustom")}
          mono
          {...autofocus("model")}
          value={draft.model}
          placeholder={kind === "llm" ? (service.presets[0] ?? "") : service.model}
          onChange={(e) => {
            setDraft({ ...draft, model: e.target.value });
          }}
        />
      )}
      <Help data-testid="provider-model-help">{modelListHelp(provider, service, t)}</Help>
      {kind === "asr" && (
        <AbilityHelp provider={provider.id} url={url} model={effectiveModel} previews={previews} />
      )}
      {choosesInterface(provider.id, kind) && (
        // docs/dictation.md §3.7: the custom clean-up's interface, and the Responses effort.
        <>
          <Select
            label={t("engines.field.api")}
            value={draft.api ?? "chat_completions"}
            onChange={(value) => {
              setDraft({
                ...draft,
                api: value === "responses" ? "responses" : "chat_completions",
              });
            }}
            options={[
              { value: "chat_completions", label: "Chat Completions" },
              { value: "responses", label: "Responses" },
            ]}
          />
          {draft.api === "responses" && (
            <Select
              label={t("engines.field.reasoning")}
              value={draft.reasoning ?? NO_EFFORT}
              onChange={(value) => {
                const reasoning = REASONING_EFFORTS.find((e) => e === value);
                const next = { ...draft };
                if (reasoning === undefined) delete next.reasoning;
                else next.reasoning = reasoning;
                setDraft(next);
              }}
              options={[
                { value: NO_EFFORT, label: t("engines.field.reasoningNone") },
                ...REASONING_EFFORTS.map((e: ReasoningEffort) => ({ value: e, label: e })),
              ]}
            />
          )}
          <Help data-testid="provider-api-help">
            {t("engines.field.apiHelp")}
            {draft.api === "responses" ? ` ${t("engines.field.reasoningHelp")}` : ""}
          </Help>
        </>
      )}
      {chat && (
        <>
          <Button
            variant="text-muted"
            size="sm"
            className="self-start"
            aria-expanded={chatOpen}
            icon={chatOpen ? "chevronDown" : "chevronRight"}
            onClick={() => setChatOpen(!chatOpen)}>
            {t("engines.chat.advanced")}
          </Button>
          {chatOpen && (
            <ChatFields
              key={JSON.stringify([chat.baseUrl, chat.model])}
              chat={chat}
              onChange={(edit) => setDraft({ ...draft, chat: edit })}
            />
          )}
        </>
      )}
    </Group>
  );
  const guide = <SetupGuide provider={provider} site={site} />;
  // Without a key the way to one stands right under its field; with one, what is changed now and
  // then comes first.
  const keyless = provider.key === "required" && !service.key.set;

  return (
    // Fields and actions alike: the tests look for both inside it.
    <div className="flex min-h-0 flex-1 flex-col" data-testid="provider-form">
      <DrawerBody>
        <Group title={t("engines.detail.connection")}>
          {provider.key === "required" && keyFields}
          {sites.length > 1 && (
            <div className="flex flex-col gap-1" data-testid="provider-site" data-site={site}>
              <span className="text-aux text-fg-muted">{t("engines.field.site")}</span>
              {/* Any other address in the field selects neither site. */}
              <Segmented<SiteId | "other">
                size="sm"
                label={t("engines.field.site")}
                value={site ?? "other"}
                onChange={(id) => {
                  if (id !== "other") setDraft({ ...draft, baseUrl: siteUrl(service, id) });
                }}
                options={sites.map((s) => ({ value: s.id, label: t(`engines.site.${s.id}`) }))}
                className="self-start"
              />
              <Help>{t("engines.field.siteHelp")}</Help>
            </div>
          )}
          <Input
            label={t("engines.field.baseUrl")}
            mono
            {...autofocus("url")}
            value={draft.baseUrl}
            placeholder={service.default_base_url ?? "http://127.0.0.1:8000/v1"}
            onChange={(e) => {
              setDraft({ ...draft, baseUrl: e.target.value });
            }}
            help={
              service.default_base_url === undefined
                ? t("engines.field.baseUrlHelpCustom")
                : provider.id === "aliyun"
                  ? t("engines.field.baseUrlHelpAliyun")
                  : t("engines.field.baseUrlHelpVendor")
            }
          />
          {provider.key !== "required" && keyFields}
          <ProbePanel
            probe={probe}
            checked={provider.lists_models === false}
            issue={probeIssue}
            onRun={() => {
              const issue = checkProbeDraft(draft, provider, kind, t);
              setProbeIssue(issue);
              if (issue === undefined)
                probe.run({ baseUrl: draft.baseUrl, key: draftSecret(draft), model: draft.model });
            }}
          />
        </Group>
        {keyless && guide}
        {modelGroup}
        {!keyless && guide}
      </DrawerBody>
      <DrawerFooter>
        {/* Over the buttons, where the press that caused it was: the fields may be scrolled. */}
        {problem !== undefined && (
          <p
            className="w-full text-aux leading-normal break-words text-danger"
            role="alert"
            data-testid="provider-problem">
            {problem}
          </p>
        )}
        <Button
          variant="ghost"
          loading={busy === "reset"}
          disabled={busy !== undefined}
          onClick={() => {
            void reset();
          }}>
          {t("engines.reset")}
        </Button>
        <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
          {action("save", service.active ? "primary" : "outline", t("engines.save"))}
          {!service.active &&
            action("use", offersPolish ? "outline" : "primary", t("engines.saveAndUse"))}
          {offersPolish && action("use_and_polish", "primary", t("engines.setCurrentAndPolish"))}
        </div>
      </DrawerFooter>
    </div>
  );
}
