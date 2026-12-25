import { type ModelState, formatDateTime, localModelPatch, modelDisplayName } from "@voltip/shared";
import {
  Badge,
  Button,
  CardGrid,
  IconButton,
  OptionCard,
  Progress,
  SettingsSection,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useState } from "react";
import { copyWithToast, useShell } from "../../../app/shell-context";
import {
  STATE_BADGE_TONE,
  downloadFraction,
  formatBytes,
  languageSummary,
  type LibraryGroup,
  LIBRARY_GROUPS,
  libraryGroup,
  modelAction,
  modelDescription,
  modelEngineLabel,
  modelFailureText,
  modelStateCell,
  offlineModelsByTier,
} from "./helpers";
import { ModelsLocation } from "./ModelsLocation";

/** The local model manager (docs/dictation.md §10): where the library is (`ModelsLocation`,
 *  §10.9), then one card per recognition model of `state.models`, under 当前使用, 已下载 and 可下载 and
 *  in product-tier order within each (均衡 → 高精度 → 轻量 → 轻量 · 中文). The order is the one the
 *  library had when the list opened (`useLibraryOrder`). Every button is a real core command — `model_download` /
 *  `model_cancel` / `model_remove` — and activation = `settings_patch_engines { asr_provider:
 *  "local", local_model }`. Download progress, the failure message and the installed path all come
 *  from the core's `models` events. The streaming preview model is not a recognition choice: it
 *  lives in the 实时预览 block (`LivePreview`). */
export function LocalModels() {
  const { t } = useI18n();
  const state = useUiState();
  const models = offlineModelsByTier(state.models);
  const installed = models.filter((m) => m.state.kind === "installed").length;
  const blocks = useLibraryOrder(models);
  return (
    <SettingsSection
      title={t("engines.localModels")}
      description={t("engines.localModelsNote")}
      anchor="local_models"
      data-testid="local-models"
      aside={
        <span className="tabular-nums text-caption text-fg-muted">
          {t("engines.installedCount", { installed, total: models.length })}
        </span>
      }>
      <ModelsLocation />
      <div role="group" aria-label={t("engines.modelLibrary")} className="mt-1 flex flex-col gap-5">
        {blocks.map(({ group, models: cards }) => (
          <div key={group} className="flex flex-col gap-2" data-group={group}>
            <h4 className="text-aux font-medium text-fg-muted">{t(`settings.models.${group}`)}</h4>
            <CardGrid min={260} role="list" aria-label={t(`settings.models.${group}`)}>
              {cards.map((m) => (
                <div key={m.id} role="listitem" data-tier={m.tier} className="flex min-w-0">
                  <ModelCard model={m} />
                </div>
              ))}
            </CardGrid>
          </div>
        ))}
      </div>
    </SettingsSection>
  );
}

/** The library as it stood when the list opened: the model in use, the downloaded ones, the rest.
 *  A model keeps its place while the list stays open, so that switching or downloading one does not
 *  move the cards under the pointer. Only the heading above the first card follows: once another
 *  model is in use, that card is one of the downloaded ones. */
function useLibraryOrder(
  models: readonly ModelState[],
): { group: LibraryGroup; models: ModelState[] }[] {
  const [places, setPlaces] = useState<ReadonlyMap<string, LibraryGroup>>(new Map());
  // The core may name the models after the list opened: each gets its place when it first comes.
  const added = models.filter((m) => !places.has(m.id));
  const seen = new Map([...places, ...added.map((m) => [m.id, libraryGroup(m)] as const)]);
  if (added.length > 0) setPlaces(seen);
  const blocks: { group: LibraryGroup; models: ModelState[] }[] = [];
  for (const place of LIBRARY_GROUPS) {
    const here = models.filter((m) => seen.get(m.id) === place);
    if (here.length === 0) continue;
    const group = place === "inUse" && !here.some((m) => m.active) ? "downloaded" : place;
    const last = blocks.at(-1);
    if (last?.group === group) last.models.push(...here);
    else blocks.push({ group, models: here });
  }
  return blocks;
}

export interface ModelCardProps {
  model: ModelState;
  /** Outside the library: the name, the languages and the size, without the catalogue's id and the
   *  engine (the id is the card's tooltip). */
  plain?: boolean;
}

/** One catalogue model: name · engine · state badge, languages / size / description, the progress
 *  row while downloading (received / total, file), the failure message, the installed path and
 *  date, and the one button the state allows (download / cancel / retry / use / in use) plus
 *  delete for installed files. The streaming preview model gets no 使用此模型: it is not a
 *  recognition model (`modelAction` → `installed`). Names come from the core under zh-CN and
 *  from the dictionary by id under en (`modelDisplayName`). */
