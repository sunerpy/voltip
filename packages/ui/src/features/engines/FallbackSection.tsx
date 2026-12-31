import {
  type FallbackModel,
  type FallbackRowView,
  type FallbackSettings,
  type ProviderId,
  type ServiceKind,
  MAX_FALLBACK_MODELS,
  fallbackAddProblem,
  fallbackRows,
  fallbackSettingsOf,
  fallbackStatusOf,
  formatDateTime,
  localFallbackModels,
  modelDisplayName,
  modelOptions,
  moveEntry,
  providersFor,
  realtimeModel,
  fallbackPatch,
} from "@voltip/shared";
import { type ReactNode, useEffect, useState } from "react";
import { useBackend, useUiState } from "../../backend/BackendProvider";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { IconButton } from "../../components/IconButton";
import { Input } from "../../components/Input";
import { type LampTone } from "../../components/Lamp";
import { LampText } from "../../components/LampText";
import { Select } from "../../components/Select";
import { SettingsSection } from "../../components/SettingsLayout";
import { StatusRow } from "../../components/StatusRow";
import { Toggle } from "../../components/Toggle";
import { useI18n } from "../../i18n/I18nProvider";
import { useFeatureShell } from "../shell";
import { ClosingTag } from "./ClosingTag";
import { useModelRefresh } from "./useModelRefresh";

/** The model select's last option: type any other model id. */
const OTHER_MODEL = "__other__";

const TONE: Readonly<Record<FallbackRowView["state"], LampTone>> = {
  active: "ok",
  ready: "neutral",
  exhausted: "warn",
  cooling: "warn",
  issue: "warn",
  same: "off",
  duplicate: "off",
  not_for_local: "off",
};

