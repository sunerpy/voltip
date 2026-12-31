import {
  DEFAULT_LOCALE,
  type DictationPhase,
  type DictationStatus,
  type LearnNotice,
  type LiveText,
  type Locale,
  type MessageKey,
  type PasteOutcome,
  type ProcessingStage,
  type Settings,
  type ProviderId,
  type TFunction,
  cancelKeyWorks,
  defaultOverlayStyle,
  formatElapsed,
  formatSeconds,
  homeAnswerCard,
  homeAnswerFailed,
  homeAnswerOutcome,
  homeKey,
  joinLiveText,
  liveCaptionParts,
  livePreviewTag,
  outputLanguageShortName,
  polishStatus,
  presetRefLabel,
  recognitionName,
  sceneLabel,
  segmentsDoneLabel,
  stopKeys,
  takeKeys,
  switchRefusedText,
  takeFailureText,
  takeKindLabel,
  takePhaseLabel,
  notRefinedText,
  withoutOrigin,
} from "@voltip/shared";
import {
  ErrorBoundary,
  Icon,
  PILL_STATES,
  Pill,
  type PillAction,
  type PillKind,
  type PillLiveCaption,
  type PillProps,
  type PillState,
  overlayTheme,
  useBackend,
  useI18n,
  useLevels,
  useUiState,
} from "@voltip/ui";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { takeTarget } from "../features/dictation/take-target";
import { useStageNow, useTickingNow } from "../features/dictation/useDictation";
import { useOverlayWindowState } from "../features/overlay/useOverlayWindowState";
import { usePillDrag } from "../features/overlay/usePillDrag";
import { type PillExtentView, usePillExtent } from "../features/overlay/usePillExtent";
import { usePressHint } from "../features/overlay/usePressHint";
import { useSwitchRefusal } from "../features/overlay/useSwitchRefusal";
import { useAppearance } from "../app/appearance";
import { polishSetupRoute, routePath } from "../app/router";
import { pasteToast } from "../features/history/paste";

export interface OverlayProps {
  /** The pill window's route state: `live` follows the core's `state.dictation` (the real pill
   *  window), `blank` paints nothing (the prewarmed window). */
  state?: string;
}

export function isPillState(value: string): value is PillState {
  return (PILL_STATES as readonly string[]).includes(value);
}

/** The shell prewarms the pill window on this state: it paints nothing at all. */
export const BLANK_STATE = "blank";
/** The pill follows `state.dictation` (docs/dictation.md §5): idle paints nothing. */
export const LIVE_STATE = "live";
/** The shell's flash after 复制上一条结果 (docs/dictation.md §28), between takes. */
export const COPIED_STATE = "copied";
/** The learn notice after 从选中文字学习 (docs/dictation.md §35): `state.learn_notice`. */
export const LEARNED_STATE = "learned";
/** `voltip_core::vocabulary::learn::LEARN_TAKES`: the dictations a selection is compared with. */
export const LEARN_TAKES = 50;

/** Route states the transparent pill window renders without the shell around it. A single sample
 *  pill (`state=listening`) is a `pnpm dev` view (`OverlaySheet`); a release build knows only the
 *  two states the shell loads. */
export function isOverlayWindowState(value: string, dev: boolean = import.meta.env.DEV): boolean {
  return (
    value === BLANK_STATE ||
    value === LIVE_STATE ||
    value === COPIED_STATE ||
    value === LEARNED_STATE ||
    (dev && isPillState(value))
  );
}

/** The result cards (docs/dictation.md §28, D11): 没有写进去, 窗口已切换, 未获准远程交互 and
 *  远程交互不可用 (§14.9), a failure that kept its text, and a failure without text (but speech)
 *  whose recording is kept — the terminal states the core keeps on screen until 关闭 or the next
 *  take. A home take's answer (§36) is a card with its 关闭 whatever Home Assistant answered (the
 *  core keeps one it did not carry out on screen, the others dwell), and so is a request to Home
 *  Assistant that failed. A question's answer (§39.3) is one too: it is read here and goes nowhere
 *  until the user says so. A take refused because it needs an AI service and none is set up is one
 *  for its button, and goes by itself. */
export type ResultCard =
  | "not_written"
  | "window_changed"
  | "remote_denied"
  | "remote_unavailable"
  | "failed_text"
  | "failed_kept"
  | "answer"
  | "replied"
  | "home_failed"
  | "needs_ai";

export function resultCardFor(dictation: DictationStatus): ResultCard | undefined {
  const phase = dictation.phase;
  if (phase.phase === "done") {
    if (phase.check === "not_written") return "not_written";
    if (phase.clipboard_code === "target_changed") return "window_changed";
    if (phase.clipboard_code === "remote_denied") return "remote_denied";
    return phase.clipboard_code === "remote_unavailable" ? "remote_unavailable" : undefined;
  }
  if (phase.phase === "answered") return "answer";
  if (phase.phase === "replied") return "replied";
  if (phase.phase !== "failed") return undefined;
  if (phase.code === "home") return "home_failed";
  if (neededAi(phase) !== undefined) return "needs_ai";
  if (phase.text !== undefined) return "failed_text";
  return dictation.recording !== undefined && phase.code !== "no_speech"
    ? "failed_kept"
    : undefined;
}

