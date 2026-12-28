import {
  type HomeOutcome,
  type OverlayStyle,
  type TFunction,
  type ThemeId,
  defaultOverlayStyle,
  zhT,
} from "@voltip/shared";
import { type CSSProperties, type ReactNode, type RefObject, useRef, useState } from "react";
import { cx } from "../cx";
import { useT } from "../i18n/I18nProvider";
import { LevelHistory } from "../wave/history";
import { LevelWave } from "../wave/LevelWave";
import { BLED } from "../wave/surface";
import { type SettledPhase, type WaveTrail, useSettledWave } from "../wave/useSettledWave";
import { Button } from "./Button";
import { ErrorBoundary } from "./ErrorBoundary";
import { FUNCTION_ICONS } from "./FunctionIcon";
import { Icon } from "./Icon";
import { Keycaps } from "./Keycap";
import { Lamp } from "./Lamp";
import { RichText } from "./RichText";
import {
  AnswerRows,
  CardFoot,
  CloseButton,
  type PillAction,
  type PillAnswer,
  ScrollText,
} from "./pill/Cards";
import {
  LIVE_CAPTION_MAX_CHARS,
  LIVE_TEXT_MAX_CHARS,
  type PillLiveCaption,
  clipTail,
} from "./pill/caption";
import {
  PILL_GAP,
  PILL_ICON,
  PILL_METRICS,
  type PillKind,
  type PillMetrics,
  type PillTone,
  doneHues,
  surfaceClass,
  takeHues,
  toneHues,
  waveColorOf,
  waveModeOf,
} from "./pill/look";
import {
  Dotted,
  DottedText,
  KeyHint,
  KindTag,
  ResultTag,
  ModeTag,
  NoteTag,
  RoundButton,
  SceneTag,
  SegmentCount,
  SourceTag,
} from "./pill/marks";
import { LiveWords, Words } from "./pill/Words";
import { Waveform } from "./Waveform";

export { type PillAction, type PillAnswer } from "./pill/Cards";
export {
  LIVE_CAPTION_MAX_CHARS,
  LIVE_TEXT_MAX_CHARS,
  type PillLiveCaption,
  clipLiveCaption,
  clipTail,
} from "./pill/caption";
export { PILL_GAP, PILL_METRICS, type PillKind, type PillMetrics, waveColorOf } from "./pill/look";

export const PILL_STATES = [
  "armed",
  "listening",
  "locked",
  "processing",
  "inserted",
  "error",
  "cancel-armed",
  "blocked",
] as const;
export type PillState = (typeof PILL_STATES)[number];