export function ModelCard({ model, plain = false }: ModelCardProps) {
  const { backend } = useBackend();
  const shell = useShell();
  const { t, locale } = useI18n();
  const uiState = useUiState();
  const cell = modelStateCell(model.state, t);
  const action = modelAction(model);
  const size = formatBytes(model.size_bytes);
  const engineLabel = modelEngineLabel(model.engine, t);
  const languages = languageSummary(model.languages, t);
  const name = modelDisplayName(model.id, model.name, locale);
  // docs/dictation.md §10.9: nothing writes into the library while it moves.
  const moving = uiState.models_location.moving !== null;
  const movingTitle = moving ? t("model.location.busyMoving") : undefined;

  // docs/dictation.md §10.10: a model under terms downloads once they were agreed to here.
  const terms = model.terms;
  const termsPending = terms !== undefined && !terms.accepted;
  const fail = (e: unknown) => {
    shell.toast({
      message: String(e instanceof Error ? e.message : e),
      duration: 4000,
      tone: "danger",
    });
  };
  const download = () => {
    if (!termsPending) {
      void backend.invoke("model_download", { id: model.id });
      return;
    }
    shell.confirm({
      title: t("model.terms.title"),
      body: <TermsSummary model={model} onFail={fail} />,
      confirmLabel: t("model.terms.agree"),
      cancelLabel: t("model.terms.decline"),
      tone: "primary",
      onConfirm: () => {
        // One command after the other: the core records the agreement before the download.
        backend
          .invoke("model_terms_accept", { id: model.id })
          .then(() => backend.invoke("model_download", { id: model.id }))
          .catch(fail);
      },
    });
  };
  const cancel = () => {
    void backend.invoke("model_cancel", { id: model.id });
  };
  const use = () => {
    void backend.invoke("settings_patch_engines", { patch: localModelPatch(model.id) });
    shell.toast({ message: t("model.activated", { name }), duration: 3000 });
  };
  const remove = () => {
    const path = model.state.kind === "installed" ? model.state.path : model.id;
    shell.confirm({
      title: t("model.removeTitle", { name }),
      body: t("model.removeBody", { path, size }),
      confirmLabel: t("model.removeConfirm"),
      tone: "danger",
      onConfirm: () => {
        void backend.invoke("model_remove", { id: model.id });
        shell.toast({ message: t("model.removed", { name }), duration: 3000 });
      },
    });
  };

  const primary = (() => {
    switch (action) {
      case "download":
        return (
          <Button
            size="sm"
            variant="primary"
            icon="download"
            disabled={moving}
            title={movingTitle}
            onClick={download}>
            {t("model.action.download")}
          </Button>
        );
      case "cancel":
        return (
          <Button size="sm" icon="stop" onClick={cancel}>
            {t("model.action.cancel")}
          </Button>
        );
      case "retry":
        return (
          <Button
            size="sm"
            variant="primary"
            icon="refresh"
            disabled={moving}
            title={movingTitle}
            onClick={download}>
            {t("model.action.retry")}
          </Button>
        );
      case "use":
        return (
          <Button
            size="sm"
            variant="primary"
            icon="check"
            title={t("model.useTitle", { name })}
            onClick={use}>
            {t("model.action.use")}
          </Button>
        );
      case "current":
        return (
          <Button size="sm" icon="check" disabled>
            {t("model.action.current")}
          </Button>
        );
      case "installed":
        return undefined;
    }
  })();

  return (
    <OptionCard
      icon="cpu"
      title={plain ? <span title={model.id}>{name}</span> : name}
      subtitle={plain ? undefined : `${model.id} · ${engineLabel}`}
      aria-label={name}
      selected={model.active}
      className="min-w-0 flex-1"
      badge={
        <>
          {model.recommended && <Badge tone="accent">{t("model.recommended")}</Badge>}
          {model.active && <Badge tone="ok">{t("model.action.current")}</Badge>}
          {/* The one in use is installed: a second badge would only push its name out of the card. */}
          {!(model.active && model.state.kind === "installed") && (
            <Badge tone={STATE_BADGE_TONE[cell.tone]}>{cell.text}</Badge>
          )}
        </>
      }
      footer={
        <>
          {primary}
          {model.state.kind === "installed" && (
            <Button
              size="sm"
              variant="text-danger"
              icon="trash"
              disabled={moving}
              title={movingTitle}
              onClick={remove}>
              {t("model.action.remove")}
            </Button>
          )}
          <span className="tabular-nums ml-auto truncate text-caption text-fg-subtle">{size}</span>
        </>
      }>
      <div className="flex flex-wrap gap-1.5">
        {!plain && <Badge>{engineLabel}</Badge>}
        <Badge title={languages.title}>{languages.text}</Badge>
        <Badge>{size}</Badge>
      </div>
      <p className="text-aux leading-normal text-fg-muted">{modelDescription(model, locale)}</p>
      {terms !== undefined && (
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 text-aux leading-normal text-fg-muted"
          data-testid="model-terms">
          <span>{t(terms.accepted ? "model.terms.noticeAccepted" : "model.terms.notice")}</span>
          <TermsLinks model={model} onFail={fail} />
        </div>
      )}
      {model.state.kind === "downloading" && (
        <div className="flex flex-col gap-1" data-testid="download-row">
          <Progress
            value={downloadFraction(model.state)}
            segments={24}
            size={6}
            label={t("model.state.downloading", {
              percent: Math.round(downloadFraction(model.state) * 100),
            })}
          />
          <div className="mono truncate text-caption text-fg-subtle">
            {t("model.progress", {
              received: formatBytes(model.state.received),
              total: formatBytes(model.state.total),
              file: model.state.file,
            })}
          </div>
        </div>
      )}
      {model.state.kind === "verifying" && (
        <div className="flex flex-col gap-1" data-testid="verifying-row">
          <Progress indeterminate size={6} label={t("model.state.verifying")} />
          <div className="tabular-nums text-caption text-fg-subtle">{t("model.verifyingNote")}</div>
        </div>
      )}
      {model.state.kind === "failed" && (
        <p
          className="rounded-control bg-danger-soft px-3 py-2 text-aux text-danger"
          data-testid="model-failure">
          {t("model.failedPrefix")} · {modelFailureText(model.state, t, locale)}
        </p>
      )}
      {model.state.kind !== "installed" &&
        model.files.length > 0 &&
        (termsPending ? (
          <p className="text-aux leading-normal text-fg-subtle" data-testid="manual-after-terms">
            {t("model.terms.manualAfter")}
          </p>
        ) : (
          <ManualDownload model={model} />
        ))}
      {model.state.kind === "installed" && (
        <div
          className="tabular-nums flex flex-col gap-0.5 text-caption text-fg-muted"
          data-testid="model-installed">
          <span>
            {t("model.installedAt", {
              date: formatDateTime(locale, model.state.installed_at * 1000, {
                year: "numeric",
                month: "2-digit",
                day: "2-digit",
              }),
            })}
          </span>
          <span className="truncate text-fg-subtle" title={model.state.path}>
            {model.state.path}
          </span>
        </div>
      )}
    </OptionCard>
  );
}

