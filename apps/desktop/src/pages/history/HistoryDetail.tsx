// The history page's detail (moved out of `History.tsx`, which keeps the list) with the quick fix
// of docs/dictation.md §16.9: marks on the original text, a toolbar over selected words, a card
// that writes a dictionary entry or a rule, the diff view's replacements, and a toast that undoes
// the save (Ctrl Z). Only the takes this computer recognised get the tools (§16.9 3.8).
import {
  type FixKind,
  type FixTarget,
  type FixView,
  type HistoryEntry,
  type PolishPair,
  type TFunction,
  type TextMark,
  diffItems,
  diffTokens,
  MAX_PAIR_DIFF_CELLS,
  errorText,
  fixScope,
  fixTarget,
  formatTakeLength,
  takeKindLabel,
  outputModeLabel,
  historyTextLabels,
  isBuiltinPreset,
  outcomeDetailText,
  prefillFor,
  outputLanguageName,
  presetRefLabel,
  recordingOfEntry,
  llmWork,
  refineModelText,
  sceneLabel,
  servedByText,
  takePolishPairs,
  textMarks,
  wordAt,
  wasSpoken,
} from "@voltip/shared";
import {
  Badge,
  KindBadge,
  FUNCTION_ICONS,
  FunctionIcon,
  TAKE_FUNCTIONS,
  Button,
  Icon,
  IconButton,
  Keycaps,
  MoreMenu,
  Readout,
  Segmented,
  useBackend,
  useI18n,
  useUiState,
} from "@voltip/ui";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { inTextField, usePageShortcuts, withCommand } from "../../app/page-shortcuts";
import { useRouter } from "../../app/router";
import { copyWithToast, useShell } from "../../app/shell-context";
import { AppTile } from "../../features/apps/AppTile";
import { ClipboardNote } from "../../features/history/ClipboardNote";
import { pasteWithToast } from "../../features/history/paste";
import { useRetake } from "../../features/history/Recordings";
import { RetakeModelPickers, useRetakeModels } from "../../features/history/RetakeModels";
import { RefineNote } from "../../features/history/RefineNote";
import {
  LongEntryTools,
  isLongEntry,
  useHistoryProcess,
} from "../../features/history/LongEntryTools";
import { textChars } from "../../features/history/stats";
import { CorrectedDetail, EditDetail, TimingBar, VocabularyHits } from "./DetailParts";
import { DiffText, MarkedText, SearchMatch } from "./FixText";
import { type CardOpen, KnownCard, QuickFixCard, type SavedFix } from "./QuickFixCard";
import { SelectionToolbar } from "./SelectionToolbar";
import { type FloatBox, boxOf, useFloatingStyle } from "./floating";
import { boundaryOffset, selectOffsets, selectionIn } from "./text-offsets";
import { useHistoryDictionary } from "./useHistoryDictionary";

export type View = "raw" | "polished" | "diff" | "processed";

/** The view the detail shows for the one chosen, which stays from entry to entry: a voice edit, a
 *  question and a selection's translation show both their texts at once; a translation is in another
 *  language than what was recognised, so there is nothing to compare, and one that failed has one
 *  text. */
export function shownView(entry: HistoryEntry, view: View, processed = entry.processed): View {
  if (entry.kind === "edit" || entry.kind === "ask" || entry.kind === "translate_selection")
    return "polished";
  if (view === "processed" && processed === undefined) return "polished";
  if (entry.kind === "translate" && (view === "diff" || (view === "raw" && !entry.refined)))
    return "polished";
  return view;
}

/** The text of the view on the screen, which 复制 and 再次粘贴 take. */
export function shownText(entry: HistoryEntry, view: View): string {
  const shown = shownView(entry, view);
  if (shown === "raw") return entry.raw_text;
  return shown === "processed" ? (entry.processed?.text ?? entry.text) : entry.text;
}

/** Why the text of `entry` is in no window, when its outcome alone says so: the paste failed, or
 *  the text field was read and did not have it. A copy instead has its own note (`ClipboardNote`),
 *  and an imported file's text was meant for no window. */
function notWrittenReason(entry: HistoryEntry, t: TFunction): string | undefined {
  if (entry.file !== undefined) return undefined;
  if (entry.outcome.kind === "failed") return entry.outcome.reason.replace(/[。.]$/, "");
  if (entry.outcome.kind === "inserted" && entry.outcome.check === "not_written")
    return t("insertCheck.notWrittenHint");
  return undefined;
}

/** How long the saved toast offers 撤销 (§16.9 3.6). */
export const UNDO_MS = 5000;

/** A phone's text rather than a recognised take (docs/dictation.md §20.6): no model, no timings. */
export function sentAsText(entry: HistoryEntry): boolean {
  return entry.origin?.kind === "typed" || entry.origin?.kind === "clipboard";
}

/** The text the user selected inside this entry's raw or final text, as 加入词典 pre-fills it
 *  when no selection of the text box is being tracked (the keyboard's way, a voice edit). */
function selectedFragment(entry: HistoryEntry): string {
  const text = window.getSelection()?.toString().trim() ?? "";
  if (text.length === 0 || text.includes("\n")) return "";
  return entry.raw_text.includes(text) || entry.text.includes(text) ? text : "";
}