export interface PillProps {
  state: PillState;
  /** `Settings.overlay_style` (docs/dictation.md §39.6). */
  look?: OverlayStyle;
  /** The theme it is drawn in. */
  theme?: ThemeId;
  /** Where the box is: over the capsule (`up`, a pill at the bottom of the screen) or under it. */
  grows?: "up" | "down";
  /** What the take is for, or that a phone sends it: the capsule's icon and the pill's colour. */
  kind?: PillKind;
  /** Overrides the default label for the state. */
  label?: string;
  /** The elapsed time, the step's time or the delivery method. */
  readout?: string;
  /** `listening` only: the streaming preview — committed sentences in the normal colour, the
   *  current one dimmed; up to four lines of it, or the tail of one (`look.text`). */
  live?: PillLiveCaption;
  /** `listening` only: the device has not delivered samples yet — the timer parks at 00:00 and
   *  the capsule says that the microphone is being opened. */
  waiting?: boolean;
  /** What it says instead when the take records something else. */
  waitingText?: string;
  /** `listening` only (docs/dictation.md §13): a short press locked the take — a lock mark replaces
   *  the icon and says the next press stops. */
  locked?: boolean;
  /** `processing` only: the live preview's text, shown dimmed until the speech is recognised. */
  preview?: string;
  /** `processing` / `inserted`: the take's own text, in place of the preview: what was recognised,
   *  then what is written. With what became of the take it stays in the box. */
  result?: string;
  /** `processing`: `result` is what is written, not only what was recognised. */
  final?: boolean;
  /** `processing` only: the text is being polished or translated, no longer recognised. */
  polishing?: boolean;
  /** `listening` only (docs/dictation.md §12, §14.3): what happens to the rest of the text — a
   *  sentence of 边说边输入 found another window in front, or the live session writing a streaming
   *  take's text stopped — or why the take could not become another kind (§39.4). It takes the
   *  preview tag's place. */
  notice?: string;
  /** `listening` only: the caps of the key that ends the take, said until there are words
   *  (`["右 Alt"]`). */
  stopKey?: readonly string[];
  /** The voice for the waveform; it renders nothing by itself. */
  history?: LevelHistory;
  /** Mode tag: who recognises (`内置服务`, `本机`) / the preset; `""` for a step that has none. */
  mode?: string;
  /** `listening` / `locked` / `processing`: the scene this take runs under (docs/dictation.md
   *  §18), a tag next to the mode tag; absent when no scene matched. */
  scene?: string;
  /** What the take does when it is not a plain dictation — `编辑` for a voice edit
   *  (docs/dictation.md §19), `家居` for a home take (§36): a leading tag in every state of a
   *  running or finished take. */
  tag?: string;
  /** `listening` / `locked`: what the take records (docs/dictation.md §22) — a tag right before
   *  the mode tag (source, then where it goes). */
  source?: string;
  /** `listening` / `locked`: how far a long take's recognition got (`已识别 12 段`,
   *  docs/dictation.md §22), after the timer. */
  progress?: string;
  /** Where the text goes (`写入 Word`), or what a question is about; on a card with a question, what
   *  there is to know beside its buttons. */
  target?: string;
  /** `listening`: the language a translation goes into; a press takes the next one. On a card with a
   *  question: the language the text is in. */
  language?: { label: string; hint?: string; onNext?: () => void };
  /** The hotkey shown by the resting and blocked pills (`Ctrl Alt Space`). */
  keys?: string;
  /** Whether Esc gives up a running take here (`HotkeyStatus.cancel_key_active`): the × and the key
   *  hint name it only then. */
  cancelKey?: boolean;
  /** Target app shown after `→` in the inserted state. */
  via?: string;
  /** A tag with a warning lamp after the label. `inserted`: why the text went in without AI polish
   *  (docs/dictation.md §3.6), absent when the polish ran or none was asked for. `error`: the
   *  take's recording is kept and can be recognised again (§26). */
  note?: string;
  /** `inserted` / `error` (docs/dictation.md §28): the result card's buttons, in order, after its
   *  sentence. */
  actions?: readonly PillAction[];
  /** The card in a word or two, for the capsule. */
  title?: string;
  /** The text the card is about, over its sentence. */
  body?: string;
  /** The question an answer belongs to (docs/dictation.md §39.3), or the text a translation was made
   *  from (§39.11): the label is the answer, which may be formatted, or the translation as it is. */
  question?: string;
  /** §28: what the card's last button did (`已复制`), said in place of `note`. */
  feedback?: string;
  /** §28: the card's 关闭 (×). */
  onDismiss?: () => void;
  /** `inserted` / `error` (docs/dictation.md §36): a home take's answer card in place of the
   *  label; `error` is an answer Home Assistant did not carry out. */
  answer?: PillAnswer;
  /** The card stands without the capsule: it belongs to no take. */
  alone?: boolean;
  onCopy?: () => void;
  onStop?: () => void;
  onCancel?: () => void;
  /** A link of an answer was pressed: a web address, for the system's browser. */
  onLink?: (url: string) => void;
  /** The box could not be drawn, so the capsule stands without it: what was thrown, for the log. */
  onError?: (message: string) => void;
  className?: string;
}

function perState(key: "label" | "caption"): Readonly<Record<PillState, string>> {
  const text = (state: PillState) => zhT.t(`ui.pill.${key}.${state}`);
  return {
    armed: text("armed"),
    listening: text("listening"),
    locked: text("locked"),
    processing: text("processing"),
    inserted: text("inserted"),
    error: text("error"),
    "cancel-armed": text("cancel-armed"),
    blocked: text("blocked"),
  };
}

/** Default label of each state in the default locale (zh-CN); `Pill` itself reads `useT()`. */
export const PILL_DEFAULT_LABEL: Readonly<Record<PillState, string>> = perState("label");

/** Spec-sheet captions in the default locale; `pillCaption` localizes them. */
export const PILL_CAPTIONS: Readonly<Record<PillState, string>> = perState("caption");

export function pillCaption(state: PillState, t: TFunction): string {
  return t(`ui.pill.caption.${state}`);
}

const QUIET = new LevelHistory();

/** The pill: what the voice is doing in a capsule that stays where it is, and what is said, asked
 *  or offered in a box next to it (`split`), in one panel (`panel`), or only where there is
 *  something to decide (`minimal`). Never focusable: it must not steal the target window. */