/** What a take refused for want of an AI service was for (`FailureCode::needs_ai`). */
function neededAi(phase: DictationPhase): "edit" | "translate" | "ask" | undefined {
  switch (phase.phase === "failed" ? phase.code : undefined) {
    case "edit_unavailable":
      return "edit";
    case "translate_unavailable":
      return "translate";
    case "ask_unavailable":
      return "ask";
    default:
      return undefined;
  }
}

/** The pill's line for a finished take: pasted, or copied — because another window came to the
 *  front meanwhile (docs/dictation.md §14.3; after 边说边输入 typed sentences, only the rest, §12),
 *  because the system did not allow the paste or its remote interaction could not be used
 *  (§14.9), or for any other reason. */
export function doneLabelKey(
  phase: Extract<DictationPhase, { phase: "done" }>,
  edit: boolean,
): MessageKey {
  if (phase.via === "paste") return edit ? "overlay.live.editDonePaste" : "overlay.live.donePaste";
  switch (phase.clipboard_code) {
    case "target_changed":
      if (edit) return "overlay.live.editDoneTargetChanged";
      return phase.rest === undefined
        ? "overlay.live.doneTargetChanged"
        : "overlay.live.doneTargetChangedRest";
    case "remote_denied":
      return edit ? "overlay.live.editDoneRemoteDenied" : "overlay.live.doneRemoteDenied";
    case "remote_unavailable":
      return edit ? "overlay.live.editDoneRemoteUnavailable" : "overlay.live.doneRemoteUnavailable";
    default:
      return edit ? "overlay.live.editDoneClipboard" : "overlay.live.doneClipboard";
  }
}

/** The characters a finished take's line counts: what went to the clipboard on its own when
 *  边说边输入 had typed sentences before it (`rest`, docs/dictation.md §12), else the whole text. */
function doneChars(phase: Extract<DictationPhase, { phase: "done" }>): number {
  return phase.rest === undefined ? phase.chars : Array.from(phase.rest).length;
}

/** What a result card's 粘贴 and 复制 take (docs/dictation.md §28): a failure's kept text, a
 *  question's answer (§39.3), a selection's translation (§39.11), or a finished take's text — only the copied rest when 边说边输入
 *  typed its start already (§12, §14.3); nothing for any other state. */
export function resultCardText(phase: DictationPhase): string | undefined {
  if (phase.phase === "done") return phase.rest ?? phase.text;
  if (phase.phase === "replied") return phase.text;
  return phase.phase === "failed" ? phase.text : undefined;
}

/** A card in a word or two, for the capsule; `undefined` for the plain 已完成 or 未完成. */
function cardTitle(
  card: ResultCard,
  { phase, kind }: Pick<DictationStatus, "phase" | "kind">,
  t: TFunction,
): string | undefined {
  switch (card) {
    case "answer": {
      const outcome = phase.phase === "answered" ? homeAnswerOutcome(phase.answer) : undefined;
      if (outcome === "partial") return t("dictation.homeTake.partial");
      return outcome === "asking" ? t("dictation.homeTake.waiting") : undefined;
    }
    case "needs_ai": {
      const needed = neededAi(phase);
      return needed === undefined ? undefined : t(`overlay.live.needsAi.${needed}`);
    }
    case "not_written":
      return t("insertCheck.notWritten");
    case "window_changed":
    case "remote_denied":
    case "remote_unavailable":
      return t("insertCheck.card.copied");
    case "replied":
      if (kind === "translate_selection") return t("dictation.translateSelection.replied");
      return t(
        phase.phase === "replied" && phase.replacement
          ? "dictation.ask.rewritten"
          : "ui.pill.replied",
      );
    default:
      return undefined;
  }
}

/** What the listening pill says about the rest of the text (docs/dictation.md §12, §14.3): a
 *  sentence of 边说边输入 found another window in front, so the rest is copied at the release; or
 *  the live session writing a streaming take's text stopped, so the rest is recognised after the
 *  release. A whole take's preview that stops says nothing: its final text is unaffected. */
export function pillLiveNotice(
  live: Pick<LiveText, "degraded" | "streaming" | "switched"> | undefined,
): MessageKey | undefined {
  if (live === undefined) return undefined;
  if (live.switched) return "overlay.live.switchedNotice";
  return live.degraded !== undefined && live.streaming
    ? "overlay.live.streamDegradedNotice"
    : undefined;
}

/** What the card's 粘贴 says when it could not paste (the card stays); the history's words. */
function pasteFeedback(outcome: PasteOutcome, t: TFunction): string | undefined {
  return outcome.kind === "pasted" ? undefined : pasteToast(outcome, t).message;
}

/** `DictationPhase` → pill state; `undefined` while idle (nothing to paint). */
export function pillStateFor(phase: DictationPhase): PillState | undefined {
  switch (phase.phase) {
    case "idle":
      return undefined;
    case "listening":
      return "listening";
    case "processing":
      return "processing";
    case "done":
      // docs/dictation.md §28: a paste the field never received is no success.
      return phase.check === "not_written" ? "error" : "inserted";
    case "answered":
      // docs/dictation.md §36: an answer Home Assistant did not carry out, or whose targets all
      // failed, reads as an error.
      return homeAnswerFailed(phase.answer) ? "error" : "inserted";
    case "replied":
      return "inserted";
    case "failed":
      return "error";
    case "cancelled":
      return "cancel-armed";
  }
}

/** When the processing step began: `stage_started_at`, or the run's start from a core that does
 *  not send it. */