/** A retry time as the rows show it. */
function retryTime(locale: Parameters<typeof formatDateTime>[0], at: number | undefined): string {
  return formatDateTime(locale, at ?? 0, {
    month: "numeric",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** A model id, or a dash for none. */
function shown(model: string): string {
  return model.length > 0 ? model : "—";
}

export interface FallbackSectionProps {
  kind: ServiceKind;
  /** Extra classes for the switch (the phone's touch size). */
  toggleClassName?: string;
  /** 服务出错时也改用备用模型 and the models of this computer in the recognition chain
   *  (docs/dictation.md §3.14): the desktop's pages; the phone offers neither. */
  outage?: boolean;
  /** The desktop groups both switches above an editor opened on demand. */
  grouped?: boolean;
}

/** 额度用完后改用备用模型 (docs/dictation.md §3.5) for one service: the switch, the chain — the
 *  selected model first, then the fallback models in order with what became of each (in use,
 *  available, out of quota until a time, a provider problem, skipped) — moving and removing them,
 *  adding one (a provider offering the service, one of its models), 重新检查 once a model ran out,
 *  and Model Studio's note on its 免费额度用完即停. With `outage` (the desktop, §3.14) also the switch
 *  that moves on when a service fails, failed models skipped for now, and the models of this
 *  computer for the recognition: added from the library, the only ones a selected model of this
 *  computer moves on to. Every change goes through `settings_patch_engines`; the desktop's two
 *  engines pages and the phone's use it. */
export function FallbackSection({
  kind,
  toggleClassName,
  outage = false,
  grouped = false,
}: FallbackSectionProps) {
  const { backend } = useBackend();
  const { notify } = useFeatureShell();
  const { t, locale } = useI18n();
  const state = useUiState();
  const settings = state.settings.engines;
  const config = fallbackSettingsOf(settings, kind);
  const status = fallbackStatusOf(state.engines, kind);
  const { rows } = fallbackRows(state.engines, kind);
  const selected = rows.find((r) => r.index === "selected");
  // The rows follow the core's resolution of the saved list; until it answers a change, an entry
  // shows without its state rather than another entry's.
  const resolved = (i: number): FallbackRowView | undefined => {
    const row = rows.find((r) => r.index === i);
    return row !== undefined && row.provider === config.models[i]?.provider ? row : undefined;
  };
  const save = (next: FallbackSettings) => {
    void backend.invoke("settings_patch_engines", { patch: fallbackPatch(kind, next) });
  };
  const name = (provider: ProviderId) => t(`engines.provider.${provider}`);
  // A model of this computer by its name in the library (§3.14); an id the library lost as it is.
  const localName = (id: string): string => {
    const model = state.models.find((m) => m.id === id);
    return model === undefined ? id : modelDisplayName(id, model.name, locale);
  };
  const modelOf = (provider: ProviderId, model: string): string =>
    provider === "local" && model.length > 0 ? localName(model) : shown(model);
  const label = (row: FallbackRowView): string => {
    switch (row.state) {
      case "exhausted":
        return t("engines.fallback.state.exhausted", { time: retryTime(locale, row.retryAtMs) });
      case "cooling":
        return t("fallbackOutage.state.cooling", { time: retryTime(locale, row.retryAtMs) });
      case "not_for_local":
        return t("fallbackOutage.state.notForLocal");
      case "issue":
        // docs/dictation.md §3.19: the row can only be removed, no key or address brings it back.
        return row.issue === "builtin_retired"
          ? t("engines.fallback.state.retired")
          : t(`engines.issue.${row.issue ?? "unavailable"}`);
      default:
        return t(`engines.fallback.state.${row.state}`);
    }
  };
  const onOutage = outage && config.on_outage === true;
  const onDevice = kind === "asr" && state.engines.asr_provider === "local";
  const notInUse =
    !config.enabled || status.in_use
      ? undefined
      : !onDevice
        ? onOutage
          ? t("fallbackOutage.notInUse.notReady")
          : t("engines.fallback.notInUse.notReady")
        : !outage
          ? t("engines.fallback.notInUse.local")
          : onOutage
            ? t("fallbackOutage.notInUse.localNone")
            : t("fallbackOutage.notInUse.localOff");
  const skipped = rows.some((r) => r.state === "exhausted" || r.state === "cooling");
  const failed = rows.some((r) => r.state === "cooling");
  const studio = rows.some((r) => r.provider === "aliyun");

  const [adding, setAdding] = useState(false);
  const editorOpen = !grouped || adding;
  const description = onOutage
    ? t(`fallbackOutage.description.${kind}`)
    : t(`engines.fallback.description.${kind}`);
  const toggle = (
    <Toggle
      checked={config.enabled}
      ariaLabel={t("engines.fallback.toggle")}
      label={config.enabled ? t("engines.fallback.on") : t("engines.fallback.off")}
      className={toggleClassName}
      onChange={(enabled) => {
        save({ ...config, enabled });
      }}
    />
  );
  const outageRow = outage && (
    // docs/dictation.md §3.14: off by default; it only matters while the list is on.
    <StatusRow
      label={t("fallbackOutage.toggle")}
      {...(grouped ? { icon: "refresh" as const } : {})}
      help={
        grouped ? (
          <details className="fallback-help">
            <summary>{t("engines.fallbackSummary")}</summary>
            <p>{t("fallbackOutage.help")}</p>
          </details>
        ) : (
          t("fallbackOutage.help")
        )
      }
      data-testid={`fallback-${kind}-outage`}>
      <Toggle
        checked={config.on_outage === true}
        disabled={!config.enabled}
        ariaLabel={t("fallbackOutage.toggle")}
        onChange={(on_outage) => {
          save({ ...config, on_outage });
        }}
      />
    </StatusRow>
  );
  return (
    <SettingsSection
      title={t(grouped ? "engines.fallbackGroup" : "engines.fallback.title")}
      description={grouped ? undefined : description}
      anchor="fallback"
      data-testid={`fallback-${kind}`}
      data={{
        "data-enabled": String(config.enabled),
        "data-in-use": String(status.in_use),
        "data-on-outage": String(onOutage),
      }}
      aside={
        grouped ? (
          <Button
            variant="ghost"
            size="sm"
            icon={adding ? "chevronUp" : "plus"}
            aria-expanded={adding}
            onClick={() => setAdding((value) => !value)}>
            {adding ? t("common.collapse") : t("engines.addFallback")}
          </Button>
        ) : (
          toggle
        )
      }>
      {grouped ? (
        <div className="fallback-switches desktop-card">
          <StatusRow
            label={t("engines.fallback.title")}
            icon="gauge"
            help={
              config.models.length === 0 ? (
                <details className="fallback-help">
                  <summary data-testid={`fallback-${kind}-empty`}>
                    {t("engines.fallback.empty")}
                  </summary>
                  <p>{description}</p>
                </details>
              ) : (
                description
              )
            }>
            {toggle}
          </StatusRow>
          {outageRow}
        </div>
      ) : (
        outageRow
      )}
      {notInUse !== undefined && (
        <p
          className="text-aux leading-normal text-fg-muted"
          data-testid={`fallback-${kind}-not-in-use`}>
          {notInUse}
        </p>
      )}
      {(!grouped || config.models.length > 0 || adding) && (
        <ol
          className="flex flex-col divide-y divide-border rounded-md border border-border"
          aria-label={t("engines.fallback.listLabel")}
          data-testid={`fallback-${kind}-list`}>
          {selected !== undefined && (
            <Row
              n={1}
              provider={name(selected.provider)}
              model={
                selected.provider === "local" && typeof state.engines.local_model === "string"
                  ? localName(state.engines.local_model)
                  : shown(selected.model)
              }
              badge={t("engines.fallback.selected")}
              closing={kind === "llm" && <ClosingTag provider={selected.provider} />}
              tone={TONE[selected.state]}
              status={label(selected)}
              state={selected.state}
            />
          )}
          {config.models.map((entry, i) => {
            const row = resolved(i);
            const model = modelOf(entry.provider, row?.model ?? entry.model);
            return (
              <Row
                key={`${entry.provider}:${entry.model}:${String(i)}`}
                n={i + (selected === undefined ? 1 : 2)}
                provider={name(entry.provider)}
                model={model}
                closing={kind === "llm" && <ClosingTag provider={entry.provider} />}
                tone={row === undefined ? "idle" : TONE[row.state]}
                status={row === undefined ? undefined : label(row)}
                state={row?.state}
                actions={
                  <>
                    <IconButton
                      icon="chevronUp"
                      label={t("engines.fallback.moveUp", { model })}
                      disabled={i === 0}
                      onClick={() => {
                        save({
                          ...config,
                          models: moveEntry(config.models, i, -1),
                        });
                      }}
                    />
                    <IconButton
                      icon="chevronDown"
                      label={t("engines.fallback.moveDown", { model })}
                      disabled={i === config.models.length - 1}
                      onClick={() => {
                        save({
                          ...config,
                          models: moveEntry(config.models, i, 1),
                        });
                      }}
                    />
                    {/* Its own word in red, not a grey icon (user request 2026-10-26). */}
                    <Button
                      size="sm"
                      variant="text-danger"
                      icon="trash"
                      className="ml-1"
                      aria-label={t("engines.fallback.remove", { model })}
                      data-testid={`fallback-${kind}-remove`}
                      onClick={() => {
                        save({
                          ...config,
                          models: config.models.filter((_, j) => j !== i),
                        });
                      }}>
                      {t("engines.fallback.removeShort")}
                    </Button>
                  </>
                }
              />
            );
          })}
        </ol>
      )}
      {!grouped && config.models.length === 0 && (
        <p className="text-aux text-fg-muted" data-testid={`fallback-${kind}-empty`}>
          {t("engines.fallback.empty")}
        </p>
      )}
      <div hidden={!editorOpen} className={grouped ? "fallback-editor" : "contents"}>
        <AddFallback
          active={editorOpen}
          kind={kind}
          list={config.models}
          local={outage && kind === "asr"}
          onAdd={(entry) => {
            save({ ...config, models: [...config.models, entry] });
          }}
        />
      </div>
      {(skipped || studio) && (
        <div className="flex flex-col items-start gap-2">
          {skipped && (
            <Button
              size="sm"
              variant="outline"
              data-testid={`fallback-${kind}-recheck`}
              onClick={() => {
                void backend.invoke("engines_quota_reset", { kind });
                notify(
                  failed ? t("fallbackOutage.recheckDone") : t("engines.fallback.recheckDone"),
                );
              }}>
              {t("engines.fallback.recheck")}
            </Button>
          )}
          {studio && (
            <div className="flex flex-col items-start gap-1">
              <p
                className="text-aux leading-normal text-fg-muted"
                data-testid={`fallback-${kind}-aliyun`}>
                {t("engines.fallback.aliyunNote")}
              </p>
              <Button
                size="sm"
                variant="text"
                icon="external"
                data-testid={`fallback-${kind}-quota`}
                onClick={() => {
                  void backend.providerConsoleOpen("aliyun", "quota");
                }}>
                {t("engines.viewQuota")}
              </Button>
            </div>
          )}
        </div>
      )}
    </SettingsSection>
  );
}

function Row({
  n,
  provider,
  model,
  badge,
  closing,
  tone,
  status,
  state,
  actions,
}: {
  n: number;
  provider: string;
  model: string;
  badge?: string;
  /** When the service closes (`ClosingTag`). */
  closing: ReactNode;
  tone: LampTone;
  status?: string;
  state?: FallbackRowView["state"];
  actions?: ReactNode;
}) {
  return (
    <li
      className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2"
      data-state={state ?? "pending"}>
      <span className="tabular-nums w-4 text-aux text-fg-subtle">{n}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
        <span className="text-body text-fg">{provider}</span>
        <span className="mono min-w-0 truncate text-aux text-fg-muted">{model}</span>
        {badge !== undefined && <Badge>{badge}</Badge>}
        {closing}
      </div>
      {status !== undefined && (
        <LampText tone={tone} size="sm">
          {status}
        </LampText>
      )}
      {actions !== undefined && <div className="flex items-center gap-1">{actions}</div>}
    </li>
  );
}

/** The add row: a provider offering the service, one of its models — the card's presets or any id
 *  — and 添加 beside them on the same line (user request 2026-10-26), refused with the reason when
 *  the list cannot take it. The models of this computer are offered with `local` once the library
 *  has one downloaded (docs/dictation.md §3.14), by name. A narrow pane wraps it. */
function AddFallback({
  active,
  kind,
  list,
  local,
  onAdd,
}: {
  active: boolean;
  kind: ServiceKind;
  list: readonly FallbackModel[];
  local: boolean;
  onAdd: (entry: FallbackModel) => void;
}) {
  const { t, locale } = useI18n();
  const state = useUiState();
  const downloaded = local ? localFallbackModels(state.models) : [];
  const candidates = providersFor(state.engines, kind).filter(
    (p) => p.id !== "local" || downloaded.length > 0,
  );
  const [providerId, setProviderId] = useState<ProviderId | undefined>(undefined);
  const provider = candidates.find((p) => p.id === providerId) ?? candidates[0];
  const service = provider?.[kind];
  const options =
    service === undefined
      ? []
      : provider?.id === "local"
        ? downloaded.map((m) => ({ value: m.id, label: modelDisplayName(m.id, m.name, locale) }))
        : modelOptions(
            service,
            [],
            t,
            { value: OTHER_MODEL, label: t("engines.field.modelOther") },
            // docs/dictation.md §3.15: the realtime models, at the endpoint the card saved.
            kind === "asr" && provider !== undefined
              ? realtimeModel(provider.id, service.base_url ?? "")
              : undefined,
          );
  const choices = options.filter((o) => o.value !== OTHER_MODEL).map((o) => o.value);
  const [picked, setPicked] = useState<string | undefined>(undefined);
  const [typed, setTyped] = useState("");
  const [problem, setProblem] = useState<string | undefined>(undefined);
  // Keep the draft mounted while collapsed, but ask for models only with the editor open.
  const refreshModels = useModelRefresh(active ? provider?.id : undefined, kind);
  useEffect(() => {
    refreshModels();
  }, [refreshModels]);
  if (provider === undefined || service === undefined) return null;
  const builtin = provider.id === "builtin";
  // A built-in service with several models offers them, no other id; with one, it is the card's.
  const builtinChoice = builtin && choices.length > 1;
  const selectValue = picked ?? choices[0] ?? OTHER_MODEL;
  const model = builtin
    ? builtinChoice
      ? selectValue
      : ""
    : selectValue === OTHER_MODEL
      ? typed.trim()
      : selectValue;
  const add = () => {
    const entry: FallbackModel = { provider: provider.id, model };
    const why = fallbackAddProblem(list, entry);
    if (why !== undefined) {
      setProblem(t(`engines.fallback.problem.${why}`, { n: MAX_FALLBACK_MODELS }));
      return;
    }
    setProblem(undefined);
    setTyped("");
    onAdd(entry);
  };
  const field = "min-w-[180px] flex-1";
  return (
    <div className="flex flex-col gap-2" data-testid={`fallback-${kind}-add`}>
      <div className="flex flex-wrap items-end gap-3">
        <Select
          label={t("engines.fallback.provider")}
          size="sm"
          className={field}
          value={provider.id}
          onChange={(id) => {
            setProviderId(id);
            setPicked(undefined);
            setTyped("");
            setProblem(undefined);
          }}
          options={candidates.map((p) => ({
            value: p.id,
            label: t(`engines.provider.${p.id}`),
          }))}
        />
        {builtinChoice ? (
          <Select
            label={t("engines.fallback.model")}
            size="sm"
            mono
            className={field}
            value={selectValue}
            onChange={(value) => {
              setPicked(value);
              setProblem(undefined);
            }}
            options={choices.map((m) => ({ value: m, label: m }))}
          />
        ) : builtin ? (
          <Input
            label={t("engines.fallback.model")}
            size="sm"
            mono
            className={field}
            value={service.model}
            readOnly
          />
        ) : (
          <>
            {choices.length > 0 && (
              <Select
                label={t("engines.fallback.model")}
                size="sm"
                mono
                className={field}
                value={selectValue}
                onChange={(value) => {
                  setPicked(value);
                  setProblem(undefined);
                }}
                onOpen={refreshModels}
                options={options}
                data-testid={`fallback-${kind}-model`}
              />
            )}
            {selectValue === OTHER_MODEL && (
              <Input
                label={t("engines.field.modelCustom")}
                size="sm"
                mono
                className={field}
                value={typed}
                onChange={(e) => {
                  setTyped(e.target.value);
                  setProblem(undefined);
                }}
              />
            )}
          </>
        )}
        <Button
          size="sm"
          variant="outline"
          icon="plus"
          className="shrink-0"
          onClick={add}
          data-testid={`fallback-${kind}-add-button`}>
          {t("engines.fallback.add")}
        </Button>
      </div>
      {problem !== undefined && (
        <span role="alert" className="text-aux text-danger">
          {problem}
        </span>
      )}
    </div>
  );
}