export function Pill(props: PillProps) {
  const {
    state,
    look = defaultOverlayStyle(),
    theme = "light",
    grows = "up",
    kind = "dictation",
    polishing = false,
    alone = false,
    className,
  } = props;
  const size = PILL_METRICS[look.size];
  const listening = listens(state);
  // Whether a take was seen running: its waveform goes on into what became of it.
  const running = listening || state === "processing";
  const [taken, setTaken] = useState(running);
  if (taken !== running && (running || state === "armed" || state === "blocked")) setTaken(running);
  const trail = useRef<WaveTrail>({});
  const card =
    (state === "inserted" || state === "error") &&
    (props.answer !== undefined || props.actions !== undefined || props.onDismiss !== undefined);
  const outcome = card ? props.answer?.outcome : undefined;
  const joined = look.layout === "panel" || alone;
  const box = card ? (
    <CardBox {...props} size={size} headed={joined} />
  ) : (
    <TakeBox {...props} look={look} size={size} />
  );
  const boxed = card || takeHasBox(state, look, props);
  const tone: PillTone | undefined =
    state === "error" || outcome === "partial"
      ? "warn"
      : outcome === "asking"
        ? "ask"
        : state === "cancel-armed" || state === "blocked"
          ? "danger"
          : state === "inserted" && !card
            ? "ok"
            : state === "processing" && polishing
              ? "polish"
              : undefined;
  const hues =
    tone === undefined
      ? takeHues(look, kind, theme)
      : tone === "ok"
        ? doneHues(theme)
        : toneHues(tone);
  const plain = (
    <Capsule
      {...props}
      look={look}
      theme={theme}
      kind={kind}
      size={size}
      wide={joined && boxed}
      trail={trail}
      taken={taken}
    />
  );
  // A card in a panel says in its first row what the capsule says next to a box.
  const headed = joined && card;
  const capsule = headed ? null : plain;
  const strip = !card && boxed && !takeHasText(state, look, props);
  const boxStyle: CSSProperties = {
    fontSize: size.small,
    lineHeight: 1.5,
    ...(joined || !strip
      ? { width: size.box, borderRadius: size.radius }
      : { maxWidth: size.box, borderRadius: size.radius - 7 }),
  };
  // Whatever happens to the box, the capsule ends the take or closes the card.
  const boxPart = boxed && (
    <ErrorBoundary
      fallback={headed ? plain : null}
      onError={props.onError}
      resetKey={`${state} ${card}`}>
      <div
        className={cx(
          "relative flex min-w-0 flex-col",
          strip && !joined ? "gap-1.5 px-[15px] py-2" : "gap-1.5 px-5 py-3",
          !joined && `shadow-pill ${surfaceClass(look, true)}`,
          !joined && !strip && "max-w-full",
        )}
        style={joined ? undefined : boxStyle}
        data-pill-surface={joined ? undefined : ""}
        data-testid="pill-box">
        {box}
      </div>
    </ErrorBoundary>
  );
  return (
    <div
      role="status"
      aria-live="polite"
      data-state={state}
      data-layout={look.layout}
      data-size={look.size}
      data-tone={tone ?? "take"}
      tabIndex={-1}
      style={{ ...hues, "--type-scale": size.scale, gap: joined ? 0 : PILL_GAP } as CSSProperties}
      // A window made narrower by a larger text size of the system is narrower than the pill's own
      // widths: everything stays inside it, and the text gives way before the buttons do.
      className={cx(
        "flex max-w-[min(464px,100%)] flex-col items-center text-pill-fg select-none",
        look.surface === "ink" ? "pill-ink-tokens" : "pill-tokens",
        className,
      )}>
      {joined && boxed ? (
        <div
          className={cx("flex max-w-full flex-col shadow-pill", surfaceClass(look))}
          style={boxStyle}
          data-pill-surface=""
          data-testid="pill-panel">
          {grows === "up" && boxPart}
          {capsule}
          {grows === "down" && boxPart}
        </div>
      ) : (
        <>
          {grows === "up" && boxPart}
          {capsule}
          {grows === "down" && boxPart}
        </>
      )}
    </div>
  );
}

type Sized = PillProps & { size: PillMetrics };

const listens = (state: PillState): boolean => state === "listening" || state === "locked";

/** Whether the box shows recognised text now. */
function takeHasText(state: PillState, look: OverlayStyle, props: PillProps): boolean {
  if (look.layout === "minimal" || look.text === "off") return false;
  if (listens(state)) return state === "listening" && props.live !== undefined;
  return (textAfter(state, props) ?? "").length > 0;
}

/** The text there is once the recording is over. */
function textAfter(
  state: PillState,
  { preview, result }: Pick<PillProps, "preview" | "result">,
): string | undefined {
  if (state === "processing") return result ?? preview;
  return state === "inserted" ? result : undefined;
}

/** Whether a take has a box: always while it runs, but for the capsule alone, which has one only for
 *  what must be read now; then as long as the text that went in is shown. */
function takeHasBox(state: PillState, look: OverlayStyle, props: PillProps): boolean {
  if (!listens(state) && state !== "processing") return takeHasText(state, look, props);
  if (look.layout !== "minimal") return true;
  return state === "listening" && (hasText(props.notice) || (props.stopKey ?? []).length > 0);
}

