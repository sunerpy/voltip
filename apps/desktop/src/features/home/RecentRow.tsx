import {
  type HistoryEntry,
  type Locale,
  clockLabel,
  dayLabel,
  entryExcerpt,
  entryPreview,
  formatCount,
  formatTakeLength,
  historyKindLabel,
  historyTextLabels,
  isAnswer,
  isImported,
  llmWork,
  notRefinedText,
  outcomeDetailText,
  outcomeLabel,
  polishStatus,
  presetLabel,
  shortClockLabel,
  shortModel,
  textChars,
  wasSpoken,
} from "@voltip/shared";
import {
  Button,
  FunctionIcon,
  Icon,
  IconButton,
  Menu,
  Progress,
  RichText,
  TAKE_FUNCTIONS,
  cx,
  useBackend,
  useHistoryProcess,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useId, useRef, useState } from "react";
import { polishSetupRoute, useRouter } from "../../app/router";
import { copyWithToast, useShell } from "../../app/shell-context";
import { pasteWithToast } from "../history/paste";
import { AppTile } from "../apps/AppTile";
import { ROW_PAD } from "./row-pad";

/** What a text box holds, in the colour of what was done with it: a question's answer or the text it
 *  or a voice edit changed, a translation, or what the clean-up wrote; a text left as it was has
 *  none. */
const BOX_TONE = {
  plain: { box: "border-line bg-inner", label: "text-fg-muted" },
  polish: {
    box: "border-fn-polish/25 bg-fn-polish-soft",
    label: "font-medium text-fn-polish-text",
  },
  translate: {
    box: "border-fn-translate/25 bg-fn-translate-soft",
    label: "font-medium text-fn-translate-text",
  },
  ask: { box: "border-fn-ask/25 bg-fn-ask-soft", label: "font-medium text-fn-ask-text" },
} as const;
type BoxTone = keyof typeof BOX_TONE;

function textTone(entry: HistoryEntry): BoxTone {
  if (isAnswer(entry)) return "ask";
  if (!entry.refined) return "plain";
  if (entry.kind === "ask" || entry.kind === "edit") return "ask";
  return llmWork(entry.kind) === "translate" ? "translate" : "polish";
}

/** What the text was made from, as it was sent on: an edit's instruction and a question as the service
 *  got them, and the selected text of a translation. */
function spokenText(entry: HistoryEntry): string {
  return entry.edit?.instruction ?? entry.raw_text;
}

/** Phone text and selected-text translations have no recording. Imported media carries
 *  the file length, including the pauses. */
function recordingLength(entry: HistoryEntry, locale: Locale) {
  if (!wasSpoken(entry) || entry.origin?.kind === "typed" || entry.origin?.kind === "clipboard")
    return undefined;
  return formatTakeLength(entry.file?.duration_ms ?? entry.duration_ms, locale);
}

/** What a row, and the row opened, can do with its entry. */
function useEntryActions(entry: HistoryEntry, now: number) {
  const shell = useShell();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const [pasting, setPasting] = useState(false);
  return {
    empty: entry.text.trim() === "",
    pasting,
    copy: (text: string = entry.text) => {
      void copyWithToast(shell, text, t("history.detail.copied", { n: textChars(text) }));
    },
    paste: () => {
      setPasting(true);
      void pasteWithToast(shell, backend, entry.text).finally(() => {
        setPasting(false);
      });
    },
    star: () => {
      void backend.invoke("history_star", { id: entry.id, starred: !entry.starred });
    },
    remove: () => {
      shell.confirm({
        title: t("history.confirm.deleteTitle"),
        body: t("history.confirm.deleteBody", {
          when: `${dayLabel(entry.at_ms, now, locale)} ${clockLabel(entry.at_ms)}`,
          excerpt: entryExcerpt(entry),
        }),
        confirmLabel: t("common.delete"),
        tone: "danger",
        onConfirm: () => {
          void backend.invoke("history_delete", { id: entry.id });
        },
      });
    },
  };
}

type EntryActions = ReturnType<typeof useEntryActions>;
type Polishing = ReturnType<typeof useHistoryProcess>;

function PasteAgain({ actions }: { actions: EntryActions }) {
  const { t } = useI18n();
  return (
    <Button
      variant="soft"
      size="sm"
      icon="paste"
      disabled={actions.empty || actions.pasting}
      data-testid="home-paste-again"
      onClick={actions.paste}>
      {t("home.recent.pasteAgain")}
    </Button>
  );
}