export function stageStart(phase: Extract<DictationPhase, { phase: "processing" }>): number {
  return phase.stage_started_at !== undefined && phase.stage_started_at > 0
    ? phase.stage_started_at
    : phase.started_at;
}

/** What the capsule's icon and the pill's colour say a take is for. */
export function pillKindFor(dictation: DictationStatus): PillKind {
  return dictation.remote !== undefined && dictation.kind === "dictation"
    ? "phone"
    : dictation.kind;
}

/** The language a translation goes into, and the one a press on it takes next. */
export function takeLanguage(
  settings: Pick<Settings, "translate_target" | "translate_targets">,
  t: TFunction,
): { label: string; next: string | undefined; hint: string | undefined } {
  const { translate_target: target, translate_targets: targets } = settings;
  const next = targets[(targets.indexOf(target) + 1) % targets.length];
  const other = next === target ? undefined : next;
  return {
    label: t("ui.pill.translateTo", { language: outputLanguageShortName(target, t) }),
    next: other,
    hint:
      other === undefined
        ? undefined
        : t("ui.pill.translateToNext", { language: outputLanguageShortName(other, t) }),
  };
}

/** The pill's caption from the core's live preview; `undefined` until any text arrived (a degraded
 *  preview keeps showing what it had; `pillLiveNotice` says what that means for the take). Under
 *  `live_inject` (docs/dictation.md §12) the first `injected` committed sentences are already in
 *  the front app and come back as the fainter `injected` part. The tag names whose words they are
 *  (§11.10); without `streaming` they are all a preview. */
export function pillLiveCaption(
  live:
    | (Pick<LiveText, "committed" | "current" | "degraded" | "injected" | "source" | "provider"> &
        Partial<Pick<LiveText, "streaming">>)
    | undefined,
  { recognition, locale = DEFAULT_LOCALE }: { recognition?: ProviderId; locale?: Locale } = {},
): PillLiveCaption | undefined {
  if (live === undefined) return undefined;
  const parts = liveCaptionParts(live);
  if (parts.committed.length === 0 && parts.current.length === 0) return undefined;
  const tag = {
    // What was pasted already is no preview.
    ...(live.streaming === false && live.injected <= 0 ? { provisional: true } : {}),
    ...(live.source === undefined ? {} : { tag: livePreviewTag(live, { recognition, locale }) }),
  };
  if (live.injected <= 0) return { ...parts, ...tag };
  return {
    injected: joinLiveText(live.committed.slice(0, live.injected).map((s) => s.text)),
    committed: joinLiveText(live.committed.slice(live.injected).map((s) => s.text)),
    current: parts.current,
    ...tag,
  };
}

/** What the learn notice says, how it looks and which buttons it offers (docs/dictation.md §35):
 *  a card either way, the check for what was learned, added or undone, the alert otherwise. */
export function learnCard(
  notice: LearnNotice,
  t: TFunction,
): { state: PillState; label: string; buttons: ("add" | "view" | "undo" | "settings")[] } {
  const o = notice.outcome;
  switch (o.kind) {
    case "learned": {
      const first = o.pairs[0];
      const pair =
        first === undefined
          ? ""
          : t("learn.notice.pair", { heard: first.heard, polished: first.polished });
      const accepted = notice.accepted;
      if (notice.undone !== undefined) {
        return {
          state: notice.undone.kind === "undone" ? "inserted" : "error",
          label:
            notice.undone.kind === "undone"
              ? t("learn.notice.undone")
              : t("learn.notice.undoFailed"),
          buttons: ["view"],
        };
      }
      if (accepted !== undefined) {
        const undo = accepted.undo === undefined ? [] : (["undo"] as const);
        if (accepted.added === 0)
          return { state: "error", label: t("learn.notice.refusedAll"), buttons: ["view"] };
        if (accepted.refused > 0) {
          return {
            state: "inserted",
            label: t("learn.notice.addedSome", {
              n: accepted.added,
              added: accepted.added,
              refused: accepted.refused,
            }),
            buttons: ["view", ...undo],
          };
        }
        const added =
          accepted.added === 1
            ? t("learn.notice.added", { pair })
            : t("learn.notice.addedMany", { n: accepted.added });
        return { state: "inserted", label: added, buttons: [...undo] };
      }
      return {
        state: "inserted",
        label:
          o.pairs.length === 1
            ? t("learn.notice.learned", { pair })
            : t("learn.notice.learnedMany", { n: o.pairs.length, pair }),
        // A short spelling changes other words too: the dictionary page warns, so it is added there.
        buttons: o.safe ? ["add", "view"] : ["view"],
      };
    }
    case "no_pairs":
      return { state: "error", label: t("learn.notice.noPairs"), buttons: [] };
    case "unchanged":
      return { state: "error", label: t("learn.notice.unchanged"), buttons: [] };
    case "no_match":
      return {
        state: "error",
        label: t(o.context ? "learn.notice.noMatch" : "learn.notice.noMatchSelection", {
          n: LEARN_TAKES,
        }),
        buttons: [],
      };
    case "no_selection":
      return { state: "error", label: t("learn.notice.noSelection"), buttons: [] };
    case "too_long":
      return { state: "error", label: t("learn.notice.tooLong", { max: o.max }), buttons: [] };
    case "terminal":
      return { state: "error", label: t("learn.notice.terminal"), buttons: [] };
    case "history_off":
      return { state: "error", label: t("learn.notice.historyOff"), buttons: ["settings"] };
    case "failed":
      return {
        state: "error",
        label: t("learn.notice.failed", { message: o.message }),
        buttons: [],
      };
  }
}