const hasText = (text: string | undefined): text is string => text !== undefined && text.length > 0;

/** What a take has to say: what it is and where it goes, its clock, and the words so far; of one that
 *  is over, its text alone. */
function TakeBox({
  state,
  look,
  size,
  tag,
  target,
  language,
  source,
  mode,
  scene,
  label,
  readout,
  waiting = false,
  progress,
  live,
  preview,
  result,
  final = false,
  notice,
  stopKey = [],
  cancelKey = true,
}: Sized & { look: OverlayStyle }) {
  const t = useT();
  const listening = listens(state);
  const bare = look.layout === "minimal";
  const text = look.text === "off" ? "full" : look.text;
  const max = text === "line" ? LIVE_CAPTION_MAX_CHARS : LIVE_TEXT_MAX_CHARS;
  const worded = takeHasText(state, look, { state, live, preview, result });
  const after = textAfter(state, { preview, result }) ?? "";
  const over = state === "inserted";
  const warned = state === "listening" && hasText(notice) ? notice : undefined;
  const hint = state === "listening" && live === undefined && stopKey.length > 0;
  const previewed =
    worded && listening && warned === undefined ? (live?.tag ?? t("ui.pill.livePreview")) : "";
  const about = (
    <Dotted>
      {listening && hasText(source) && <SourceTag name={source} />}
      {mode !== "" && <ModeTag>{mode ?? t("ui.pill.local")}</ModeTag>}
      {hasText(scene) && <SceneTag name={scene} />}
      {previewed !== "" && (
        <span className="shrink-0" data-testid="pill-live-tag">
          <DottedText text={previewed} />
        </span>
      )}
    </Dotted>
  );
  const settled = worded && !listening && result !== undefined && (
    <ResultTag>{t(over || final ? "ui.pill.finalText" : "ui.pill.recognised")}</ResultTag>
  );
  return (
    <>
      {over && settled !== false && (
        // The line the clock and the step had, as high as the take's tag made it: the text keeps
        // its place.
        <span
          className={cx("flex min-w-0", hasText(tag) && "py-0.5")}
          aria-hidden
          data-testid="pill-head">
          {settled}
        </span>
      )}
      {!bare && !over && (
        <span className="flex min-w-0 items-baseline gap-2" data-testid="pill-head">
          {hasText(tag) && <KindTag label={tag} />}
          {/* What does not fit beside the rest goes to a second row; the clock keeps its place. */}
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-1">
            {!listening && (
              <span className="shrink-0 font-medium text-(--pill-ink)">
                {label ?? t("ui.pill.label.processing")}
              </span>
            )}
            {listening && language !== undefined && <LanguageChip {...language} />}
            {listening && hasText(target) && (
              <span className="max-w-[15em] min-w-0 truncate text-pill-muted" title={target}>
                {target}
              </span>
            )}
            {about}
            {settled}
          </span>
          <span className="flex shrink-0 items-center gap-2 pl-2 text-pill-muted" aria-live="off">
            {listening ? (
              <>
                <span className="tabular-nums">{waiting ? "00:00" : (readout ?? "00:00")}</span>
                <SegmentCount text={progress} />
              </>
            ) : (
              // The current step's time; nothing when the caller has none to give.
              readout !== undefined && (
                <span className="tabular-nums" data-testid="pill-stage-time">
                  {readout}
                </span>
              )
            )}
          </span>
        </span>
      )}
      {worded && listening && live !== undefined && (
        <LiveWords live={live} size={size} text={text} max={max} />
      )}
      {worded && !listening && (
        <span
          className={cx("block min-w-0", result === undefined && "text-pill-muted")}
          // The pill is a live region, read as a whole: this text was read with the step before.
          aria-hidden={over || undefined}
          data-testid={result === undefined ? "pill-preview" : "pill-result"}>
          <Words size={size} text={text} clipped={clipTail(after, max) !== after}>
            {/* The take's own text lights up as it comes, also where it reads as the preview did. */}
            <span
              key={result === undefined ? "preview" : result}
              className={cx(
                result !== undefined &&
                  "rounded-[0.3em] box-decoration-clone motion-safe:[animation:vt-settled_900ms_ease-out]",
              )}>
              {clipTail(after, max)}
            </span>
          </Words>
        </span>
      )}
      {warned !== undefined && (
        <span className="flex min-w-0">
          <NoteTag text={warned} testId="pill-live-notice" />
        </span>
      )}
      {hint && <KeyHint stop={stopKey} cancelKey={cancelKey} />}
    </>
  );
}