/** Keep the outcome visible even if a target is named. An application in front does not
 *  guarantee its text field received anything. */
function OutcomeChip({ entry }: { entry: HistoryEntry }) {
  const { t, locale } = useI18n();
  const label = isImported(entry)
    ? { text: t("history.imports.outcome"), tone: "ok" }
    : outcomeLabel(entry.outcome, locale);
  return (
    <span
      data-testid="home-outcome"
      data-tone={label.tone}
      title={label.text}
      className={cx(
        "home-outcome inline-flex min-w-0 items-center gap-1",
        label.tone === "danger" && "text-danger",
        label.tone === "warn" && "text-warning",
      )}>
      <Icon
        name={label.tone === "ok" ? "check" : entry.outcome.kind === "clipboard" ? "copy" : "alert"}
        size={13}
        className="shrink-0"
      />
      <span className="truncate">{label.text}</span>
    </span>
  );
}

/** One of the texts of an opened entry; an answer with the formatting it was given. */
function TextBox({
  label,
  text,
  answer = false,
  tone = "plain",
  aside,
  testId,
}: {
  label: string;
  text: string;
  answer?: boolean;
  tone?: BoxTone;
  aside?: ReactNode;
  testId: string;
}) {
  const { backend } = useBackend();
  return (
    <div
      className={cx(
        "flex min-w-0 flex-col gap-1.5 rounded-inner border px-3.5 py-3",
        BOX_TONE[tone].box,
      )}>
      <div className="flex min-h-[1.9em] items-center justify-between gap-2 text-caption">
        <span className={BOX_TONE[tone].label}>{label}</span>
        {aside}
      </div>
      <div
        className={cx(
          "text-body leading-relaxed wrap-anywhere text-fg",
          !answer && "whitespace-pre-wrap",
        )}
        data-testid={testId}
        data-user-text>
        {answer ? (
          <RichText
            className="[&_code]:bg-surface [&_pre]:bg-surface"
            text={text}
            onLink={(url) => {
              void backend.openLink(url).catch(() => undefined);
            }}
          />
        ) : (
          text
        )}
      </div>
    </div>
  );
}