/** What every pill in the window is drawn with (`Settings.overlay_style`). */
type PillLook = Pick<PillProps, "look" | "theme" | "grows">;

/** The pill window's learn notice: the card, its buttons and ×, all through the core. */
function LearnedCard({ notice, look }: { notice: LearnNotice; look: PillLook }) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const card = learnCard(notice, t);
  const id = notice.id;
  const actions: PillAction[] = card.buttons.map((button) => {
    switch (button) {
      case "add":
        return {
          label: t("learn.notice.add"),
          primary: true,
          onClick: () => {
            void backend.invoke("learn_notice_accept", { id });
          },
        };
      case "undo":
        return {
          label: t("learn.notice.undo"),
          onClick: () => {
            void backend.invoke("learn_notice_undo", { id });
          },
        };
      case "settings":
        return {
          label: t("learn.notice.openSettings"),
          primary: true,
          onClick: () => {
            // Like the other buttons, it starts the notice's stay again (D3).
            void backend.invoke("learn_notice_keep", { id });
            void backend.openPrivacy();
          },
        };
      case "view":
        return {
          label: t("learn.notice.view"),
          onClick: () => {
            void backend.invoke("learn_notice_keep", { id });
            void backend.openSuggestions();
          },
        };
    }
  });
  return (
    <Pill
      {...look}
      alone
      state={card.state}
      title={t("learn.settings.label")}
      label={card.label}
      actions={actions}
      onDismiss={() => {
        void backend.invoke("learn_notice_dismiss", { id });
      }}
    />
  );
}

/** The window's content: the pill at the edge of the window it stays at, everything else in it
 *  transparent. */
function PillFrame({
  extent,
  theme,
  state,
  session,
  children,
}: {
  extent: PillExtentView;
  theme: string;
  state?: string;
  session?: number;
  children?: ReactNode;
}) {
  const { frame, grows, edge, short } = extent;
  return (
    <div
      ref={frame}
      className={[
        "flex h-full flex-col items-center overflow-hidden bg-transparent",
        grows === "up" ? "justify-end" : "justify-start",
        // Until the window has the room, a box would show with its end cut off.
        short ? "[&_[data-testid=pill-box]]:opacity-0" : "",
      ].join(" ")}
      style={{ paddingBlock: edge, paddingInline: 8 }}
      data-testid="overlay-window"
      data-theme={children === undefined ? undefined : theme}
      data-grows={grows}
      data-state={state}
      data-session={session}>
      {children}
    </div>
  );
}

/** What decides what the pill window paints: the shell's window state, the take, the learn notice
 *  and whether the pill is off (`Settings.overlay`). */
interface OverlayView {
  current: string | undefined;
  dictation: DictationStatus;
  notice: LearnNotice | null | undefined;
  off: boolean;
}

/** A translation or a question that came to nothing: with the pill off it is said in one line
 *  (docs/dictation.md §39.3), since nothing else on screen would. */
function failedUnseen({ phase, kind }: DictationStatus): boolean {
  return (
    phase.phase === "failed" &&
    (kind === "translate" || kind === "ask" || kind === "translate_selection")
  );
}

/** A take that went in, which the pill does not keep (docs/dictation.md §2: 写入后保留提示 off):
 *  it closes as the take ends, the way it goes on `idle`, as in the shell's `pill_for`. */
function closesAtOnce(phase: DictationPhase): boolean {
  return phase.phase === "done" && phase.closes === true;
}

/** The take's pill in the live window; `undefined` paints nothing. With the pill off that is every
 *  phase but a question's answer and a translation or question that failed (docs/dictation.md
 *  §39.3), as in the shell's `shown_for`: the window comes up for the answer and goes a frame after
 *  the next take began, and neither the step before nor that take is to be seen in it. The same goes
 *  for a press that has not said what it is for (§13.1), and for a take that went in when the pill
 *  closes at once (§2). */
function takePill({ off, dictation }: OverlayView): PillState | undefined {
  if (dictation.undecided === true || closesAtOnce(dictation.phase)) return undefined;
  return off && dictation.phase.phase !== "replied" && !failedUnseen(dictation)
    ? undefined
    : pillStateFor(dictation.phase);
}

/** Whether `view` paints nothing: the window's blank or unknown states, a live take that is idle or
 *  not shown, the learn notice once it went. */
function paintsNothing(view: OverlayView): boolean {
  if (view.current === COPIED_STATE) return false;
  if (view.current === LEARNED_STATE) return view.notice == null;
  if (view.current === LIVE_STATE) return takePill(view) === undefined;
  return true;
}

/** Whether the pill has words of the take in this phase: the live preview's, or what was recognised. */
function hasWords(phase: DictationPhase): boolean {
  if (phase.phase === "listening") return pillLiveCaption(phase.live) !== undefined;
  return phase.phase === "processing" && (phase.preview ?? "").length > 0;
}

/** Whether the step still recognises the speech: the words there are the preview's until it is over. */
function recognises(stage: ProcessingStage): boolean {
  return stage === "transcribing" || stage === "finalizing";
}