/** The language a translation goes into. */
function LanguageChip({ label, hint, onNext }: NonNullable<PillProps["language"]>) {
  const look =
    "inline-flex shrink-0 items-center gap-1 rounded-tag bg-(--pill-soft) px-2 py-0.5 font-medium text-(--pill-ink)";
  if (onNext === undefined) {
    return (
      <span className={look} data-testid="pill-language">
        {label}
      </span>
    );
  }
  return (
    <button
      type="button"
      className={cx(look, "hover:brightness-[0.97]")}
      title={hint}
      onClick={onNext}
      data-testid="pill-language">
      {label}
      <Icon name="refresh" size={11} strokeWidth={2.2} />
    </button>
  );
}

/** A result card (docs/dictation.md §28), an answer (§36, §39.3) or a notice that belongs to no take
 *  (§35): the text it is about, what happened, and what to do about it. */
function CardBox({
  state,
  kind = "dictation",
  size,
  headed,
  tag,
  title,
  label,
  body,
  question,
  target,
  language,
  answer,
  note,
  feedback,
  actions = [],
  onDismiss,
  onLink = () => undefined,
}: Sized & { headed: boolean }) {
  const t = useT();
  const text = label ?? t(`ui.pill.label.${state}`);
  const failed = state === "error";
  const sentence = (
    <span
      className={cx("min-w-0", failed && "text-(--pill-ink)", body === undefined && "text-pill-fg")}
      style={body === undefined ? { fontSize: size.text - 1 } : undefined}
      title={text}
      data-testid="pill-card-text">
      {text}
    </span>
  );
  const foot = (first?: ReactNode) => (
    <CardFoot note={note} feedback={feedback} actions={actions}>
      {first}
    </CardFoot>
  );
  // Last in the card, as next to a box, and drawn at its corner.
  const close = headed && onDismiss && (
    <span className="absolute top-2.5 right-3 flex">
      <CloseButton size={size.button - 6} onDismiss={onDismiss} />
    </span>
  );
  const head = headed && (
    <span
      className={cx("flex min-w-0 items-center gap-2", onDismiss && "pr-6")}
      data-testid="pill-head">
      <CardMark mark={markOf(state, answer?.outcome)} kind={kind} size={size} />
      {hasText(tag) && <KindTag label={tag} />}
      <span className="min-w-0 flex-1 font-medium" style={{ fontSize: size.text - 1.5 }}>
        {title ?? (failed ? t("ui.pill.unfinished") : t("ui.pill.finished"))}
      </span>
    </span>
  );
  const kindTag = !headed && hasText(tag) && <KindTag label={tag} />;
  if (answer !== undefined) {
    return (
      <>
        {head}
        {kindTag && <span className="flex">{kindTag}</span>}
        <AnswerRows answer={answer} size={size} />
        {close}
      </>
    );
  }
  if (question !== undefined) {
    return (
      <>
        {head}
        <span className="flex min-w-0 items-center gap-2">
          {kindTag}
          <span
            className="min-w-0 truncate text-pill-muted"
            title={question}
            data-testid="pill-question">
            {question}
          </span>
          {language !== undefined && (
            <span className="ml-auto flex shrink-0">
              <LanguageChip {...language} />
            </span>
          )}
        </span>
        <ScrollText size={size} testId="pill-card-text">
          {kind === "translate_selection" ? text : <RichText text={text} onLink={onLink} />}
        </ScrollText>
        <span className="mt-1 border-t border-line pt-2">
          {foot(
            hasText(target) && (
              <span className="min-w-0 truncate text-pill-muted" title={target}>
                {target}
              </span>
            ),
          )}
        </span>
        {close}
      </>
    );
  }
  return (
    <>
      {head}
      {(kindTag || body === undefined) && (
        <span className="flex min-w-0 items-start gap-2">
          {kindTag}
          {body === undefined && sentence}
        </span>
      )}
      {body !== undefined && (
        <ScrollText size={size} testId="pill-card-body">
          {body}
        </ScrollText>
      )}
      {(body !== undefined || actions.length > 0 || hasText(note) || hasText(feedback)) &&
        foot(body !== undefined && sentence)}
      {close}
    </>
  );
}

/** Done, in part or not at all, or waiting for the user's answer. */
type Mark = "check" | "alert" | "ask";

function markOf(state: PillState, outcome: HomeOutcome | undefined): Mark {
  if (state === "error" || outcome === "partial") return "alert";
  return outcome === "asking" ? "ask" : "check";
}

/** What became of the take, as a mark. */
function CardMark({ mark, kind, size }: { mark: Mark; kind: PillKind; size: PillMetrics }) {
  return mark === "check" ? (
    <CheckMark size={size.button - 10} answers={kind === "ask"} />
  ) : (
    <Icon
      name={mark === "ask" ? FUNCTION_ICONS.ask : "alert"}
      size={size.icon}
      className="shrink-0 text-(--pill-icon)"
      strokeWidth={2}
    />
  );
}