/** The two pages of a model's terms, opened by the shell from the core's catalogue
 *  (`model_terms_open`, docs/dictation.md §10.10). */
function TermsLinks({ model, onFail }: { model: ModelState; onFail: (e: unknown) => void }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  return (
    <span className="flex flex-wrap gap-x-2">
      {(["terms", "policy"] as const).map((link) => (
        <button
          key={link}
          type="button"
          className="text-accent underline-offset-2 hover:underline"
          onClick={() => {
            backend.modelTermsOpen(model.id, link).catch(onFail);
          }}>
          {t(link === "terms" ? "model.terms.terms" : "model.terms.policy")}
        </button>
      ))}
    </span>
  );
}

/** What the terms say, before the download (docs/dictation.md §10.10): the main points and the
 *  two pages. */
function TermsSummary({ model, onFail }: { model: ModelState; onFail: (e: unknown) => void }) {
  const { t } = useI18n();
  return (
    <div className="flex flex-col gap-2 text-body leading-normal" data-testid="model-terms-summary">
      <p>{t("model.terms.lede")}</p>
      <ul className="flex list-disc flex-col gap-1 pl-5">
        <li>{t("model.terms.pointUse")}</li>
        <li>{t("model.terms.pointOutput")}</li>
        <li>{t("model.terms.pointShare")}</li>
      </ul>
      <TermsLinks model={model} onFail={onFail} />
      <p className="text-aux text-fg-subtle">{t("model.terms.recorded")}</p>
    </div>
  );
}