/** Where a double click lands in the text (the caret under the pointer, else the selection the
 *  webview made). */
function clickOffset(root: Element, x: number, y: number, length: number): number | undefined {
  if ("caretPositionFromPoint" in document) {
    const pos = document.caretPositionFromPoint(x, y);
    if (pos !== null) return boundaryOffset(root, pos.offsetNode, pos.offset, length);
  }
  if ("caretRangeFromPoint" in document) {
    const range = document.caretRangeFromPoint(x, y);
    if (range !== null)
      return boundaryOffset(root, range.startContainer, range.startOffset, length);
  }
  const selection = window.getSelection();
  if (
    selection === null ||
    typeof selection.getRangeAt !== "function" ||
    selection.rangeCount === 0
  ) {
    return undefined;
  }
  const range = selection.getRangeAt(0);
  return boundaryOffset(root, range.startContainer, range.startOffset, length);
}

/** The selection being tracked: the entry it is in, what it became for the card, and where it is. */
interface LiveSelection {
  entryId: string;
  target: FixTarget;
  rect: FloatBox;
}

/** An open card: what it opened with, what it is anchored to, where the focus goes back. */
interface CardState {
  entryId: string;
  open: CardOpen | { mode: "known"; mark: TextMark };
  anchorEl?: HTMLElement;
  rect?: FloatBox;
  back: HTMLElement | null;
  /** The words drawn as selected while the card is open. */
  highlight?: { view: FixView; start: number; end: number };
  /** The diff view's replacement, ringed while its card is open. */
  pair?: PolishPair;
  seq: number;
}

export interface HistoryDetailProps {
  entry: HistoryEntry;
  view: View;
  onView: (view: View) => void;
  onCopy: () => void;
  onStar: () => void;
  onRemove: () => void;
  starLabel: string;
  query: string;
  when: string;
  outcome: { text: string; tone: string };
}