/** In the green of what went well; an answer's in a question's own colour. */
function CheckMark({ size, answers }: { size: number; answers: boolean }) {
  return (
    <span
      className={cx(
        "flex shrink-0 items-center justify-center rounded-full",
        answers ? "bg-fn-ask-soft text-fn-ask-icon" : "bg-fn-ok-soft text-fn-ok-icon",
      )}
      style={{ width: size, height: size }}>
      <Icon name="check" size={Math.round(size * 0.62)} strokeWidth={2.6} />
    </span>
  );
}

/** A line that runs out towards the capsule's edge, on either side of what became of the take. */
function Fade({ to }: { to: "left" | "right" }) {
  return (
    <span
      className={cx(
        "h-[1.5px] min-w-5 flex-1 rounded-full",
        to === "left"
          ? "bg-linear-to-l from-(--pill-hue) to-transparent"
          : "bg-linear-to-r from-(--pill-hue) to-transparent",
      )}
      aria-hidden
    />
  );
}

/** What a take's waveform does in a state after the recording; `undefined` while it still draws the
 *  voice, and where there is none. Only what is done ends in the check mark. */
function settledPhase(state: PillState, mark: Mark): SettledPhase | undefined {
  if (state === "processing") return "working";
  if (state === "inserted" && mark === "check") return "done";
  return state === "inserted" || state === "error" || state === "cancel-armed" ? "gone" : undefined;
}

/** The capsule: the take's icon, the voice, and the two buttons that end it; then what became of
 *  it. A running take's keeps one width, so nothing in it moves; a result takes the room its words
 *  need. The waveform goes through all of it, behind the rest: bars, a line, a check mark. */