function EntryDetail({
  entry,
  actions,
  polishing,
  canPolish,
  onPolish,
}: {
  entry: HistoryEntry;
  actions: EntryActions;
  polishing: Polishing;
  canPolish: boolean;
  onPolish: () => void;
}) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const state = useUiState();
  const { engines, settings, presets } = state;
  const labels = historyTextLabels(entry, locale);
  const spoken = spokenText(entry);
  const view = polishing.view;
  const again = view.state === "done" ? view.processed : entry.processed;
  const running = view.state === "running";
  const inserted = isImported(entry) || outcomeLabel(entry.outcome, locale).tone === "ok";
  const length = recordingLength(entry, locale);
  const work = llmWork(entry.kind);
  const facts: { label: string; value: string; user?: boolean }[] = [
    ...(entry.app === undefined
      ? []
      : [{ label: t("home.recent.app"), value: entry.app.name, user: true }]),
    ...(length !== undefined
      ? [
          { label: t("home.recent.length"), value: length },
          { label: t("home.recent.asr"), value: `${formatCount(Math.round(entry.asr_ms))} ms` },
        ]
      : []),
    ...(entry.refine_ms === undefined
      ? []
      : [
          {
            label: t(`history.llm.${work}.time`),
            value: `${formatCount(Math.round(entry.refine_ms))} ms`,
          },
        ]),
    ...(length !== undefined
      ? [{ label: t("home.recent.asrModel"), value: shortModel(entry.asr_model) }]
      : []),
    ...(entry.refine_model === undefined
      ? []
      : [{ label: t(`history.llm.${work}.model`), value: shortModel(entry.refine_model) }]),
    {
      label: t("home.recent.outcome"),
      value: isImported(entry)
        ? t("history.imports.outcome")
        : outcomeDetailText(entry.outcome, locale),
    },
  ];
  return (
    <div className={cx("flex flex-col gap-3 pb-3", ROW_PAD)} data-testid="home-row-detail">
      <div className={cx("grid gap-3", spoken !== entry.text && "@min-[40rem]:grid-cols-2")}>
        {spoken !== entry.text && (
          <TextBox label={labels.raw} text={spoken} testId="home-row-raw" />
        )}
        <TextBox
          label={labels.text}
          text={entry.text}
          answer={isAnswer(entry)}
          tone={textTone(entry)}
          testId="home-row-text"
          aside={
            entry.preset === undefined || !entry.refined ? undefined : (
              <span
                className={cx(
                  "truncate rounded-tag bg-float px-2 py-0.5",
                  BOX_TONE[textTone(entry)].label,
                )}>
                {presetLabel(entry.preset.id, presets, locale)}
              </span>
            )
          }
        />
      </div>
      {entry.refine_failure !== undefined && (
        <p className="text-aux text-warning">
          {notRefinedText(entry.refine_failure, locale, entry.kind)}
        </p>
      )}
      {again !== undefined && (
        <TextBox
          label={t("home.recent.polished", {
            preset: presetLabel(again.preset.id, presets, locale),
          })}
          text={again.text}
          tone="polish"
          testId="home-row-processed"
          aside={
            <IconButton
              icon="copy"
              label={t("paste.copy")}
              onClick={() => {
                actions.copy(again.text);
              }}
            />
          }
        />
      )}
      {running && (
        <div
          className="flex items-center gap-3 text-aux text-fg-muted"
          role="status"
          data-testid="home-row-polishing">
          <Progress
            value={view.total === 0 ? 0 : view.done / view.total}
            indeterminate={view.total === 0}
            size={2}
            className="w-[10rem]"
          />
          {view.total > 1
            ? t("home.recent.polishingParts", { done: view.done, total: view.total })
            : t("home.recent.polishing")}
        </div>
      )}
      {view.state === "failed" && (
        <p role="alert" className="text-aux text-danger" data-testid="home-row-polish-failed">
          {t("home.recent.polishFailed", { reason: view.reason })}
        </p>
      )}
      <dl
        className="grid grid-cols-[repeat(auto-fill,minmax(7.5rem,1fr))] gap-x-4 gap-y-2.5 px-1"
        data-testid="home-row-meta">
        {facts.map((fact) => (
          <div key={fact.label} className="flex min-w-0 flex-col">
            <dt className="text-caption text-fg-subtle">{fact.label}</dt>
            <dd
              className="truncate text-aux font-medium text-fg"
              title={fact.value}
              {...(fact.user === true ? { "data-user-text": "" } : {})}>
              {fact.value}
            </dd>
          </div>
        ))}
      </dl>
      <div className="flex flex-wrap items-center gap-2 border-t border-line pt-3">
        <Button
          size="sm"
          icon="copy"
          disabled={actions.empty}
          onClick={() => {
            actions.copy();
          }}>
          {t("paste.copy")}
        </Button>
        {inserted ? (
          <Button
            size="sm"
            icon="paste"
            disabled={actions.empty || actions.pasting}
            onClick={actions.paste}>
            {t("home.recent.paste")}
          </Button>
        ) : (
          <PasteAgain actions={actions} />
        )}
        {canPolish &&
          (running ? (
            <Button size="sm" onClick={polishing.cancel}>
              {t("common.cancel")}
            </Button>
          ) : engines.refine_ready ? (
            <Button size="sm" icon="sparkles" data-testid="home-row-polish" onClick={onPolish}>
              {t("home.recent.polishWith", {
                preset: presetLabel(settings.engines.refine_preset, presets, locale),
              })}
            </Button>
          ) : (
            <span className="inline-flex items-center gap-2 text-aux text-warning">
              {t("home.recent.polishNeedsService")}
              <Button
                variant="text"
                size="sm"
                data-testid="home-row-polish-setup"
                onClick={() => {
                  navigate(polishSetupRoute(polishStatus(state)));
                }}>
                {t("polish.configure")}
              </Button>
            </span>
          ))}
        <Button
          variant="text"
          size="sm"
          data-testid="home-row-history"
          className="ml-1"
          onClick={() => {
            navigate({ name: "history", filter: entry.id });
          }}>
          {t("home.recent.history")}
        </Button>
        <span className="ml-auto flex items-center gap-1">
          <StarButton entry={entry} onStar={actions.star} />
          <IconButton
            icon="trash"
            size={28}
            tone="danger"
            label={t("common.delete")}
            onClick={actions.remove}
          />
        </span>
      </div>
    </div>
  );
}