/** 手动下载 (docs/dictation.md §10, user request 2026-10-02): for a network the app cannot
 *  download through. The folder the files go into (copy, or open it in the file manager), each
 *  file with the addresses a browser can fetch it from (`model_link_open`: the shell takes the
 *  address from the core; each copies too, for another device that can reach the sources), and
 *  检查并导入 (`model_import`), which installs what was put there or
 *  names what is missing. Open from the start when the last import came back incomplete. */
function ManualDownload({ model }: { model: ModelState }) {
  const { backend } = useBackend();
  const shell = useShell();
  const { t } = useI18n();
  const incomplete = model.state.kind === "import_incomplete" ? model.state : undefined;
  const [open, setOpen] = useState(incomplete !== undefined);
  // A model that comes as one package downloads as the package (docs/dictation.md §29.12): the
  // import unpacks it.
  const downloads: readonly { name: string; size_bytes?: number; urls: readonly string[] }[] =
    model.package === undefined ? model.files : [model.package];
  const moving = useUiState().models_location.moving !== null;
  const busy = model.state.kind === "downloading" || model.state.kind === "verifying" || moving;
  const fail = (e: unknown) => {
    shell.toast({
      message: String(e instanceof Error ? e.message : e),
      duration: 4000,
      tone: "danger",
    });
  };
  return (
    <div className="flex flex-col gap-2" data-testid="manual-download">
      <Button
        size="sm"
        variant="text"
        icon={open ? "chevronDown" : "chevronRight"}
        aria-expanded={open}
        className="self-start"
        onClick={() => {
          setOpen(!open);
        }}>
        {t("model.manual.toggle")}
      </Button>
      {(open || incomplete !== undefined) && (
        <div className="flex flex-col gap-2 rounded-control bg-inset p-3 text-aux leading-normal">
          <p className="text-fg-muted">
            {t(model.package === undefined ? "model.manual.lede" : "model.manual.ledePackage")}
          </p>
          <div className="flex flex-col gap-1">
            <span className="text-fg-subtle">{t("model.manual.folder")}</span>
            <span
              className="mono break-all text-fg select-text"
              title={model.dir}
              data-testid="manual-download-dir">
              {model.dir}
            </span>
            <div className="flex flex-wrap gap-2">
              <Button
                size="sm"
                variant="ghost"
                icon="copy"
                onClick={() => {
                  void copyWithToast(shell, model.dir, t("model.manual.folderCopied"));
                }}>
                {t("model.manual.copyFolder")}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon="folder"
                onClick={() => {
                  backend.modelFolderOpen(model.id).catch(fail);
                }}>
                {t("model.manual.openFolder")}
              </Button>
            </div>
          </div>
          <ul className="flex flex-col gap-1.5" aria-label={t("model.manual.toggle")}>
            {downloads.map((file) => (
              <li
                key={file.name}
                className="flex flex-col gap-0.5"
                data-testid="manual-download-file">
                <span className="mono text-fg">
                  {file.size_bytes === undefined
                    ? file.name
                    : t("model.manual.file", {
                        name: file.name,
                        size: formatBytes(file.size_bytes),
                      })}
                </span>
                {file.urls.map((url, source) => (
                  <div key={url} className="flex items-start gap-1">
                    <button
                      type="button"
                      className="mono min-w-0 text-left break-all text-accent underline-offset-2 hover:underline"
                      aria-label={t("model.manual.open", { url })}
                      onClick={() => {
                        backend.modelLinkOpen(model.id, file.name, source).catch(fail);
                      }}>
                      {url}
                    </button>
                    <IconButton
                      icon="copy"
                      label={t("model.manual.copyLink", { url })}
                      onClick={() => {
                        void copyWithToast(shell, url, t("model.manual.linkCopied"));
                      }}
                    />
                  </div>
                ))}
              </li>
            ))}
          </ul>
          {incomplete !== undefined && (
            <div
              className="flex flex-col gap-1 rounded-control bg-warning-soft px-3 py-2 text-warning"
              role="status"
              data-testid="manual-download-problems">
              {incomplete.missing.length > 0 && (
                <span>{t("model.manual.missing", { files: incomplete.missing.join("、") })}</span>
              )}
              {incomplete.mismatched.length > 0 && (
                <span>
                  {t("model.manual.mismatched", { files: incomplete.mismatched.join("、") })}
                </span>
              )}
            </div>
          )}
          <Button
            size="sm"
            variant="primary"
            icon="check"
            className="self-start"
            disabled={busy}
            onClick={() => {
              void backend.invoke("model_import", { id: model.id });
            }}>
            {t("model.manual.import")}
          </Button>
        </div>
      )}
    </div>
  );
}