function Capsule({
  state,
  look,
  theme,
  kind,
  size,
  wide,
  label,
  title,
  tag,
  readout,
  waiting = false,
  waitingText,
  locked = false,
  polishing = false,
  history,
  mode,
  scene,
  source,
  progress,
  keys,
  cancelKey = true,
  via,
  note,
  onDismiss,
  onCopy,
  onStop,
  onCancel,
  answer,
  actions,
  trail,
  taken,
}: Sized & {
  look: OverlayStyle;
  theme: ThemeId;
  kind: PillKind;
  wide: boolean;
  trail: RefObject<WaveTrail>;
  /** A take ran here, so there is a waveform that ends in the check mark. */
  taken: boolean;
}) {
  const t = useT();
  const slot = useRef<HTMLSpanElement>(null);
  const text = label ?? t(`ui.pill.label.${state}`);
  const running = listens(state) || state === "processing";
  const card =
    (state === "inserted" || state === "error") &&
    (answer !== undefined || actions !== undefined || onDismiss !== undefined);
  const mark = markOf(state, card ? answer?.outcome : undefined);
  const answers = card && kind === "ask";
  const settled = taken ? settledPhase(state, mark) : undefined;
  // What there is to add about a text that went in is read in full, on a second line if it must be.
  const noted = state === "inserted" && !card && hasText(note);
  const cancel = t(cancelKey ? "ui.pill.escCancelLabel" : "ui.pill.escCancel");
  const lead = (
    <Icon
      name={state === "processing" && polishing ? "sparkles" : FUNCTION_ICONS[PILL_ICON[kind]]}
      size={size.icon}
      className="shrink-0 text-(--pill-icon)"
      strokeWidth={2}
    />
  );
  const [waveWidth, waveHeight] = size.wave;
  // One canvas under all of it: the bars, the line and the mark are one picture that goes on.
  const surface = useRef<HTMLCanvasElement>(null);
  useSettledWave({
    surfaceRef: surface,
    trailRef: trail,
    phase: settled,
    slotRef: slot,
    wave: look.wave,
    mode: waveModeOf(kind),
    color: waveColorOf(look.color),
    theme,
    check: answers ? "ask" : "ok",
    polishing,
    width: wide ? undefined : waveWidth,
    height: waveHeight,
  });
  const check = (side: number) =>
    taken ? (
      // The waveform's line folds into the mark here.
      <span
        ref={slot}
        className="shrink-0"
        style={{ width: side, height: side }}
        data-testid="pill-check"
      />
    ) : (
      <CheckMark size={side} answers={answers} />
    );
  // What the box says is in the capsule's tooltip when there is no box.
  const about =
    look.layout === "minimal" && running
      ? [tag, waiting ? undefined : readout, progress, source, mode, scene]
          .filter(hasText)
          .join(" · ")
      : undefined;
  return (
    <div
      className={cx(
        "relative isolate flex max-w-full items-center whitespace-nowrap",
        !wide && `${noted ? "" : "rounded-pill"} shadow-pill ${surfaceClass(look)}`,
        running ? "shrink-0" : "gap-2.5",
        // What there is to read comes as the waveform goes from its place.
        settled === "done" && "pill-after-line",
        settled === "gone" && "pill-after-bars",
      )}
      style={{
        ...(noted
          ? { minHeight: size.height, borderRadius: size.height / 2 }
          : { height: size.height }),
        fontSize: size.text - 1.5,
        ...(wide
          ? { width: "100%" }
          : running
            ? { width: size.width }
            : state === "armed"
              ? {}
              : { minWidth: size.width }),
        paddingLeft: running ? size.start : 14,
        paddingRight: running || card ? size.end : 14,
      }}
      title={about}
      data-pill-surface={wide ? undefined : ""}
      data-testid="pill-capsule">
      {/* First: what draws on it finds it there. */}
      {(listens(state) || settled !== undefined) && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-0 -z-10"
          data-phase={settled}
          data-wave={look.wave}
          data-testid="pill-wave">
          <canvas ref={surface} className="absolute max-w-none" style={BLED} />
        </span>
      )}
      {listens(state) && (
        <>
          {locked || state === "locked" ? (
            <span
              role="img"
              aria-label={t("ui.pill.lockedHint")}
              title={t("ui.pill.lockedHint")}
              data-testid="pill-lock"
              className="flex shrink-0 items-center text-(--pill-icon)">
              <Icon name="lock" size={size.icon} strokeWidth={2} />
            </span>
          ) : (
            <span className="flex shrink-0" role="img" aria-label={tag ?? text}>
              {lead}
            </span>
          )}
          <span className="flex min-w-0 flex-1 items-center justify-center px-2">
            {waiting ? (
              <span
                className="min-w-0 truncate text-pill-muted"
                style={{ fontSize: size.small }}
                title={waitingText ?? t("ui.pill.waitingMic")}
                data-testid="pill-waiting">
                {waitingText ?? t("ui.pill.waitingMic")}
              </span>
            ) : (
              <LevelWave
                history={history ?? QUIET}
                wave={look.wave}
                mode={waveModeOf(kind)}
                color={waveColorOf(look.color)}
                theme={theme}
                active={history !== undefined}
                width={wide ? undefined : waveWidth}
                height={waveHeight}
                surfaceRef={surface}
                trailRef={trail}
              />
            )}
          </span>
          <span className="flex shrink-0 items-center gap-0.5">
            {onCancel && (
              <RoundButton
                icon="x"
                label={cancel}
                size={size.button - 8}
                quiet
                onClick={onCancel}
              />
            )}
            {onStop && (
              <RoundButton
                icon="check"
                label={t("ui.pill.stop")}
                size={size.button}
                onClick={onStop}
              />
            )}
          </span>
        </>
      )}
      {state === "processing" && (
        <>
          <span className="flex shrink-0">{lead}</span>
          <span ref={slot} className="min-w-0 flex-1 self-stretch" data-testid="pill-flow" />
          {onCancel && (
            <RoundButton icon="x" label={cancel} size={size.button - 6} quiet onClick={onCancel} />
          )}
        </>
      )}
      {state === "armed" && (
        // The resting pill is a short capsule of three dots; the hotkey lives in its tooltip and
        // accessible name.
        <span
          className="inline-flex items-center gap-1"
          role="img"
          aria-label={`${text} · ${keys ?? "Ctrl Alt Space"} · ${mode ?? t("ui.pill.local")}`}
          title={`${text} · ${keys ?? "Ctrl Alt Space"} · ${mode ?? t("ui.pill.local")}`}>
          <span className="h-1 w-1 rounded-full bg-pill-muted" />
          <span className="h-1 w-1 rounded-full bg-pill-muted" />
          <span className="h-1 w-1 rounded-full bg-pill-muted" />
        </span>
      )}
      {card && (
        <>
          {mark === "check" ? (
            check(size.button - 10)
          ) : (
            <CardMark mark={mark} kind={kind} size={size} />
          )}
          <span className="min-w-0 flex-1 truncate text-center font-medium">
            {title ?? t(state === "error" ? "ui.pill.unfinished" : "ui.pill.finished")}
          </span>
          {onDismiss ? (
            <CloseButton size={size.button} onDismiss={onDismiss} />
          ) : (
            <span style={{ width: size.icon - size.end }} aria-hidden />
          )}
        </>
      )}
      {state === "inserted" && !card && (
        <>
          {!noted && <Fade to="left" />}
          {check(size.button - 6)}
          {hasText(tag) && <KindTag label={tag} />}
          {noted ? (
            <span
              className="flex min-w-0 flex-1 flex-wrap items-center justify-center gap-x-2.5 gap-y-1 py-1.5 whitespace-normal"
              data-testid="pill-noted">
              <span className="min-w-0 font-medium">{text}</span>
              <NoteTag text={note} />
            </span>
          ) : (
            <span className="min-w-0 truncate font-medium" title={text}>
              {text}
            </span>
          )}
          {hasText(via) && <span className="shrink-0 text-pill-muted">→ {via}</span>}
          {hasText(readout) && (
            <span className="shrink-0 text-pill-muted" style={{ fontSize: size.small }}>
              {readout}
            </span>
          )}
          {!noted && <Fade to="right" />}
        </>
      )}
      {state === "error" && !card && (
        <>
          <Icon
            name="alert"
            size={size.icon}
            className="shrink-0 text-(--pill-icon)"
            strokeWidth={2}
          />
          {hasText(tag) && <KindTag label={tag} />}
          {/* A failure carries what the service said (docs/dictation.md §3.12): long ones are cut
              here and read in full in the tooltip and the history. */}
          <span
            className="min-w-0 flex-1 truncate text-center font-medium"
            title={text}
            data-testid="pill-error-text">
            {text}
          </span>
          {/* docs/dictation.md §26: the recording is kept, so the take can be recognised again. */}
          <NoteTag text={note} />
          {/* Only when there is something to copy: a silent take has no text to offer. */}
          {onCopy && (
            <Button size="sm" variant="soft" onClick={onCopy}>
              {t("ui.pill.copyText")}
            </Button>
          )}
        </>
      )}
      {state === "cancel-armed" && (
        <>
          <Icon name="x" size={size.icon - 2} className="shrink-0 text-(--pill-icon)" />
          {hasText(tag) && <KindTag label={tag} />}
          <span className="min-w-0 flex-1 truncate text-center font-medium" title={text}>
            {text}
          </span>
          {hasText(readout) && <span className="shrink-0 text-pill-muted">{readout}</span>}
        </>
      )}
      {state === "blocked" && (
        <>
          <span
            className="inline-block h-2 w-2 shrink-0 rounded-full border-[1.5px] border-(--pill-hue)"
            aria-hidden
          />
          <span className="min-w-0 truncate font-medium">{text}</span>
          <Keycaps keys={keys ?? "Ctrl Alt Space"} size="sm" />
        </>
      )}
    </div>
  );
}