function StarButton({ entry, onStar }: { entry: HistoryEntry; onStar: () => void }) {
  const { t } = useI18n();
  return (
    <IconButton
      icon="star"
      size={28}
      label={t(entry.starred ? "history.unstar" : "history.star")}
      aria-pressed={entry.starred}
      className={entry.starred ? "star-on!" : undefined}
      onClick={onStar}
    />
  );
}

/** The icon leads both lines, while the name sits on the second line beside the time. */
function Origin({ entry }: { entry: HistoryEntry }) {
  const { t } = useI18n();
  const name =
    entry.app !== undefined
      ? entry.app.name || entry.app.id
      : entry.file !== undefined
        ? entry.file.name
        : entry.origin !== undefined
          ? t(`history.origin.${entry.origin.kind}`, { device: entry.origin.device })
          : undefined;
  if (name === undefined) return null;
  return (
    <span className="home-origin max-w-full min-w-0" title={name} data-testid="home-row-app">
      <span className="home-origin-mark">
        {entry.file !== undefined ? (
          <FunctionIcon kind="talk" icon="paper" size={36} />
        ) : entry.app === undefined ? (
          <FunctionIcon kind="phone" size={36} />
        ) : (
          <AppTile app={entry.app.name ? entry.app : { ...entry.app, name }} />
        )}
      </span>
      <span className="block truncate" data-user-text>
        {name}
      </span>
    </span>
  );
}

/** The text, app and arrow disclose the same two texts and actions on Home. Only an explicit
 *  history action leaves the page, whether the user opens the entry here first or not. */