/** A take that went in as recognised because no AI service is set up. */
function notSetUp(phase: DictationPhase): boolean {
  return phase.phase === "done" && !phase.refined && phase.refine_failure === "unconfigured";
}

/** The transparent pill window. The shell loads it on `state=live` and only shows / hides it; the
 *  pill itself follows `state.dictation`, the meter channel and the live preview. Where it can be
 *  placed (Windows, X11), the user drags the pill by its body (docs/dictation.md §38): the cursor
 *  says so, and while it is held it keeps what it shows. */
export function Overlay({ state }: OverlayProps) {
  const { backend } = useBackend();
  const { dictation } = useUiState();
  const drag = usePillDrag(backend);
  const report = (message: string) => {
    void backend.pageError(withoutOrigin(message, window.location.origin)).catch(() => undefined);
  };
  return (
    <div
      className={[
        "h-full",
        drag.movable ? "touch-none [&_[data-pill-surface]]:cursor-grab" : "",
        drag.dragging ? "[&_*]:cursor-grabbing!" : "",
      ].join(" ")}
      data-testid="overlay-drag"
      data-movable={drag.movable ? "" : undefined}
      data-dragging={drag.dragging ? "" : undefined}
      onPointerDown={drag.onPointerDown}>
      {/* The window has nothing else in it: whatever cannot be drawn, the take can still be ended.
          The next one is drawn as ever. */}
      <ErrorBoundary
        resetKey={dictation.session}
        onError={report}
        fallback={
          <ErrorBoundary resetKey={dictation.session} onError={report} fallback={null}>
            <BrokenPill state={state} />
          </ErrorBoundary>
        }>
        <OverlayBody state={state} hold={drag.dragging} />
      </ErrorBoundary>
    </div>
  );
}

/** In the place of a pill that could not be drawn: that it could not, and × for the take. */
function BrokenPill({ state }: OverlayProps) {
  const { backend } = useBackend();
  const { t } = useI18n();
  const { resolvedTheme } = useAppearance();
  const { dictation, settings } = useUiState();
  const extent = usePillExtent(backend, {
    placement: settings.overlay,
    position: settings.overlay_position,
    size: "medium",
    boxed: false,
  });
  const { phase } = dictation.phase;
  if (
    useOverlayWindowState(state) !== LIVE_STATE ||
    phase === "idle" ||
    closesAtOnce(dictation.phase) ||
    settings.overlay === "off"
  )
    return <PillFrame extent={extent} theme={resolvedTheme} state="blank" />;
  const running = phase === "listening" || phase === "processing";
  const close = t(running ? "ui.pill.escCancel" : "insertCheck.card.close");
  return (
    <PillFrame extent={extent} theme={resolvedTheme} session={dictation.session}>
      <div
        role="status"
        className="pill-tokens pill-glass flex max-w-full items-center gap-2 rounded-pill py-1.5 pr-2 pl-4 text-[14px] text-pill-fg shadow-pill [--pill-hue:var(--fn-warn)]"
        data-pill-surface=""
        data-testid="pill-broken">
        <Icon name="alert" size={17} className="shrink-0 text-fn-warn-icon" strokeWidth={2} />
        <span className="min-w-0 truncate font-medium">{t("overlay.live.broken")}</span>
        <button
          type="button"
          aria-label={close}
          title={close}
          onClick={() => {
            if (running) void backend.invoke("dictation_cancel");
            else void backend.invoke("dictation_dismiss", { session: dictation.session });
          }}
          className="flex size-8 shrink-0 items-center justify-center rounded-full text-pill-muted transition-colors hover:bg-fn-warn-soft hover:text-pill-fg">
          <Icon name="x" size={16} strokeWidth={2} />
        </button>
      </div>
    </PillFrame>
  );
}