export interface LiveCaptionProps {
  committed: string;
  tail: string;
  tier: "preview" | "final" | "failed";
  elapsed: string;
  engine: string;
  queueDepth?: number;
  levels?: readonly number[];
  className?: string;
}

/** 420×88 streaming caption replacing the pill when partial results are available. */
export function LiveCaption({
  committed,
  tail,
  tier,
  elapsed,
  engine,
  queueDepth = 0,
  levels = [],
  className,
}: LiveCaptionProps) {
  const t = useT();
  const empty = committed.length === 0 && tail.length === 0;
  return (
    <div
      role="status"
      aria-live="polite"
      data-tier={tier}
      className={cx(
        "flex w-[420px] flex-col gap-2 rounded-14 bg-pill-bg p-3.5 text-pill-fg hairline shadow-pill",
        className,
      )}>
      <div className="flex items-center gap-2">
        <Lamp tone={tier === "failed" ? "danger" : "accent"} />
        <span className="text-[13px] font-medium">
          {tier === "failed" ? t("ui.pill.caption_failed") : t("ui.pill.caption_listening")}
        </span>
        <span
          className={cx(
            "mono rounded-6 px-1.5 py-0.5 text-[10px]",
            tier === "final" ? "bg-accent-soft text-accent-text" : "bg-inset text-fg-subtle",
          )}>
          {tier === "final" ? t("ui.pill.tier.final") : t("ui.pill.tier.preview")}
        </span>
        <Waveform levels={levels} height={10} bars={16} className="ml-auto" />
        <span className="mono text-[11px] text-pill-muted">{elapsed}</span>
      </div>
      <p className="h-10 overflow-hidden text-[14px] leading-5">
        {empty ? (
          <span className="text-fg-subtle">……</span>
        ) : (
          <>
            <span className={tier === "failed" ? "text-fg-subtle" : "text-fg"}>{committed}</span>
            {tail.length > 0 && <span className="text-fg-subtle"> {tail}</span>}
          </>
        )}
      </p>
      <div className="mono flex items-center justify-between text-[10px] text-fg-subtle">
        <span>{engine}</span>
        {queueDepth > 0 && <span>{t("ui.pill.queued", { n: queueDepth })}</span>}
      </div>
    </div>
  );
}