export function RecentRow({
  entry,
  now,
  open,
  onToggle,
}: {
  entry: HistoryEntry;
  now: number;
  open: boolean;
  onToggle: (open: boolean) => void;
}) {
  const { t, locale } = useI18n();
  const { navigate } = useRouter();
  const { settings, engines } = useUiState();
  const actions = useEntryActions(entry, now);
  const polishing = useHistoryProcess(entry.id);
  const detailId = useId();
  const summaryId = useId();
  const opener = useRef<HTMLButtonElement>(null);
  const kind = historyKindLabel(entry.kind, locale);
  const question = entry.kind === "ask" ? spokenText(entry) : undefined;
  const canPolish = (entry.kind === "dictation" || entry.kind === "translate") && !actions.empty;
  const notInserted = !isImported(entry) && outcomeLabel(entry.outcome, locale).tone !== "ok";
  const polish = () => {
    if (!open) {
      onToggle(true);
      // The button pressed goes with the row's own actions.
      opener.current?.focus();
    }
    if (engines.refine_ready) polishing.start(settings.engines.refine_preset);
  };
  const hasOrigin =
    entry.app !== undefined || entry.origin !== undefined || entry.file !== undefined;
  const openHistory = () => navigate({ name: "history", filter: entry.id });
  const toggle = {
    "aria-expanded": open,
    "aria-controls": open ? detailId : undefined,
    onClick: () => onToggle(!open),
  };
  const disclosure = open
    ? t("common.collapse")
    : t("home.recent.open", { text: question ?? entry.text });
  return (
    <li className={cx("home-recent-item", open && "home-recent-open")}>
      <div data-recent-row className="home-recent-row group relative flex items-center">
        <button
          id={summaryId}
          type="button"
          data-testid="home-entry"
          title={question ?? entry.text}
          className="home-entry relative min-w-0 flex-1 text-left"
          {...toggle}>
          <span className="home-entry-words flex min-w-0 items-baseline gap-3">
            {question !== undefined && (
              <span className="min-w-0 shrink truncate" data-user-text>
                {question}
              </span>
            )}
            <span
              className={cx(
                "min-w-0 truncate",
                question !== undefined && "flex-1 basis-1/3 text-aux text-fg-muted",
              )}
              data-user-text>
              {entryPreview(entry)}
            </span>
          </span>
          <span className="home-entry-meta flex min-w-0 items-center whitespace-nowrap text-fg-muted">
            <Origin entry={entry} />
            <time
              dateTime={new Date(entry.at_ms).toISOString()}
              title={`${dayLabel(entry.at_ms, now, locale)} ${clockLabel(entry.at_ms)}`}>
              {shortClockLabel(entry.at_ms)}
            </time>
            <span
              className="home-entry-length inline-flex shrink-0 items-center gap-1"
              data-testid="home-kind"
              data-kind={entry.kind}>
              <FunctionIcon
                className={hasOrigin ? "home-entry-kind" : "home-origin-mark"}
                kind={TAKE_FUNCTIONS[entry.kind]}
                icon={entry.kind === "dictation" ? "wave" : undefined}
                size={hasOrigin ? 28 : 36}
                {...(kind === undefined ? {} : { label: kind })}
              />
              {recordingLength(entry, locale)}
            </span>
            <OutcomeChip entry={entry} />
            {entry.starred && <Icon name="star" size={13} className="star-on shrink-0" />}
          </span>
        </button>
        <div className="home-entry-tools flex shrink-0 items-center">
          {!open && (
            <>
              <span
                data-testid="home-row-actions"
                className="home-row-actions flex max-w-0 items-center overflow-hidden opacity-0 transition-opacity group-focus-within:max-w-none group-focus-within:overflow-visible group-focus-within:opacity-100 group-hover:max-w-none group-hover:overflow-visible group-hover:opacity-100 pointer-coarse:max-w-none pointer-coarse:overflow-visible pointer-coarse:opacity-100">
                <StarButton entry={entry} onStar={actions.star} />
                {canPolish && (
                  <IconButton
                    icon="sparkles"
                    size={28}
                    label={t("home.recent.polish")}
                    disabled={polishing.view.state === "running"}
                    onClick={polish}
                  />
                )}
              </span>
              {notInserted && !actions.empty ? (
                <PasteAgain actions={actions} />
              ) : (
                <IconButton
                  icon="copy"
                  size={28}
                  label={t("paste.copy")}
                  disabled={actions.empty}
                  onClick={() => {
                    actions.copy();
                  }}
                />
              )}
              <IconButton
                icon="history"
                size={28}
                className="home-entry-history"
                data-testid="home-entry-history"
                label={t("home.recent.history")}
                aria-describedby={summaryId}
                onClick={openHistory}
              />
              <Menu
                label={t("home.recent.more")}
                title={t("home.recent.more")}
                trigger={<Icon name="more" size={18} strokeWidth={2.6} />}
                triggerClassName="grid size-[28px] place-items-center rounded-segment text-fg-muted transition-colors hover:bg-inset hover:text-fg"
                align="end"
                data-testid="home-row-more"
                sections={[
                  {
                    items: [
                      { kind: "action", id: "copy", label: t("paste.copy"), icon: "copy" },
                      { kind: "action", id: "paste", label: t("home.recent.paste"), icon: "paste" },
                      {
                        kind: "action",
                        id: "star",
                        label: t(entry.starred ? "history.unstar" : "history.star"),
                        icon: "star",
                      },
                      ...(canPolish
                        ? [
                            {
                              kind: "action" as const,
                              id: "polish",
                              label: t("home.recent.polish"),
                              icon: "sparkles" as const,
                            },
                          ]
                        : []),
                      {
                        kind: "action",
                        id: "history",
                        label: t("home.recent.history"),
                        icon: "history",
                      },
                    ],
                  },
                  {
                    items: [
                      { kind: "action", id: "delete", label: t("common.delete"), icon: "trash" },
                    ],
                  },
                ]}
                onSelect={(id) => {
                  if (id === "copy") actions.copy();
                  else if (id === "paste") actions.paste();
                  else if (id === "star") actions.star();
                  else if (id === "polish") polish();
                  else if (id === "history") openHistory();
                  else if (id === "delete") actions.remove();
                }}
              />
            </>
          )}
          <button
            ref={opener}
            type="button"
            aria-label={disclosure}
            title={disclosure}
            data-testid="home-row-open"
            {...toggle}
            className="grid size-7 place-items-center rounded-segment text-fg-muted transition-colors hover:bg-inset hover:text-fg">
            <Icon name={open ? "chevronUp" : "chevronDown"} size={15} />
          </button>
        </div>
      </div>
      {open && (
        <div id={detailId}>
          <EntryDetail
            entry={entry}
            actions={actions}
            polishing={polishing}
            canPolish={canPolish}
            onPolish={polish}
          />
        </div>
      )}
    </li>
  );
}