function OverlayBody({ state, hold }: OverlayProps & { hold: boolean }) {
  const { resolvedTheme } = useAppearance();
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const uiState = useUiState();
  // docs/dictation.md §39.6: what the pill looks like, in the page's own theme or the light or dark
  // one of its pair.
  const style = uiState.settings.overlay_style ?? defaultOverlayStyle();
  const theme = overlayTheme(resolvedTheme, style.surface);
  const extent = usePillExtent(backend, {
    placement: uiState.settings.overlay,
    position: uiState.settings.overlay_position,
    size: style.size,
    boxed: style.layout !== "minimal",
  });
  const look: PillLook = { look: style, theme, grows: extent.grows };
  // docs/dictation.md §28: what the card's last button did, for the take it was pressed on.
  const clipboardAction = useRef(0);
  const [feedback, setFeedback] = useState<{
    session: number;
    text: string;
    copiedTranslation?: boolean;
  }>();
  // Keep 已复制 just long enough to read. The session check in the core also protects a newer
  // result if the command is already in flight. A failed copy leaves the translation available.
  const { session: active, phase: activePhase } = uiState.dictation;
  useEffect(() => {
    if (
      !feedback?.copiedTranslation ||
      feedback.session !== active ||
      activePhase.phase !== "replied"
    )
      return;
    const timer = setTimeout(() => {
      void backend.invoke("dictation_dismiss", { session: active });
    }, 600);
    return () => clearTimeout(timer);
  }, [backend, feedback, active, activePhase.phase]);
  // The shell drives the pill window through `voltip://overlay` events; the route's `state` is only
  // the first frame. `blank` paints nothing (prewarmed window, and the frame before hiding).
  const live: OverlayView = {
    current: useOverlayWindowState(state),
    dictation: uiState.dictation,
    notice: uiState.learn_notice,
    off: uiState.settings.overlay === "off",
  };
  // docs/dictation.md §38: while the user holds the pill, a view that paints nothing (the take went
  // idle, the notice went) keeps the last one that painted, until it is let go; the shell hides the
  // window after that. The last such view is state adjusted during render (React's pattern for
  // state that follows other values), never a ref read while rendering.
  const [lastPainted, setLastPainted] = useState<OverlayView>(live);
  const blankNow = paintsNothing(live);
  if (
    !blankNow &&
    (lastPainted.current !== live.current ||
      lastPainted.dictation !== live.dictation ||
      lastPainted.notice !== live.notice)
  ) {
    setLastPainted(live);
  }
  // docs/dictation.md §3.19: with no AI service set up every take goes in as recognised. The first
  // one of a run the pill shows says so; after that the history does. One the pill closed at once
  // on (§2) said nothing. The window stays for the whole run, so its state is enough to remember
  // which take that was (adjusted during render, as above).
  const [setupTake, setSetupTake] = useState<number | undefined>(undefined);
  const unpolished =
    notSetUp(live.dictation.phase) && takePill(live) !== undefined
      ? live.dictation.session
      : undefined;
  if (setupTake === undefined && unpolished !== undefined && live.current === LIVE_STATE) {
    setSetupTake(unpolished);
  }
  // docs/dictation.md §39.6: the text that went in stays in the box of a take whose words the pill
  // showed, so the window has the room for it already (adjusted during render, as above).
  const [wordedTake, setWordedTake] = useState<number | undefined>(undefined);
  if (
    live.current === LIVE_STATE &&
    hasWords(live.dictation.phase) &&
    wordedTake !== live.dictation.session
  ) {
    setWordedTake(live.dictation.session);
  }
  const view = hold && blankNow && !paintsNothing(lastPainted) ? lastPainted : live;
  const current = view.current;
  const dictation = view.dictation;
  // The pill's mode tag names where the audio goes: the service that recognises, or this computer.
  const recognition = uiState.engines.asr_provider;
  const pill = current === LIVE_STATE ? takePill(view) : undefined;
  const listening = pill !== undefined && dictation.phase.phase === "listening";
  const refused = useSwitchRefusal(backend, dictation);
  const history = useLevels(listening);
  const now = useTickingNow(listening);
  const stageNow = useStageNow(pill !== undefined && dictation.phase.phase === "processing");
  // The hint has its place until there are words, and needs a key that works.
  const stop = stopKeys(uiState, t);
  const preview =
    dictation.phase.phase === "listening"
      ? pillLiveCaption(dictation.phase.live, { recognition, locale })
      : undefined;
  const hinted = usePressHint(uiState, listening && stop !== undefined && preview === undefined);

  if (current === LEARNED_STATE && view.notice != null) {
    return (
      <PillFrame extent={extent} theme={theme} state={LEARNED_STATE}>
        <LearnedCard notice={view.notice} look={look} />
      </PillFrame>
    );
  }
  if (current === COPIED_STATE) {
    return (
      <PillFrame extent={extent} theme={theme} state={COPIED_STATE}>
        <Pill {...look} state="inserted" label={t("insertCheck.copiedLast")} />
      </PillFrame>
    );
  }
  if (pill === undefined) return <PillFrame extent={extent} theme={theme} state="blank" />;

  const phase = dictation.phase;
  const label = takePhaseLabel(dictation, now, locale);
  const liveNotice = phase.phase === "listening" ? pillLiveNotice(phase.live) : undefined;
  // docs/dictation.md §19: a voice edit says so, and says what it replaced; a question whose
  // answer took the selection's place (§39.3) replaced it the same way, and so did a selection's
  // translation (§39.11).
  const edit = dictation.kind === "edit";
  const selected = dictation.kind === "translate_selection";
  const replaces = edit || selected || dictation.kind === "ask";
  // docs/dictation.md §39: what these takes failed at is in the reason itself.
  const mode = selected || dictation.kind === "translate" || dictation.kind === "ask";
  // docs/dictation.md §39.11: a selection's translation is replaced by the keys that made it, too.
  const again =
    selected && phase.phase === "replied" && phase.replacement
      ? takeKeys(uiState, t).translateSelection
      : undefined;
  // docs/dictation.md §36: a home take says so too; Home Assistant's answer is a two-row card.
  const home = dictation.kind === "home";
  const answer =
    phase.phase === "answered" ? homeAnswerCard(phase, locale, homeKey(uiState)) : undefined;
  // docs/dictation.md §26: a take that gave no text whose recording the cache holds can be
  // recognised again from the history.
  const kept =
    dictation.recording !== undefined &&
    uiState.audio_cache.recordings.some((r) => r.id === dictation.recording);
  // docs/dictation.md §27: the built-in service's day ran out — the pill says so in those words.
  const builtinAsrOut =
    phase.phase === "failed" &&
    phase.code === "quota" &&
    uiState.engines.asr_provider === "builtin" &&
    uiState.usage.builtin;
  const builtinRefineOut =
    phase.phase === "done" &&
    !phase.refined &&
    phase.refine_failure === "quota" &&
    uiState.engines.llm_provider === "builtin" &&
    uiState.usage.builtin;
  // docs/dictation.md §28: a result card's sentence, buttons and 关闭. With the pill off a failure is
  // one line that goes by itself (§39.3), but for one the user can do something about here.
  const brief = view.off && phase.phase === "failed" && neededAi(phase) === undefined;
  const card = brief ? undefined : resultCardFor(dictation);
  const session = dictation.session;
  // A clipboard operation can outlive its card. Only the last action can change the
  // confirmation or cancel its dismissal.
  const beginAction = () => {
    const id = ++clipboardAction.current;
    setFeedback(undefined);
    return (text: string | undefined, copiedTranslation = false) => {
      if (text !== undefined && id === clipboardAction.current)
        setFeedback({ session, text, copiedTranslation });
    };
  };
  // Bound to this card's take: a 粘贴 that answers after the next take has put up its own card
  // must not close that one.
  const dismiss = () => {
    void backend.invoke("dictation_dismiss", { session });
  };
  const cardText = resultCardText(phase);
  const textActions = (text: string): PillAction[] => [
    {
      label: t(
        phase.phase === "replied" && phase.replacement
          ? "insertCheck.card.replace"
          : "insertCheck.card.paste",
      ),
      primary: true,
      ...(phase.phase === "replied" ? { tone: selected ? "translate" : "ask" } : {}),
      onClick: () => {
        // The core has the answer it shows (docs/dictation.md §39.3), so no text goes along.
        const say = beginAction();
        const pasting =
          phase.phase === "replied" ? backend.askInsert() : backend.overlayPaste(text);
        void pasting.then(
          (outcome) => {
            if (outcome.kind === "pasted") dismiss();
            else say(pasteFeedback(outcome, t));
          },
          () => {
            // A command that fails outright reads like one that did not finish, as in the history.
            say(pasteFeedback({ kind: "failed", reason: "timeout" }, t));
          },
        );
      },
    },
    {
      label: t("insertCheck.card.copy"),
      onClick: () => {
        const say = beginAction();
        void backend.overlayCopy(text).then(
          () => {
            say(t("insertCheck.card.copied"), selected && phase.phase === "replied");
          },
          () => {
            say(t("insertCheck.card.copyFailed"));
          },
        );
      },
    },
  ];
  const recording = dictation.recording;
  const actions: PillAction[] | undefined =
    card === undefined
      ? undefined
      : card === "failed_kept"
        ? [
            ...(kept && recording !== undefined
              ? [
                  {
                    label: t("insertCheck.card.retake"),
                    primary: true,
                    onClick: () => {
                      void backend.invoke("audio_retake", { id: recording });
                    },
                  },
                ]
              : []),
            {
              label: t("insertCheck.card.openHistory"),
              onClick: () => {
                void backend.openHistory();
              },
            },
          ]
        : card === "needs_ai"
          ? [
              {
                label: t("overlay.live.needsAiSetUp"),
                primary: true,
                onClick: () => {
                  void backend.openInMain(routePath(polishSetupRoute(polishStatus(uiState))));
                  dismiss();
                },
              },
            ]
          : cardText === undefined
            ? []
            : textActions(cardText);
  const failure =
    phase.phase === "failed"
      ? builtinAsrOut
        ? t("usage.pill.asrOut")
        : takeFailureText({ phase, kind: dictation.kind, source: dictation.source }, locale)
      : undefined;
  const language = takeLanguage(uiState.settings, t);
  const toLanguage = language.next;
  // docs/dictation.md §28: the text a card is about, over what became of it.
  const body = card === undefined || card === "replied" ? undefined : cardText;
  return (
    <PillFrame extent={extent} theme={theme} session={dictation.session}>
      <Pill
        {...look}
        state={pill}
        kind={pillKindFor(dictation)}
        history={history}
        // What the service writes in a voice edit is the edit itself, so it keeps its own colour.
        polishing={phase.phase === "processing" && phase.stage === "refining" && !edit}
        target={
          again === undefined
            ? takeTarget(dictation, uiState.engines.inject, t)
            : t("ui.pill.replaceAgain", { keys: again.join(" + ") })
        }
        language={
          phase.phase === "replied" && phase.language !== undefined
            ? {
                label: t("ui.pill.translateTo", {
                  language: outputLanguageShortName(phase.language, t),
                }),
              }
            : dictation.kind !== "translate"
              ? undefined
              : {
                  label: language.label,
                  hint: language.hint,
                  ...(toLanguage === undefined
                    ? {}
                    : {
                        onNext: () => {
                          void backend.invoke("translate_target_set", { target: toLanguage });
                        },
                      }),
                }
        }
        stopKey={hinted ? stop : undefined}
        cancelKey={cancelKeyWorks(uiState.hotkey)}
        onStop={() => {
          void backend.invoke("dictation_stop");
        }}
        onCancel={() => {
          void backend.invoke("dictation_cancel");
        }}
        onLink={(url) => {
          void backend.openLink(url).catch(() => undefined);
        }}
        onError={(message) => {
          void backend
            .pageError(withoutOrigin(message, window.location.origin))
            .catch(() => undefined);
        }}
        title={card === undefined ? undefined : cardTitle(card, dictation, t)}
        body={body}
        question={phase.phase === "replied" ? phase.question : undefined}
        // The timer counts from the device's first samples (docs/dictation.md §11 `ready`).
        readout={
          phase.phase === "listening"
            ? phase.ready
              ? formatElapsed(now - phase.started_at)
              : "00:00"
            : phase.phase === "processing"
              ? formatSeconds(stageNow - stageStart(phase))
              : undefined
        }
        waiting={phase.phase === "listening" && !phase.ready}
        waitingText={dictation.source === "system" ? t("ui.pill.waitingSystem") : undefined}
        // docs/dictation.md §13: a short press under hold_or_toggle locked the take.
        locked={phase.phase === "listening" && phase.locked}
        live={preview}
        // docs/dictation.md §39.4: for a few seconds, why a second key changed nothing. §12, §14.3:
        // what happens to the rest of the text from now on.
        notice={
          refused !== undefined
            ? switchRefusedText(refused, locale)
            : liveNotice === undefined
              ? undefined
              : t(liveNotice)
        }
        preview={
          phase.phase === "processing" && recognises(phase.stage) ? phase.preview : undefined
        }
        // docs/dictation.md §11: what was recognised, then what is written, and with what became of
        // it. A result card has the text itself.
        result={
          phase.phase === "processing" && !recognises(phase.stage)
            ? phase.preview
            : phase.phase === "done" && card === undefined && wordedTake === session
              ? phase.text
              : undefined
        }
        final={phase.phase === "processing" && phase.stage === "inserting"}
        label={
          phase.phase === "processing"
            ? label.text
            : phase.phase === "replied"
              ? phase.text
              : card === "not_written"
                ? t(body === undefined ? "insertCheck.notWritten" : "insertCheck.notWrittenHint")
                : card === "needs_ai"
                  ? t("overlay.live.needsAiText")
                  : card === "failed_kept" && failure !== undefined
                    ? t("insertCheck.failedKept", { reason: failure })
                    : phase.phase === "done"
                      ? t(doneLabelKey(phase, replaces), { n: doneChars(phase) })
                      : builtinAsrOut
                        ? t("usage.pill.asrOut")
                        : phase.phase === "failed" && (home || mode)
                          ? // §36: a home take inserts nothing, so its failure is the reason alone.
                            failure
                          : phase.phase === "failed"
                            ? t("overlay.live.failed", {
                                reason: takeFailureText(
                                  { phase, kind: dictation.kind, source: dictation.source },
                                  locale,
                                ),
                              })
                            : phase.phase === "cancelled"
                              ? phase.injected_chars > 0
                                ? // §12: live_inject does not take back what it already pasted.
                                  t("overlay.live.cancelledKept", { n: phase.injected_chars })
                                : kept
                                  ? t("overlay.live.cancelledRecording")
                                  : t("overlay.live.cancelled")
                              : undefined
        }
        // While recording the tag names where the audio goes. After it the step says what runs; while
        // refining, the preset the clean-up runs with (§21) and a translation's language are added.
        mode={
          phase.phase !== "processing"
            ? recognitionName(recognition, locale)
            : phase.stage !== "refining"
              ? ""
              : dictation.kind === "translate"
                ? language.label
                : selected || dictation.kind === "ask" || dictation.preset === undefined
                  ? ""
                  : presetRefLabel(dictation.preset, locale)
        }
        // docs/dictation.md §18.6: the scene the take runs under, next to the mode tag.
        scene={
          dictation.context?.scene === undefined
            ? undefined
            : sceneLabel(dictation.context.scene, locale)
        }
        tag={
          edit
            ? t("overlay.live.editTag")
            : home
              ? t("overlay.live.homeTag")
              : mode
                ? takeKindLabel(dictation.kind, locale)
                : dictation.remote === undefined
                  ? undefined
                  : t("overlay.live.phoneTag", { name: dictation.remote })
        }
        // docs/dictation.md §22: what the take records, and how far a long take's recognition got
        // while it records (the processing line counts on its own, `takePhaseLabel`).
        source={
          dictation.source === undefined ? undefined : t(`recordingSource.home.${dictation.source}`)
        }
        progress={
          phase.phase === "listening" && dictation.segments !== undefined
            ? segmentsDoneLabel(dictation.segments, locale)
            : undefined
        }
        // docs/dictation.md §3.6: a take whose polish was asked for and not used says why.
        // §26: a failed take whose recording is kept says where to recognise it again (a card
        // says it in its sentence, §28).
        note={
          phase.phase === "replied" && phase.truncated
            ? t(selected ? "dictation.translateSelection.truncated" : "dictation.ask.truncated")
            : builtinRefineOut
              ? t("usage.pill.refineOut")
              : phase.phase === "done" &&
                  !phase.refined &&
                  phase.refine_failure !== undefined &&
                  (!notSetUp(phase) || setupTake === session)
                ? notRefinedText(phase.refine_failure, locale)
                : phase.phase === "failed" &&
                    !brief &&
                    phase.text === undefined &&
                    kept &&
                    card === undefined
                  ? builtinAsrOut
                    ? t("usage.pill.kept")
                    : t("overlay.live.keptNote")
                  : undefined
        }
        // docs/dictation.md §28: a result card's buttons, what the last one did, and 关闭.
        actions={actions}
        feedback={feedback?.session === session ? feedback.text : undefined}
        onDismiss={card === undefined ? undefined : dismiss}
        // docs/dictation.md §36: Home Assistant's answer.
        answer={answer}
      />
    </PillFrame>
  );
}