export function HistoryDetail({
  entry,
  view,
  onView,
  onCopy,
  onStar,
  onRemove,
  starLabel,
  when,
  outcome,
  query,
}: HistoryDetailProps) {
  const shell = useShell();
  const { navigate } = useRouter();
  const { t, locale } = useI18n();
  const state = useUiState();
  const { backend } = useBackend();
  // docs/dictation.md §22: 用润色预设处理 on the entry in the detail, and its result.
  const process = useHistoryProcess(entry.id);
  const processed = process.view.state === "done" ? process.view.processed : entry.processed;
  const shown = shownView(entry, view, processed);
  const translation = entry.kind === "translate";
  const notWritten = notWrittenReason(entry, t);
  const [pasting, setPasting] = useState(false);
  const labels = historyTextLabels(entry, locale);
  const textViews: { value: View; label: string }[] = [
    ...(translation && !entry.refined ? [] : [{ value: "raw" as const, label: labels.raw }]),
    {
      value: "polished",
      label: translation || entry.refined ? labels.text : t("history.view.inserted"),
    },
    ...(translation ? [] : [{ value: "diff" as const, label: t("history.view.diff") }]),
    ...(processed === undefined
      ? []
      : [{ value: "processed" as const, label: t("history.view.processed") }]),
  ];
  const scope = fixScope(entry, "desktop");
  const fixing = scope.kind === "fix";
  // §3.6, §3.19, §39.2: the note under a take that was not polished or translated; without an AI
  // service it offers to set one up, once in the detail.
  const unpolished =
    !entry.refined &&
    (translation ||
      entry.refine_failure === "unconfigured" ||
      entry.refine_failure === "closed" ||
      entry.refine_error !== undefined);
  const noteOffersSetup = unpolished && !state.engines.refine_ready && !isLongEntry(entry);
  // docs/dictation.md §26: the recording this entry was made from, while the cache keeps it.
  const kept = recordingOfEntry(state.audio_cache, entry.id);
  const retakes = useRetake();
  const retakeModels = useRetakeModels();
  // 重新润色 (§26): 用润色预设处理 with the preset the take would have used — its scene's, else the
  // engines' — kept as the processed text, which the detail then shows.
  const scenePreset = state.scenes.find((s) => s.id === entry.scene?.id)?.overrides.refine_preset;
  const retryPreset = scenePreset ?? state.settings.engines.refine_preset;
  const refineRetry = useRef(false);
  const processView = process.view;
  useEffect(() => {
    if (!refineRetry.current) return;
    if (processView.state === "done") {
      refineRetry.current = false;
      onView("processed");
      shell.toast({ message: t("history.refineNote.retried"), duration: 4000 });
    } else if (processView.state === "failed") {
      refineRetry.current = false;
      shell.toast({
        message: t("history.long.failed", { reason: processView.reason }),
        duration: 6000,
        tone: "danger",
      });
    } else if (processView.state === "cancelled") {
      refineRetry.current = false;
    }
  }, [processView, onView, shell, t]);

  // The replacements the AI polish made: none when the take was not polished, and none that its
  // own corrections and rules account for (§16.9 3.1).
  const { entries: dictionary, unresolved } = useHistoryDictionary(entry);
  const pairs = useMemo(
    () => (fixing ? takePolishPairs(entry, dictionary, state.rules) : []),
    [fixing, entry, dictionary, state.rules],
  );
  // The current dictionary may spell the same form differently from the one
  // that actually fired. Wait for its id before showing a clickable spelling.
  const marks = useMemo(
    () =>
      fixing && shown === "raw" && !unresolved ? textMarks(entry.raw_text, pairs, dictionary) : [],
    [fixing, shown, entry.raw_text, pairs, dictionary, unresolved],
  );
  // Computing the token diff allocates a table. A recording over the same limit
  // as quick fixes still shows both texts in full, with no unbounded allocation.
  const items = useMemo(() => {
    if (
      shown !== "diff" ||
      diffTokens(entry.raw_text).length * diffTokens(entry.text).length > MAX_PAIR_DIFF_CELLS
    ) {
      return undefined;
    }
    return diffItems(entry.raw_text, entry.text, pairs);
  }, [shown, entry.raw_text, entry.text, pairs]);

  const box = useRef<HTMLDivElement>(null);
  const textRoot = useRef<HTMLSpanElement>(null);
  // The selection, the card and the tooltip belong to an entry (and the selection to a view):
  // another one shown, they are not there any more.
  const [liveState, setLive] = useState<LiveSelection | undefined>(undefined);
  const [cardState, setCard] = useState<CardState | undefined>(undefined);
  const [tipState, setTip] = useState<
    { entryId: string; mark: TextMark; el: HTMLElement } | undefined
  >(undefined);
  const live =
    liveState?.entryId === entry.id && liveState.target.view === shown ? liveState : undefined;
  // A lookup can replace a mark or remove it when its book changes. Hide a
  // stale read-only card or tip, leaving typed quick-fix drafts intact.
  const card =
    cardState?.entryId === entry.id &&
    (cardState.open.mode !== "known" || marks.includes(cardState.open.mark))
      ? cardState
      : undefined;
  const tip =
    tipState?.entryId === entry.id && card === undefined && marks.includes(tipState.mark)
      ? tipState
      : undefined;
  const dirty = useRef(false);
  const seq = useRef(0);
  const latest = useRef(state);
  const cardNow = useRef(card);
  useEffect(() => {
    latest.current = state;
    cardNow.current = card;
  });
  const undo = useRef<{ run: () => void; until: number; toast: string } | undefined>(undefined);

  const clearSelection = useCallback(() => {
    window.getSelection()?.removeAllRanges();
    setLive(undefined);
  }, []);

  const readSelection = useCallback(
    (fixView: FixView) => {
      const root = textRoot.current;
      const source = fixView === "raw" ? entry.raw_text : entry.text;
      if (root === null) return;
      const selected = selectionIn(root, source.length);
      const target =
        selected === undefined
          ? undefined
          : fixTarget(entry, fixView, selected.start, selected.end, pairs);
      if (selected === undefined || target === undefined) {
        setLive(undefined);
        return;
      }
      // Show what the card will act on: the trimmed words, grown to the whole replacement.
      if (target.start !== selected.start || target.end !== selected.end) {
        selectOffsets(root, target.start, target.end);
      }
      setLive({ entryId: entry.id, target, rect: selected.rect });
    },
    [entry, pairs],
  );

  // The toolbar goes when the selection is gone, leaves the text, or the page scrolls.
  useEffect(() => {
    if (live === undefined) return undefined;
    const onChange = () => {
      const root = textRoot.current;
      const selection = window.getSelection();
      const gone =
        root === null ||
        selection === null ||
        selection.rangeCount === 0 ||
        selection.isCollapsed ||
        !selection.getRangeAt(0).intersectsNode(root);
      if (gone) setLive(undefined);
    };
    const onScroll = () => {
      setLive(undefined);
    };
    document.addEventListener("selectionchange", onChange);
    window.addEventListener("scroll", onScroll, true);
    return () => {
      document.removeEventListener("selectionchange", onChange);
      window.removeEventListener("scroll", onScroll, true);
    };
  }, [live]);

  const openCard = useCallback(
    (next: Omit<CardState, "seq" | "entryId">) => {
      // A card with typed words stays until 取消 or Esc (§16.9 3.3): another does not replace it.
      if (cardNow.current !== undefined && dirty.current) return;
      dirty.current = false;
      seq.current += 1;
      setTip(undefined);
      setCard({ ...next, entryId: entry.id, seq: seq.current });
    },
    [entry.id],
  );

  const openFromSelection = useCallback(
    (selection: LiveSelection, kind: FixKind, anchorEl?: HTMLElement) => {
      const { target } = selection;
      openCard({
        open: {
          mode: "fix",
          kind,
          prefill: { ...prefillFor(target), kind },
          polishOnly: target.polishOnly,
        },
        ...(anchorEl === undefined ? {} : { anchorEl }),
        rect: selection.rect,
        back: anchorEl ?? box.current,
        highlight: { view: target.view, start: target.start, end: target.end },
      });
      // The native selection goes with the focus; the card's words are drawn as selected.
      clearSelection();
    },
    [openCard, clearSelection],
  );

  const openFromMark = useCallback(
    (mark: TextMark, el: HTMLElement) => {
      if (mark.kind === "known") {
        openCard({ open: { mode: "known", mark }, anchorEl: el, back: el });
        return;
      }
      const polished = mark.pair?.polished ?? "";
      openCard({
        open: {
          mode: "fix",
          kind: "dictionary",
          prefill: { kind: "dictionary", heard: mark.text, term: polished, termFrom: "polish" },
          polishOnly: false,
        },
        anchorEl: el,
        back: el,
        highlight: { view: "raw", start: mark.start, end: mark.end },
      });
    },
    [openCard],
  );

  const openFromPair = useCallback(
    (pair: PolishPair, el: HTMLElement) => {
      openCard({ open: { mode: "which", pair }, anchorEl: el, back: el, pair });
    },
    [openCard],
  );

  /** The detail's own 加入词典 (§16.9 3.2): the same card, next to the button. */
  const openFromButton = (el: HTMLElement) => {
    if (live !== undefined) {
      openFromSelection(live, "dictionary", el);
      return;
    }
    openCard({
      open: {
        mode: "fix",
        kind: "dictionary",
        prefill: { kind: "dictionary", heard: selectedFragment(entry), term: "" },
        polishOnly: false,
      },
      anchorEl: el,
      back: el,
    });
  };

  const closeCard = useCallback((refocus: boolean) => {
    const was = cardNow.current;
    setCard(undefined);
    dirty.current = false;
    // Esc gives the focus back to the mark or the text the card came from (§16.9 3.7).
    if (refocus && was !== undefined) {
      (was.back?.isConnected === true ? was.back : box.current)?.focus();
    }
  }, []);

  const onSaved = useCallback(
    (saved: SavedFix) => {
      closeCard(true);
      clearSelection();
      const run = () => {
        undo.current = undefined;
        saved.undo(latest.current).catch((e: unknown) => {
          shell.toast({ message: errorText(e), tone: "danger", duration: 3000 });
        });
      };
      const toast = shell.toast({
        message: saved.message,
        duration: UNDO_MS,
        action: { label: t("history.fix.undo"), keys: "Ctrl Z", onClick: run },
      });
      undo.current = { run, until: Date.now() + UNDO_MS, toast };
    },
    [closeCard, clearSelection, shell, t],
  );

  const openDictionary = useCallback(() => {
    closeCard(false);
    navigate({ name: "dictionary" });
  }, [closeCard, navigate]);

  // A click outside a card nobody typed in closes it (§16.9 3.3).
  useEffect(() => {
    if (card === undefined) return undefined;
    const onDown = (e: PointerEvent) => {
      const panel = document.querySelector("[data-fix-panel]");
      if (e.target instanceof Node && panel?.contains(e.target) === true) return;
      if (!dirty.current) closeCard(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
    };
  }, [card, closeCard]);

  // D / R on a selection, Esc to drop it; Esc closes a card the focus left; Ctrl Z undoes the
  // last save while its toast is up (§16.9 3.6, 3.7).
  usePageShortcuts((e) => {
    if (withCommand(e) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === "z") {
      const pending = undo.current;
      if (pending === undefined || Date.now() > pending.until || inTextField(e.target))
        return false;
      shell.toasts.dismiss(pending.toast);
      pending.run();
      return true;
    }
    if (card !== undefined && e.key === "Escape") {
      closeCard(true);
      return true;
    }
    if (
      live === undefined ||
      card !== undefined ||
      withCommand(e) ||
      e.altKey ||
      inTextField(e.target)
    ) {
      return false;
    }
    const key = e.key.toLowerCase();
    if (key === "escape") {
      clearSelection();
      return true;
    }
    if (key === "d" && live.target.block === undefined) {
      openFromSelection(live, "dictionary");
      return true;
    }
    if (key === "r") {
      openFromSelection(live, "rule");
      return true;
    }
    return false;
  });

  const cardAnchor = useCallback((): FloatBox | undefined => {
    if (card === undefined) return undefined;
    return (
      boxOf(card.anchorEl) ??
      boxOf(textRoot.current?.querySelector("[data-fix-highlight]")) ??
      card.rect
    );
  }, [card]);

  const markLabel = (mark: TextMark) =>
    mark.kind === "known"
      ? t("history.fix.marks.knownLabel", { heard: mark.text, term: mark.entry?.term ?? "" })
      : t("history.fix.marks.polishedLabel", {
          heard: mark.text,
          polished: mark.pair?.polished ?? "",
        });
  const pairLabel = (pair: PolishPair) =>
    t("history.fix.diff.pairLabel", { del: pair.heard, add: pair.polished });
  const onHint = (mark: TextMark | undefined, el: HTMLElement) => {
    setTip(mark === undefined || card !== undefined ? undefined : { entryId: entry.id, mark, el });
  };
  const highlight = card?.highlight?.view === shown ? card.highlight : undefined;
  const polishCount = marks.filter((m) => m.kind === "polish").length;
  const knownCount = marks.length - polishCount;

  /** The text of a view the quick fix works on, as leaves the selection maps back to. */
  const fixText = (fixView: FixView, source: string) => (
    <span
      ref={textRoot}
      data-fix-text={fixView}
      onMouseUp={() => {
        readSelection(fixView);
      }}
      onDoubleClick={(e) => {
        // The same words on every platform: the segmenter's, not the webview's (§16.9 3.2).
        const root = textRoot.current;
        if (root === null) return;
        const at = clickOffset(root, e.clientX, e.clientY, source.length);
        const word = at === undefined ? undefined : wordAt(source, at);
        if (word !== undefined) selectOffsets(root, word.start, word.end);
        readSelection(fixView);
      }}>
      <MarkedText
        text={source}
        query={query}
        marks={fixView === "raw" ? marks : []}
        highlight={highlight}
        label={markLabel}
        onMark={openFromMark}
        onHint={onHint}
      />
    </span>
  );

  const direct =
    entry.kind === "ask" ||
    entry.kind === "translate_selection" ||
    (entry.kind === "edit" && entry.edit !== undefined);
  const fromPhone = sentAsText(entry);
  const target =
    entry.app?.name ??
    entry.file?.name ??
    entry.origin?.device ??
    takeKindLabel(entry.kind, locale);
  const previewTitle =
    entry.preset === undefined ? undefined : presetRefLabel(entry.preset, locale);
  const primaryPaste = notWritten !== undefined || entry.outcome.kind === "clipboard";
  return (
    <>
      <header className="history-header">
        <div className="history-identity">
          <div className="history-title">
            {entry.app ? (
              <span className="history-app-icon">
                <AppTile app={entry.app} size="line" />
              </span>
            ) : (
              <FunctionIcon
                kind={entry.origin ? "phone" : TAKE_FUNCTIONS[entry.kind]}
                icon={
                  entry.file
                    ? "paper"
                    : entry.origin
                      ? "phone"
                      : FUNCTION_ICONS[TAKE_FUNCTIONS[entry.kind]]
                }
                size={38}
              />
            )}
            <div className="min-w-0">
              <div className="history-target">
                <strong data-user-text title={target}>
                  {target}
                </strong>
                <span data-outcome={outcome.tone} title={outcome.text}>
                  <Icon name={outcome.tone === "ok" ? "check" : "alert"} size={15} />
                  <span>
                    {entry.outcome.kind === "failed" ? t("history.filter.failed") : outcome.text}
                  </span>
                </span>
              </div>
              <div className="history-byline">
                <span data-panel-title="">{when}</span>
                {wasSpoken(entry) && !fromPhone && (
                  <span title={t("history.detail.duration")}>
                    {formatTakeLength(entry.file?.duration_ms ?? entry.duration_ms, locale)}
                  </span>
                )}
                <span title={t("history.detail.chars")}>
                  {t("count.chars", { n: textChars(entry.text) })}
                </span>
              </div>
            </div>
          </div>
        </div>
        <IconButton
          icon="star"
          size={28}
          label={starLabel}
          aria-pressed={entry.starred}
          onClick={onStar}
          className={entry.starred ? "star-on!" : undefined}
        />
      </header>
      <div className="history-detailbar">
        {!direct &&
          (textViews.length === 1 ? (
            <span className="eyebrow" data-testid="history-text-label">
              {labels.text}
            </span>
          ) : (
            <Segmented
              label={t("history.view.label")}
              value={shown}
              onChange={onView}
              options={textViews}
            />
          ))}
        <div className="history-tags">
          <KindBadge kind={entry.kind} testId="history-detail-kind" />
          {entry.origin !== undefined && (
            <span data-testid="history-detail-origin" data-origin={entry.origin.kind}>
              <Badge>
                <span data-user-text>
                  {t(`history.origin.${entry.origin.kind}`, { device: entry.origin.device })}
                </span>
              </Badge>
            </span>
          )}
          {entry.mode !== "whole_take" && (
            <span data-testid="history-detail-mode" data-mode={entry.mode}>
              <Badge tone="accent">{outputModeLabel(entry.mode, locale)}</Badge>
            </span>
          )}
          {entry.file && (
            <span data-testid="history-detail-file">
              <Badge tone="accent">{t("history.imports.badge")}</Badge>
            </span>
          )}
          {previewTitle && (
            <span className="history-preset" title={previewTitle}>
              <Icon name="wand" size={16} />
              <span
                {...(entry.preset && isBuiltinPreset(entry.preset.id)
                  ? {}
                  : { "data-user-text": "" })}>
                {previewTitle}
              </span>
            </span>
          )}
        </div>
      </div>
      <div
        className="history-document"
        tabIndex={0}
        role="region"
        aria-label={t("history.timing.transcript")}
        data-testid="history-document"
        onKeyDown={(e) => {
          if (
            e.key !== "Escape" ||
            e.defaultPrevented ||
            e.nativeEvent.isComposing ||
            live ||
            card ||
            inTextField(e.target)
          )
            return;
          const row = e.currentTarget
            .closest(".history-split")
            ?.querySelector<HTMLElement>('.history-row-open[aria-pressed="true"]');
          if (row) {
            e.preventDefault();
            row.focus();
          }
        }}>
        {direct ? (
          <EditDetail entry={entry} />
        ) : (
          <>
            <div
              ref={box}
              tabIndex={-1}
              className="history-transcript outline-none"
              data-view={shown}
              data-testid="entry-text"
              data-user-text>
              {shown === "raw" &&
                (fixing ? (
                  fixText("raw", entry.raw_text)
                ) : (
                  <SearchMatch text={entry.raw_text} query={query} />
                ))}
              {shown === "polished" &&
                (fixing ? (
                  fixText("polished", entry.text)
                ) : (
                  <SearchMatch text={entry.text} query={query} />
                ))}
              {shown === "processed" && processed !== undefined && (
                <span className="whitespace-pre-wrap" data-testid="entry-processed">
                  {processed.text}
                </span>
              )}
              {shown === "diff" &&
                (["raw", "polished"] as const).map((side) => (
                  <div data-transcript={side} key={side}>
                    <div className="history-transcript-title">
                      <Icon name={side === "raw" ? "wave" : "wand"} />
                      {side === "raw"
                        ? labels.raw
                        : entry.refined
                          ? labels.text
                          : t("history.view.inserted")}
                    </div>
                    <p>
                      {items === undefined ? (
                        <SearchMatch
                          text={side === "raw" ? entry.raw_text : entry.text}
                          query={query}
                        />
                      ) : (
                        <DiffText
                          side={side}
                          query={query}
                          items={items}
                          active={card?.pair}
                          label={pairLabel}
                          onPair={openFromPair}
                        />
                      )}
                    </p>
                  </div>
                ))}
              {shown === "raw" && marks.length > 0 && (
                <MarkLegend polish={polishCount} known={knownCount} />
              )}
              {shown === "diff" && items?.some((i) => i.kind === "pair") && (
                <div className="mt-3 text-aux text-fg-subtle" data-testid="fix-diff-hint">
                  {t("history.fix.diff.hint")}
                </div>
              )}
              {shown === "processed" && processed !== undefined && (
                <div className="mt-3 text-aux text-fg-subtle">
                  {t("history.view.processedBy", {
                    preset: presetRefLabel(processed.preset, locale),
                  })}
                </div>
              )}
            </div>
            {scope.kind === "note" && (
              <p
                className="flex items-start gap-2.5 rounded-inner bg-inset px-3 py-2 text-aux leading-normal text-fg"
                data-testid="fix-not-here">
                {t(`history.fix.notHere.${scope.note}`)}
              </p>
            )}
          </>
        )}
        {isLongEntry(entry) && <LongEntryTools entry={entry} process={process} />}
        {entry.outcome.kind === "clipboard" && (
          // docs/dictation.md §4.2: why the paste fell back, in words; the raw message only under the
          // technical details (never in the header).
          <ClipboardNote outcome={entry.outcome} />
        )}
        {notWritten !== undefined && (
          <div
            className={`flex items-center justify-between gap-3 rounded-control px-3 py-2 text-aux leading-normal ${
              entry.outcome.kind === "failed"
                ? "bg-danger-soft text-danger"
                : "bg-warning-soft text-warning"
            }`}>
            <p className="min-w-0" data-testid="history-not-written">
              {t("history.detail.notWritten", { reason: notWritten })}
            </p>
            <Button
              size="sm"
              variant="ghost"
              className="shrink-0"
              data-testid="history-report"
              onClick={() => {
                navigate({ name: "feedback" });
              }}>
              {t("shell.nav.feedback")}
            </Button>
          </div>
        )}
        {unpolished && (
          // §3.6: the clean-up's request failed, or no AI service was set up (§3.19); why, in words,
          // and the service's own explanation. §26: 重新润色 when an AI service is set up, else the
          // way to one (a long entry's tools have their own).
          <RefineNote
            entry={entry}
            setup={noteOffersSetup}
            retrying={processView.state === "running"}
            onRetry={
              // A translation is made again from its recording (重新识别), not by the polish.
              state.engines.refine_ready && !isLongEntry(entry) && !translation
                ? () => {
                    refineRetry.current = true;
                    process.start(retryPreset);
                  }
                : undefined
            }
          />
        )}
        {kept !== undefined && (
          // docs/dictation.md §26: the recording is still kept: 重新识别 makes a new entry from it.
          <div
            className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-inner hairline px-3 py-2"
            data-testid="history-kept-recording">
            <div className="min-w-0 flex-1">
              <p className="text-aux text-fg">{t("history.recordings.detail")}</p>
              <p className="text-caption leading-normal text-fg-subtle">
                {t("history.recordings.detailHelp")}
              </p>
            </div>
            <div className="flex w-full flex-wrap items-center justify-between gap-2">
              <RetakeModelPickers
                choice={retakeModels}
                disabled={retakes.busy}
                setup={!noteOffersSetup}
              />
              <Button
                size="sm"
                icon="refresh"
                disabled={retakes.busy}
                data-testid="history-detail-retake"
                onClick={() => {
                  retakes.retake(kept.id, retakeModels.models);
                }}>
                {retakes.running === kept.id
                  ? t("history.recordings.retaking")
                  : retakeModels.keepsSilence
                    ? t("history.recordings.retakeUntrimmed")
                    : t("history.recordings.retake")}
              </Button>
            </div>
          </div>
        )}
        {entry.live_error !== undefined && (
          // §12: a streaming mode was asked for but the take (or part of it) fell back to the
          // whole-take path; the core's reason, verbatim.
          <p
            className="rounded-control bg-warning-soft px-3 py-2 text-aux leading-normal text-warning"
            data-testid="history-live-error">
            {t("history.liveError", { reason: entry.live_error })}
          </p>
        )}
        <CorrectedDetail entry={entry} />
        {entry.vocabulary !== undefined && (
          <VocabularyHits
            hits={entry.vocabulary}
            dictionary={dictionary}
            unresolved={unresolved}
            t={t}
          />
        )}
      </div>
      <div
        className="history-actions flex flex-wrap items-center gap-2 lg:sticky lg:bottom-[calc(-1*var(--card-pad))]"
        data-testid="history-detail-actions">
        <span className="inline-flex items-center gap-2">
          <Button icon="copy" variant={primaryPaste ? "outline" : "primary"} onClick={onCopy}>
            {t("common.copy")}
          </Button>
          <Keycaps keys="Ctrl C" size="sm" />
        </span>
        <Button
          icon="paste"
          variant={primaryPaste ? "primary" : "outline"}
          title={t("paste.paste")}
          disabled={pasting || shownText(entry, view).trim().length === 0}
          onClick={() => {
            setPasting(true);
            void pasteWithToast(shell, backend, shownText(entry, view)).finally(() => {
              setPasting(false);
            });
          }}>
          {/* An answer was shown only: it goes into a window for the first time. */}
          {t(entry.outcome.kind === "answered" ? "home.recent.paste" : "home.recent.pasteAgain")}
        </Button>
        {(fixing || entry.kind === "edit" || entry.kind === "ask") && (
          <Button
            icon="book"
            onMouseDown={(e) => {
              // Keep the text selection: it pre-fills the misheard form.
              e.preventDefault();
            }}
            onClick={(e) => {
              openFromButton(e.currentTarget);
            }}>
            {t("history.addToDictionary.button")}
          </Button>
        )}
        <MoreMenu
          key={entry.id}
          align="end"
          className="ml-auto"
          label={t("home.recent.more")}
          data-testid="history-detail-more"
          sections={[
            {
              items: [
                { kind: "action", id: "id", label: t("history.detail.copyId"), icon: "copy" },
              ],
            },
          ]}
          onSelect={() => {
            void copyWithToast(shell, entry.id, t("history.detail.idCopied"));
          }}
        />
        <span className="inline-flex items-center gap-2">
          <IconButton
            icon="trash"
            tone="danger"
            label={t("common.delete")}
            size={28}
            onClick={onRemove}
          />
          <Keycaps keys="Del" size="sm" />
        </span>
      </div>

      {!fromPhone && <TimingBar entry={entry} t={t} />}
      <details className="history-fact-sheet">
        <summary>
          {t("history.timing.facts")}
          <Icon name="chevronDown" size={14} />
        </summary>
        <div
          className="history-facts grid grid-cols-2 gap-x-6 gap-y-2 pt-3"
          data-testid="history-facts">
          {wasSpoken(entry) && !fromPhone && (
            <Readout label={t("history.detail.asrModel")} value={entry.asr_model} mono size="sm" />
          )}
          {entry.asr_provider !== undefined && (
            // docs/dictation.md §3.14: whose model wrote the text, and why a fallback model did.
            <Readout
              label={t("fallbackOutage.history.asrProvider")}
              value={
                <span data-testid="history-asr-provider">
                  {servedByText(entry.asr_provider, entry.asr_fallback, locale)}
                </span>
              }
              size="sm"
            />
          )}
          {entry.glossary_sent !== undefined && (
            // docs/dictation.md §30.6: whether the recognition's requests carried the glossary.
            <Readout
              label={t("history.detail.glossary.label")}
              value={
                <span data-testid="history-glossary">
                  {t(
                    entry.glossary_sent
                      ? "history.detail.glossary.sent"
                      : "history.detail.glossary.notSent",
                  )}
                </span>
              }
              size="sm"
            />
          )}
          {entry.asr_note !== undefined && (
            // docs/dictation.md §29: the local engine's GPU failed and the CPU did the take.
            <Readout
              label={t("history.detail.asrNote.label")}
              value={
                <span data-testid="history-asr-note">
                  {t(`history.detail.asrNote.${entry.asr_note}`)}
                </span>
              }
              size="sm"
            />
          )}
          {!fromPhone && (
            <Readout
              label={t(`history.llm.${llmWork(entry.kind)}.model`)}
              value={refineModelText(entry, locale)}
              mono={entry.refined}
              size="sm"
              muted={!entry.refined}
            />
          )}
          {entry.refined && entry.refine_provider !== undefined && (
            <Readout
              label={t(`history.llm.${llmWork(entry.kind)}.provider`)}
              value={
                <span data-testid="history-refine-provider">
                  {servedByText(entry.refine_provider, entry.refine_fallback, locale)}
                </span>
              }
              size="sm"
            />
          )}
          {entry.preset !== undefined && (
            // docs/dictation.md §21: the preset the clean-up ran with, by the name it had.
            <Readout
              label={t("history.detail.preset")}
              value={
                <span
                  data-testid="history-detail-preset"
                  {...(isBuiltinPreset(entry.preset.id) ? {} : { "data-user-text": "" })}>
                  {presetRefLabel(entry.preset, locale)}
                </span>
              }
              size="sm"
            />
          )}
          {entry.output_language !== undefined && (
            // docs/dictation.md §21.7: the polish wrote the take in this language.
            <Readout
              label={t("history.detail.outputLanguage")}
              value={
                <span data-testid="history-detail-output-language" data-endonyms="">
                  {outputLanguageName(entry.output_language, t)}
                </span>
              }
              size="sm"
            />
          )}
          <Readout
            label={t("history.detail.outcome")}
            value={
              entry.file === undefined
                ? outcomeDetailText(entry.outcome, locale)
                : t("history.imports.outcome")
            }
            size="sm"
          />
          {entry.file !== undefined && (
            // docs/dictation.md §31: the file it was imported from, by its name.
            <Readout
              label={t("history.imports.file")}
              value={
                <span data-user-text data-testid="history-detail-file-name">
                  {entry.file.name}
                </span>
              }
              size="sm"
            />
          )}
          {entry.app !== undefined && (
            <>
              <Readout
                label={t("history.context.app")}
                value={
                  <span className="flex items-center gap-1.5">
                    <AppTile app={entry.app} size="line" />
                    <span className="min-w-0" data-user-text data-testid="history-detail-app">
                      {entry.app.name} · {entry.app.id}
                    </span>
                  </span>
                }
                size="sm"
              />
              <Readout
                label={t("history.context.scene")}
                value={
                  entry.scene === undefined ? (
                    t("history.context.noScene")
                  ) : (
                    <span
                      data-testid="history-detail-scene"
                      {...(entry.scene.builtin === undefined ? { "data-user-text": "" } : {})}>
                      {sceneLabel(entry.scene, locale)}
                    </span>
                  )
                }
                muted={entry.scene === undefined}
                size="sm"
              />
            </>
          )}
        </div>
      </details>
      {live !== undefined && card === undefined && (
        <SelectionToolbar
          rect={live.rect}
          block={live.target.block}
          onDictionary={() => {
            openFromSelection(live, "dictionary");
          }}
          onRule={() => {
            openFromSelection(live, "rule");
          }}
        />
      )}
      {tip !== undefined && card === undefined && (
        <MarkTip
          el={tip.el}
          text={
            tip.mark.kind === "known"
              ? t("history.fix.marks.knownTooltip", { term: tip.mark.entry?.term ?? "" })
              : t("history.fix.marks.tooltip", { polished: tip.mark.pair?.polished ?? "" })
          }
        />
      )}
      {card !== undefined && (
        <div data-fix-panel="" className="contents">
          {card.open.mode === "known" ? (
            <KnownCard
              key={card.seq}
              mark={card.open.mark}
              anchor={cardAnchor}
              onClose={closeCard}
              onOpenDictionary={openDictionary}
            />
          ) : (
            <QuickFixCard
              key={card.seq}
              entry={entry}
              open={card.open}
              anchor={cardAnchor}
              onClose={closeCard}
              onEdit={() => {
                dirty.current = true;
              }}
              onSaved={onSaved}
              onOpenDictionary={openDictionary}
            />
          )}
        </div>
      )}
    </>
  );
}

/** The marks' legend under the original text (§16.9 3.1, board 01 and 06). */
function MarkLegend({ polish, known }: { polish: number; known: number }) {
  const { t } = useI18n();
  return (
    <div
      className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-1 text-aux text-fg-muted"
      data-testid="fix-legend">
      {polish > 0 && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="w-[18px] border-b-2 border-dotted border-primary" />
          {t("history.fix.marks.polishedCount", { n: polish })}
        </span>
      )}
      {known > 0 && (
        <span className="flex items-center gap-1.5">
          <span aria-hidden className="h-[1.5px] w-4 bg-ok-text" />
          {t("history.fix.marks.knownCount", { n: known })}
        </span>
      )}
      <span className="text-fg-subtle">· {t("history.fix.marks.hint")}</span>
    </div>
  );
}

/** A mark's tooltip, above it (§16.9 3.1): what the polish wrote, or the right spelling. */
function MarkTip({ el, text }: { el: HTMLElement; text: string }) {
  const panel = useRef<HTMLDivElement>(null);
  const anchor = useCallback(() => boxOf(el), [el]);
  const { style } = useFloatingStyle(panel, anchor, { side: "top", align: "center" });
  return (
    <div
      ref={panel}
      aria-hidden
      data-testid="fix-tip"
      style={style}
      className="pointer-events-none z-40 rounded-[9px] border border-raised-edge bg-raised px-2.5 py-1 text-aux whitespace-nowrap text-fg shadow-pop"
      data-user-text>
      {text}
    </div>
  );
}
