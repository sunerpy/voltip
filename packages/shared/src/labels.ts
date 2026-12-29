// Human-readable labels (R-UI-5): toolbar readouts and tables show aliases; model ids stay
// secondary mono text. Everything here is pure; the words come from the i18n dictionaries and every
// helper takes the locale last, defaulting to Simplified Chinese so callers without a provider (and
// the existing tests) keep their wording.
import { profileProblem } from "./dictionary-profiles";
import { outputLanguageShortName } from "./engine-drafts";
import { HOME_FAILURE_CORE_TEXT, type HomeOutcome, homeAnswerOutcome } from "./home";
import { type Locale, DEFAULT_LOCALE, type MessageKey, createTranslator, translate } from "./i18n";
import { intlTag } from "./i18n/runtime";
import { HOME_FAILURES, MAX_SYNC_PEERS, isBuiltinPreset } from "./schema";
import { isDarkTheme, isGlassTheme } from "./themes";
import type {
  HomeAnswer,
  HomeTarget,
  MirrorView,
  Activation,
  BuiltinPreset,
  BuiltinScene,
  ConnectionState,
  CustomPreset,
  DeviceConnection,
  DictationPhase,
  HistoryEntry,
  RefineFailure,
  DictationStatus,
  FailureReason,
  HistoryOutcome,
  LiveSource,
  LiveText,
  ModelTier,
  OutputMode,
  PairingState,
  Platform,
  PresetId,
  PresetRef,
  ProcessingStage,
  ProviderId,
  RecordingSource,
  RelayStatus,
  SecretState,
  SegmentProgress,
  SwitchRefusal,
  SystemAudio,
  TakeKind,
  ThemeId,
  UiEvent,
  Via,
} from "./schema";

export const THEME_NAMES: Readonly<Record<ThemeId, string>> = {
  glass: "澄空",
  glass_dark: "夜空",
  dawn: "晨曦",
  dusk: "暮霞",
  mint: "青岚",
  deepsea: "深海",
  light: "明亮",
  dark: "暗黑",
  warm: "暖纸",
  graphite: "石墨",
};

export function themeName(theme: ThemeId, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `theme.name.${theme}`);
}

/** 「浅色 · 玻璃」: what a theme is, beside its name. */
export function themeSubtitle(theme: ThemeId, locale: Locale = DEFAULT_LOCALE): string {
  const scheme = translate(locale, isDarkTheme(theme) ? "theme.kind.dark" : "theme.kind.light");
  return `${scheme} · ${translate(locale, isGlassTheme(theme) ? "theme.kind.glass" : "theme.kind.opaque")}`;
}

export const PLATFORM_LABELS: Readonly<Record<Platform, string>> = {
  windows: "Windows",
  macos: "macOS",
  linux: "Linux",
  android: "Android",
  ios: "iOS",
  other: "其他",
};

export function platformLabel(platform: Platform, locale: Locale = DEFAULT_LOCALE): string {
  return platform === "other" ? translate(locale, "platform.other") : PLATFORM_LABELS[platform];
}

export type Tone = "ok" | "danger" | "warn" | "accent" | "neutral" | "idle";

export interface Labelled {
  text: string;
  tone: Tone;
}

export function connectionLabel(
  connection: DeviceConnection,
  locale: Locale = DEFAULT_LOCALE,
): Labelled {
  const t = (key: MessageKey) => translate(locale, key);
  switch (connection.state) {
    case "online":
      return { text: t("connection.online"), tone: "ok" };
    case "connecting":
      return { text: t("connection.connecting"), tone: "accent" };
    case "offline":
      return { text: t("connection.offline"), tone: "idle" };
    case "identity_changed":
      return { text: t("connection.identityChanged"), tone: "danger" };
  }
}

function connectionStateText(state: ConnectionState, locale: Locale): string {
  return translate(locale, `relay.${state}`);
}

/** Toolbar readout for the relay link, e.g. `Relay ● 已连接` or `重连中 · 第 3 次`. */
/** This build is below the relay's minimum version (docs/pairing.md 「最低版本」): the version the
 *  relay names (absent when it named none), or `undefined` while that is not the case. Only an
 *  update helps, so the apps say so instead of 「重连中」. */
export function relayTooOld(relay: RelayStatus): { min_version?: string } | undefined {
  const failure = relay.last_failure;
  if (relay.state === "connected" || failure?.kind !== "too_old") return undefined;
  return failure.min_version === undefined ? {} : { min_version: failure.min_version };
}

export function relayLabel(relay: RelayStatus, locale: Locale = DEFAULT_LOCALE): Labelled {
  const base = connectionStateText(relay.state, locale);
  if (relayTooOld(relay) !== undefined)
    return { text: translate(locale, "relay.tooOld"), tone: "warn" };
  switch (relay.state) {
    case "connected":
      return { text: base, tone: "ok" };
    case "connecting":
    case "authenticating":
      return { text: base, tone: "accent" };
    case "reconnecting":
      return {
        text:
          relay.attempts > 0
            ? translate(locale, "relay.attempt", { base, n: relay.attempts })
            : base,
        tone: "warn",
      };
    case "disconnected":
      return {
        text: relay.source === "none" ? translate(locale, "relay.unconfigured") : base,
        tone: "idle",
      };
    case "closed":
      return { text: base, tone: "danger" };
  }
}

const RELAY_CODES = new Set([
  "invalid_code",
  "session_expired",
  "session_full",
  "rate_limited",
  "invalid_channel",
  "channel_full",
  "unsupported_version",
  "not_joined",
]);

function isRelayCode(
  code: string,
): code is
  | "invalid_code"
  | "session_expired"
  | "session_full"
  | "rate_limited"
  | "invalid_channel"
  | "channel_full"
  | "unsupported_version"
  | "not_joined" {
  return RELAY_CODES.has(code);
}

export function failureLabel(reason: FailureReason, locale: Locale = DEFAULT_LOCALE): string {
  if (reason.kind === "relay") {
    return isRelayCode(reason.code)
      ? translate(locale, `failure.relayCode.${reason.code}`)
      : translate(locale, "failure.relayRejected", { code: reason.code });
  }
  return translate(locale, `failure.${reason.kind}`);
}

export function pairingStateLabel(state: PairingState, locale: Locale = DEFAULT_LOCALE): Labelled {
  switch (state.state) {
    case "idle":
      return { text: translate(locale, "pairingState.idle"), tone: "idle" };
    case "creating_session":
      return { text: translate(locale, "pairingState.creating_session"), tone: "accent" };
    case "waiting_for_peer":
      return { text: translate(locale, "pairingState.waiting_for_peer"), tone: "ok" };
    case "key_exchange":
      return { text: translate(locale, "pairingState.key_exchange"), tone: "accent" };
    case "awaiting_verification":
      return { text: translate(locale, "pairingState.awaiting_verification"), tone: "accent" };
    case "trusted":
      return { text: translate(locale, "pairingState.trusted"), tone: "ok" };
    case "expired":
      return { text: translate(locale, "pairingState.expired"), tone: "danger" };
    case "rejected":
      return { text: translate(locale, "pairingState.rejected"), tone: "danger" };
    case "failed":
      return {
        text: translate(locale, "pairingState.failed", {
          reason: failureLabel(state.reason, locale),
        }),
        tone: "danger",
      };
  }
}

/** `107` → `01:47`. */
export function formatRemaining(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  const mm = Math.floor(s / 60)
    .toString()
    .padStart(2, "0");
  const ss = (s % 60).toString().padStart(2, "0");
  return `${mm}:${ss}`;
}

/** `483921` or `483 921` → `483 921`. */
export function formatCode(code: string): string {
  const digits = code.replace(/\D/g, "").slice(0, 6);
  return digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits;
}

/** `A7:C4:19:8E · 3D:F2:61:09` → `A7C4 … 6109`. */
export function shortFingerprint(fingerprint: string): string {
  const hex = fingerprint.replace(/[^0-9A-Fa-f]/g, "").toUpperCase();
  if (hex.length < 8) return fingerprint;
  return `${hex.slice(0, 4)} … ${hex.slice(-4)}`;
}

/** `9f0c2b1e…` → `9f0c…d5e6`. */
export function shortKey(publicKey: string): string {
  return publicKey.length > 12 ? `${publicKey.slice(0, 4)}…${publicKey.slice(-4)}` : publicKey;
}

/** Relative time; `now` and `then` are unix seconds. */
export function relativeTime(
  then: number | undefined,
  now: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (then === undefined) return translate(locale, "time.never");
  const delta = Math.max(0, now - then);
  if (delta < 60) return translate(locale, "time.justNow");
  if (delta < 3600) return translate(locale, "time.minutesAgo", { n: Math.floor(delta / 60) });
  if (delta < 86_400) return translate(locale, "time.hoursAgo", { n: Math.floor(delta / 3600) });
  if (delta < 86_400 * 30)
    return translate(locale, "time.daysAgo", { n: Math.floor(delta / 86_400) });
  return formatDate(then);
}

/** `2026-09-12` in UTC to stay deterministic across machines. */
export function formatDate(unixSecs: number): string {
  const d = new Date(unixSecs * 1000);
  const y = d.getUTCFullYear();
  const m = (d.getUTCMonth() + 1).toString().padStart(2, "0");
  const day = d.getUTCDate().toString().padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** `1842` → `1,842`. */
export function formatCount(n: number): string {
  return n.toLocaleString("en-US");
}

/** A count for the statistics: `1,384`, and from ten thousand on in the language's own short form
 *  (`46万`, `460K`). */
export function compactCount(n: number, locale: Locale = DEFAULT_LOCALE): string {
  if (n < 10_000) return formatCount(n);
  return new Intl.NumberFormat(intlTag(locale), {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(n);
}

// ---------------------------------------------------------------------------------------------
// Dictation pipeline labels (docs/dictation.md): the phase line on the home page, the pill and
// the history list all read the same words.

/** What the AI model did with an entry (`history.llm`): it answered a question, translated what was
 *  said, or polished it, as it does for a voice edit too. */
export type LlmWork = "polish" | "translate" | "answer";

export function llmWork(kind: HistoryEntry["kind"] | undefined): LlmWork {
  if (kind === "ask") return "answer";
  return kind === "translate" || kind === "translate_selection" ? "translate" : "polish";
}

/** 「未润色 · 服务繁忙」: why a requested clean-up's text was not used (docs/dictation.md §3.6), as
 *  the history detail and the overlay say it, and 「未翻译」 or 「未回答」 for an entry of that `kind`.
 *  A text cut off at the output limit (§3.12) says in one sentence what became of it. */
export function notRefinedText(
  failure: RefineFailure,
  locale: Locale = DEFAULT_LOCALE,
  kind?: HistoryEntry["kind"],
): string {
  const work = llmWork(kind);
  if (failure === "truncated") return translate(locale, `history.llm.${work}.cut`);
  return translate(locale, `history.llm.${work}.noneBecause`, {
    reason: translate(locale, `dictation.refineFailure.${failure}`),
  });
}

/** The history detail's line of the AI model (docs/dictation.md §3.6): the one that wrote the text,
 *  or 「未润色」 (「未翻译」, 「未回答」) with the reason its text was not used. */
export function refineModelText(
  entry: Pick<HistoryEntry, "refined" | "refine_model" | "refine_failure"> &
    Partial<Pick<HistoryEntry, "kind">>,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (entry.refined) return entry.refine_model ?? "—";
  if (entry.refine_failure === undefined)
    return translate(locale, `history.llm.${llmWork(entry.kind)}.none`);
  return notRefinedText(entry.refine_failure, locale, entry.kind);
}

/** `paste` → `粘贴`, `clipboard` → `剪贴板`. */
export function viaLabel(via: Via, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `via.${via}`);
}

/** `12_345` → `00:12` (elapsed listening time); past an hour `3_723_000` → `1:02:03`
 *  (docs/dictation.md §22: a take may run for two hours). */
export function formatElapsed(ms: number): string {
  const secs = Math.floor(Math.max(0, ms) / 1000);
  if (secs < 3600) return formatRemaining(secs);
  const hours = Math.floor(secs / 3600);
  return `${hours}:${formatRemaining(secs % 3600)}`;
}

/** `1384` → `1,384 ms`; `undefined` → `—`. */
export function formatMs(ms: number | undefined): string {
  return ms === undefined ? "—" : `${formatCount(Math.round(ms))} ms`;
}

/** `6800` → `6.8 s`. */
export function formatSeconds(ms: number): string {
  return `${(Math.max(0, ms) / 1000).toFixed(1)} s`;
}

/** A span of time for the statistics, from seconds up to thousands of hours, as numbers and
 *  their units, largest first: seconds alone under a minute, no seconds from an hour on, and a
 *  part that is zero left out (`3 分 47 秒`, `1 小时`, `63 小时 12 分`). */
export function durationParts(
  ms: number,
  locale: Locale = DEFAULT_LOCALE,
): { value: string; unit: string }[] {
  const total = Math.round(Math.max(0, ms) / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const part = (value: number, unit: "hours" | "minutes" | "seconds") => ({
    value: formatCount(value),
    unit: translate(locale, `time.duration.${unit}`),
  });
  if (h > 0) return m > 0 ? [part(h, "hours"), part(m, "minutes")] : [part(h, "hours")];
  if (m > 0) return s > 0 ? [part(m, "minutes"), part(s, "seconds")] : [part(m, "minutes")];
  return [part(s, "seconds")];
}

/** [`durationParts`] as text: `21 秒`, `3 分 47 秒`, `63 小时 12 分` (`21 s`, `3 min 47 s`,
 *  `63 h 12 min`). */
export function formatDuration(ms: number, locale: Locale = DEFAULT_LOCALE): string {
  return durationParts(ms, locale)
    .map((p) => `${p.value} ${p.unit}`)
    .join(" ");
}

/** A take's length: `6.8 s` under a minute, `11 分` / `1 小时 2 分` from then on (docs/dictation.md
 *  §22: a take may run for two hours). */
export function formatTakeLength(ms: number, locale: Locale = DEFAULT_LOCALE): string {
  return ms < 60_000 ? formatSeconds(ms) : formatDuration(ms, locale);
}

type FailedPhase = Extract<DictationPhase, { phase: "failed" }>;

/** The reason line of a failed dictation: the localized failure `code` when the core sent one,
 *  otherwise (or for `unknown`) the core's own `message`. `selection` (voice edit, docs/dictation.md
 *  §19) carries the core's reason, without the `selection: ` prefix of the error text. */
export function dictationFailureText(phase: FailedPhase, locale: Locale = DEFAULT_LOCALE): string {
  return failureText(phase, "dictation", locale);
}

/** The name of a take's kind (`voltip_core::TakeKind`). */
export function takeKindLabel(kind: TakeKind, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `takeKind.${kind}`);
}

/** The core's own sentences for a translation and an answer that came to nothing
 *  (`dictation::engine`, docs/dictation.md §39.2, §39.3; keep them in step). */
const MODE_FAILURE_TEXTS = {
  没有得到译文: "dictation.translate.empty",
  "文字过长，内置服务无法翻译": "dictation.translate.tooLong",
  没有得到回答: "dictation.ask.empty",
} as const satisfies Record<string, MessageKey>;

/** Why a translation or an answer came to nothing: the core's own sentence in the interface's
 *  language, or what the service said. */
function modeFailureReason(message: string, locale: Locale): string {
  const key = (MODE_FAILURE_TEXTS as Record<string, MessageKey | undefined>)[message];
  return key === undefined ? serviceReasonText(message, locale) : translate(locale, key);
}

/** [`dictationFailureText`] for a take of any kind: a failed rewrite says the selection was left
 *  alone (docs/dictation.md §19.4), a question that it was not answered (§39.3). */
export function takeFailureText(
  status: { phase: FailedPhase; kind: TakeKind; source?: RecordingSource },
  locale: Locale = DEFAULT_LOCALE,
): string {
  return failureText(status.phase, status.kind, locale, status.source);
}

function failureText(
  phase: FailedPhase,
  kind: TakeKind,
  locale: Locale,
  source?: RecordingSource,
): string {
  const code = phase.code;
  if (code === undefined || code === "unknown") return phase.message;
  // docs/dictation.md §22: what failed to record is not always the microphone.
  if (code === "audio" && (source === "system" || source === "mixed"))
    return translate(locale, `dictation.audioFailure.${source}`);
  const prefix = `${code}: `;
  // §3.12: the reason carries what the service said (a recognition or rewrite refusal), after the
  // clients' own words in the interface's language.
  const message = phase.message.startsWith(prefix)
    ? phase.message.slice(prefix.length)
    : phase.message;
  if (kind === "ask" && code === "refine")
    return translate(locale, "dictation.ask.failed", {
      reason: modeFailureReason(message, locale),
    });
  if (kind === "ask" && code === "selection_too_long")
    return translate(locale, "dictation.ask.selectionTooLong");
  if (kind === "translate_selection" && code === "selection_too_long")
    return translate(locale, "dictation.translateSelection.selectionTooLong");
  if (kind === "translate_selection" && code === "edit_in_terminal")
    return translate(locale, "dictation.translateSelection.terminal");
  if (code === "translate")
    return translate(locale, "dictation.failureCode.translate", {
      reason: modeFailureReason(message, locale),
    });
  const reason =
    code === "asr" || code === "refine"
      ? serviceReasonText(message, locale, kind === "edit" && code === "refine")
      : code === "home"
        ? homeReasonText(message, locale)
        : message;
  if (kind === "edit" && code === "refine")
    return translate(locale, "dictation.edit.refineFailed", { reason });
  return translate(locale, `dictation.failureCode.${code}`, { reason });
}

/** A failed home take's reason (docs/dictation.md §36): the core words it `<HomeFailure::text>`,
 *  then `：<what the client saw>` when it has more to say; the kind reads in the interface's
 *  language, the client's words as they are. A sentence the interface does not know stays as the
 *  core sent it. */
export function homeReasonText(message: string, locale: Locale = DEFAULT_LOCALE): string {
  for (const failure of HOME_FAILURES) {
    const text = HOME_FAILURE_CORE_TEXT[failure];
    const reason = translate(locale, `dictation.homeFailure.${failure}`);
    if (message === text) return reason;
    if (message.startsWith(`${text}：`))
      return translate(locale, "dictation.homeTake.withDetail", {
        reason,
        detail: message.slice(text.length + 1),
      });
  }
  return message;
}

type AnsweredPhase = Extract<DictationPhase, { phase: "answered" }>;

/** How many names of each kind of target the answer card's second row lists (docs/dictation.md
 *  §36); the tooltip lists them all. */
export const HOME_CARD_NAMES = 3;

/** Home Assistant's sentence, or the card's own words in its place when it said none: done for an
 *  action, no answer for a question (or an answer of a kind the core does not know), not handled —
 *  with Home Assistant's code when it gave one — for an error. */
export function homeAnswerSpeech(answer: HomeAnswer, locale: Locale = DEFAULT_LOCALE): string {
  const speech = answer.speech?.trim() ?? "";
  if (speech.length > 0) return speech;
  switch (answer.kind.type) {
    case "action_done":
      return translate(locale, "dictation.homeTake.done");
    case "error":
      return answer.kind.code.length > 0
        ? translate(locale, "dictation.homeTake.notHandled", { code: answer.kind.code })
        : translate(locale, "dictation.homeTake.notHandledBare");
    case "query_answer":
    case "unknown":
      return translate(locale, "dictation.homeTake.noAnswer");
  }
}

/** The targets' names, joined; past `limit` the first `limit` and how many there are. */
function targetNames(
  targets: readonly HomeTarget[],
  locale: Locale,
  limit: number | undefined,
): string {
  const separator = translate(locale, "dictation.homeTake.separator");
  const names = targets.map((target) => target.name);
  if (limit === undefined || names.length <= limit) return names.join(separator);
  return translate(locale, "dictation.homeTake.more", {
    names: names.slice(0, limit).join(separator),
    n: names.length,
    more: names.length - limit,
  });
}

/** What the command acted on (`成功：客厅灯、灯带`) and what it could not (`未成功：卧室灯`), each left
 *  out when it has no names; at most `limit` names of each (`undefined`: all). */
function targetParts(
  answer: HomeAnswer,
  locale: Locale,
  limit: number | undefined,
): { done?: string; failed?: string } {
  const part = (key: "succeeded" | "notSucceeded", targets: readonly HomeTarget[]) =>
    targets.length === 0
      ? undefined
      : translate(locale, `dictation.homeTake.${key}`, {
          names: targetNames(targets, locale, limit),
        });
  const done = part("succeeded", answer.success);
  const failed = part("notSucceeded", answer.failed);
  return { ...(done === undefined ? {} : { done }), ...(failed === undefined ? {} : { failed }) };
}

/** Both parts on one line (`成功：客厅灯、灯带 · 未成功：卧室灯`), `undefined` when the command named
 *  nothing. */
export function homeAnswerTargets(
  answer: HomeAnswer,
  locale: Locale = DEFAULT_LOCALE,
  limit: number | undefined = HOME_CARD_NAMES,
): string | undefined {
  const { done, failed } = targetParts(answer, locale, limit);
  const parts = [done, failed].filter((part) => part !== undefined);
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** The answer card's second row, which the home page's phase line shows too: Home Assistant's
 *  sentence (or the card's words in its place), then what the command acted on. */
export function homeAnswerLine(answer: HomeAnswer, locale: Locale = DEFAULT_LOCALE): string {
  const targets = homeAnswerTargets(answer, locale);
  const speech = homeAnswerSpeech(answer, locale);
  return targets === undefined ? speech : `${speech} · ${targets}`;
}

/** A home take's answer card (docs/dictation.md §36): the command as it went to Home Assistant
 *  (row 1), Home Assistant's sentence and what it acted on (row 2), what it could not act on in a
 *  row of its own, the hint when Home Assistant asked something back, the tooltip with all of it in
 *  full — the transcript next to the command when the dictionary changed it, and every target — and
 *  how the command came out. */
export interface HomeAnswerCard {
  command: string;
  speech: string;
  targets?: string;
  failedTargets?: string;
  reply?: string;
  title: string;
  outcome: HomeOutcome;
}

/** `replyKey`: the shortcut that starts a home take, named in the hint (`homeKey`). */
export function homeAnswerCard(
  phase: AnsweredPhase,
  locale: Locale = DEFAULT_LOCALE,
  replyKey?: string,
): HomeAnswerCard {
  const { answer } = phase;
  const speech = homeAnswerSpeech(answer, locale);
  const { done: targets, failed: failedTargets } = targetParts(answer, locale, HOME_CARD_NAMES);
  const all = targetParts(answer, locale, undefined);
  const reply = !answer.continue_conversation
    ? undefined
    : replyKey === undefined
      ? translate(locale, "dictation.homeTake.reply")
      : translate(locale, "dictation.homeTake.replyKey", { key: replyKey });
  // The tooltip: one line each, every name.
  const title = [
    phase.raw_text === phase.text
      ? phase.text
      : translate(locale, "dictation.homeTake.heard", { raw: phase.raw_text, text: phase.text }),
    speech,
    ...[all.done, all.failed, reply].filter((line) => line !== undefined),
  ].join("\n");
  return {
    command: phase.text,
    speech,
    ...(targets === undefined ? {} : { targets }),
    ...(failedTargets === undefined ? {} : { failedTargets }),
    ...(reply === undefined ? {} : { reply }),
    title,
    outcome: homeAnswerOutcome(answer),
  };
}

/** One line for the current dictation phase; `now` (ms) drives the elapsed readout. */
export function dictationPhaseLabel(
  phase: DictationPhase,
  now: number,
  locale: Locale = DEFAULT_LOCALE,
): Labelled {
  return phaseLabel(phase, "dictation", now, locale);
}

/** [`dictationPhaseLabel`] for the core's status (`state.dictation`): a voice edit
 *  (docs/dictation.md §19, `kind: "edit"`) listens for an instruction, rewrites instead of
 *  polishing and reports the replaced text; a home take (§36, `kind: "home"`) listens for a
 *  command and ends with Home Assistant's answer, as the answer card's second row says it; a
 *  translation (§39.2) translates instead of polishing, and a question (§39.3) is answered or
 *  replaces the selection. */
export function takePhaseLabel(
  status: Pick<DictationStatus, "phase" | "kind" | "segments" | "source">,
  now: number,
  locale: Locale = DEFAULT_LOCALE,
): Labelled {
  return phaseLabel(status.phase, status.kind, now, locale, status.segments, status.source);
}

/** A long take's recognition while it records (`已识别 12 段`, docs/dictation.md §22). */
export function segmentsDoneLabel(
  segments: SegmentProgress,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, "dictation.segments.listening", { n: segments.done });
}

/** Why the computer's sound cannot be recorded here (docs/dictation.md §22); `undefined` when it can. */
export function systemAudioNote(
  systemAudio: SystemAudio,
  locale: Locale = DEFAULT_LOCALE,
): string | undefined {
  switch (systemAudio.state) {
    case "available":
      return undefined;
    case "macos_too_old":
      return translate(locale, "settings.microphone.unavailable.macos_too_old", {
        version: systemAudio.version,
      });
    case "no_sound_server":
    case "unsupported":
      return translate(locale, `settings.microphone.unavailable.${systemAudio.state}`);
  }
}

/** `mixed` → 麦克风 + 系统音频 / Microphone + system audio: what a take records (docs/dictation.md §22). */
export function recordingSourceLabel(
  source: RecordingSource,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, `recordingSource.name.${source}`);
}

const HOME_OUTCOME_TONE: Readonly<Record<HomeOutcome, Tone>> = {
  done: "ok",
  partial: "warn",
  asking: "accent",
  failed: "danger",
};

function phaseLabel(
  phase: DictationPhase,
  kind: TakeKind,
  now: number,
  locale: Locale,
  segments?: SegmentProgress,
  source?: RecordingSource,
): Labelled {
  // A question whose answer took the selection's place ends as a voice edit does, and so does the
  // translation of a selection.
  const edit = kind === "edit" || kind === "ask" || kind === "translate_selection";
  switch (phase.phase) {
    case "idle":
      return { text: translate(locale, "dictation.idle"), tone: "idle" };
    case "listening": {
      const line = translate(
        locale,
        kind === "home"
          ? "dictation.homeTake.listening"
          : kind === "dictation"
            ? "dictation.listening"
            : // Nothing is said for a selection's translation, so it never listens.
              `dictation.${kind === "translate_selection" ? "translate" : kind}.listening`,
        { elapsed: formatElapsed(now - phase.started_at) },
      );
      return {
        text: segments === undefined ? line : `${line} · ${segmentsDoneLabel(segments, locale)}`,
        tone: "accent",
      };
    }
    case "processing":
      return {
        text:
          kind !== "dictation" && kind !== "home" && phase.stage === "refining"
            ? translate(
                locale,
                `dictation.${kind === "translate_selection" ? "translate" : kind}.refining`,
              )
            : phase.stage === "transcribing" && segments !== undefined
              ? translate(locale, "dictation.segments.processing", {
                  done: segments.done,
                  total: segments.total,
                })
              : processingStageLabel(phase.stage, locale),
        tone: "accent",
      };
    case "done":
      if (edit)
        return {
          text: translate(
            locale,
            phase.via === "paste" ? "dictation.edit.donePaste" : "dictation.edit.doneClipboard",
            { n: phase.chars },
          ),
          tone: "ok",
        };
      return {
        text:
          translate(
            locale,
            phase.via === "paste" ? "dictation.donePaste" : "dictation.doneClipboard",
            {
              // §12, §14.3: after 边说边输入 typed sentences, only the rest was copied; the pill
              // counts it too (`doneChars`).
              n: phase.rest === undefined ? phase.chars : Array.from(phase.rest).length,
            },
          ) +
          (phase.refined
            ? translate(
                locale,
                kind === "translate" ? "dictation.translate.doneSuffix" : "dictation.refinedSuffix",
              )
            : phase.refine_failure !== undefined
              ? translate(locale, "dictation.notRefinedSuffix")
              : ""),
        tone: "ok",
      };
    case "answered":
      // docs/dictation.md §36: the answer card's second row.
      return {
        text: homeAnswerLine(phase.answer, locale),
        tone: HOME_OUTCOME_TONE[homeAnswerOutcome(phase.answer)],
      };
    case "replied":
      return {
        text: translate(
          locale,
          kind === "translate_selection"
            ? "dictation.translateSelection.replied"
            : phase.replacement
              ? "dictation.ask.rewritten"
              : "dictation.ask.replied",
        ),
        tone: "ok",
      };
    case "failed":
      return {
        text: translate(
          locale,
          phase.text === undefined ? "dictation.failed" : "dictation.notInserted",
          { reason: failureText(phase, kind, locale, source) },
        ),
        tone: "danger",
      };
    case "cancelled":
      return { text: translate(locale, "dictation.cancelled"), tone: "idle" };
  }
}

// ---- output modes and activation (docs/dictation.md §12–§13) ------------------------------

/** `whole_take` → 整段输出 / Whole take. */
export function outputModeLabel(mode: OutputMode, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `outputMode.name.${mode}`);
}

/** One sentence on what the mode does (the settings card body). */
export function outputModeDescription(mode: OutputMode, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `outputMode.description.${mode}`);
}

// ---- AI presets (docs/dictation.md §21) ----------------------------------------------------------

/** A preset's name: a built-in one in the interface's language, a custom one by its own name, and a
 *  custom one that was deleted since as 已删除的预设 (its takes use 校对). */
export function presetLabel(
  id: PresetId,
  presets: readonly CustomPreset[],
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (isBuiltinPreset(id)) return translate(locale, `presets.${id}.name`);
  return presets.find((p) => p.id === id)?.name ?? translate(locale, "presets.missing");
}

/** The preset a status or a history row names: a built-in one in the interface's language, a
 *  custom one by the name it had then. */
export function presetRefLabel(ref: PresetRef, locale: Locale = DEFAULT_LOCALE): string {
  return isBuiltinPreset(ref.id) ? translate(locale, `presets.${ref.id}.name`) : ref.name;
}

/** A scene's name (a `Scene` or a `SceneRef`): a built-in one in the interface's language
 *  (docs/dictation.md §18.10), the user's by its own name. */
export function sceneLabel(
  scene: { name: string; builtin?: BuiltinScene },
  locale: Locale = DEFAULT_LOCALE,
): string {
  return scene.builtin === undefined
    ? scene.name
    : translate(locale, `builtinScenes.${scene.builtin}.name`);
}

/** One sentence on what a built-in preset does. */
export function presetDescription(id: BuiltinPreset, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `presets.${id}.description`);
}

/** `hold` → 按住说话 / Hold to talk (the settings card title). */
export function activationLabel(activation: Activation, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `activation.name.${activation}`);
}

/** One sentence on how the mode drives a take (the settings card body). */
export function activationDescription(
  activation: Activation,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, `activation.description.${activation}`);
}

/** The home readiness chip: 按住说话 / 按一下开始 · 再按结束 / 按住说话 · 短按锁定. */
export function activationChip(activation: Activation, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `activation.chip.${activation}`);
}

/** The footer shortcut caption next to the chord: 按住听写 / 按一下听写 / 按住或按一下听写. */
export function activationShortcut(
  activation: Activation,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, `activation.shortcut.${activation}`);
}

/** The one-sentence how-to with the chord spelled out (`Ctrl Alt Space`), e.g. the empty states:
 *  `按住 Ctrl Alt Space 说一句，松开即写入` / `按一下 … 开始，再按一下结束` / `按住 … 说话，短按锁定`. */
export function activationHint(
  activation: Activation,
  hotkey: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, `activation.hint.${activation}`, {
    hotkey: hotkey.replaceAll("+", " "),
  });
}

// ---- live preview (docs/dictation.md §11) --------------------------------------------------

/** The CJK ranges `voltip_core::dictation::is_cjk` joins without a space. */
const CJK_CHAR =
  /[\u2E80-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3134F}]/u;

/** The marks `voltip_core::dictation::needs_space` reads through: the em dash, the curly quotes
 *  and the ellipsis take the script of the character in front of them (`他说“你好”` ends in CJK). */
const BORROWED_SCRIPT = /[\u2014\u2018-\u201F\u2026]/u;

/** What goes between two spoken pieces (`needs_space`, the core's one join rule for the preview
 *  and for what 边说边输入 types, docs/dictation.md §12): a space when both boundary characters are
 *  non-CJK and the left one is not already whitespace; nothing at a CJK boundary or next to an
 *  empty side. A closing quote, an ellipsis or a dash at the end of `left` counts as the character
 *  in front of it. */
export function liveTextGap(left: string, right: string): "" | " " {
  const chars = Array.from(left);
  const end = chars.at(-1);
  const first = Array.from(right)[0];
  if (end === undefined || first === undefined || /\s/.test(end)) return "";
  let last = end;
  for (let i = chars.length - 1; i >= 0; i--) {
    const c = chars[i];
    if (c !== undefined && !BORROWED_SCRIPT.test(c)) {
      last = c;
      break;
    }
  }
  return !CJK_CHAR.test(last) && !CJK_CHAR.test(first) ? " " : "";
}

/** Join spoken pieces the way `LiveText::preview()` does: trimmed, Latin neighbours separated by a
 *  space, CJK neighbours (including full-width punctuation) joined directly. */
export function joinLiveText(pieces: readonly string[]): string {
  let out = "";
  for (const raw of pieces) {
    const piece = raw.trim();
    if (piece.length === 0) continue;
    out += liveTextGap(out, piece) + piece;
  }
  return out;
}

/** `committed + current` as one string — what `Processing.preview` carries. */
export function livePreviewText(live: Pick<LiveText, "committed" | "current">): string {
  return joinLiveText([...live.committed.map((s) => s.text), live.current]);
}

/** The two tones of the pill's live caption: every committed sentence joined, and the current one. */
export function liveCaptionParts(live: Pick<LiveText, "committed" | "current">): {
  committed: string;
  current: string;
} {
  return {
    committed: joinLiveText(live.committed.map((s) => s.text)),
    current: live.current.trim(),
  };
}

/** Who recognises a take, as the pill says it (docs/dictation.md §11.10): the service's short name,
 *  or 本机. */
export function recognitionName(provider: ProviderId, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `ui.pill.sourceName.${provider}`);
}

/** The pill's preview tag (docs/dictation.md §11.10): `预览 豆包语音`, `预览 本机` — whose words they
 *  are, by the short name. Plain `预览` where the service that recognises (`recognition`), which the
 *  pill names already, writes them itself, and while the core does not say whose they are; empty
 *  where its words are the take's text (`streaming`), not a preview of it. Another one is named in
 *  every case: the pill names only the selected service beside it. */
export function livePreviewTag(
  live: Pick<LiveText, "source" | "provider"> & Partial<Pick<LiveText, "streaming">>,
  { recognition, locale = DEFAULT_LOCALE }: { recognition?: ProviderId; locale?: Locale } = {},
): string {
  const provider = live.provider ?? (live.source === "local" ? "local" : undefined);
  if (provider !== undefined && provider === recognition && live.streaming === true) return "";
  if (provider === undefined || provider === recognition)
    return translate(locale, "ui.pill.livePreview");
  return translate(locale, "ui.pill.livePreviewFrom", {
    source: recognitionName(provider, locale),
  });
}

/** Whose words the pill shows, as the 实时预览 status line names it (docs/dictation.md §11.10):
 *  the service's name, or 本地模型 — also for a model of this device standing in for the
 *  built-in service (§3.5). A core that names no provider gets the source's own name. */
export function previewSourceName(
  source: LiveSource,
  provider: ProviderId | undefined,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (source === "local" || provider === "local")
    return translate(locale, "engines.livePreview.localModel");
  if (provider !== undefined) return translate(locale, `engines.provider.${provider}`);
  return source === "cloud"
    ? translate(locale, "engines.provider.builtin")
    : translate(locale, "engines.ability.realtime");
}

// ---- local models (docs/dictation.md §10) --------------------------------------------------

/** Catalogue id → dictionary sub-key (`model.name.<key>` / `model.description.<key>`): the two
 *  GGUF ids carry a dot, which the dot-joined message paths cannot hold, so they map to `0_6b`. */
const MODEL_KEYS = {
  "qwen3-asr-0.6b": "qwen3-asr-0_6b",
  "qwen3-asr-1.7b": "qwen3-asr-1_7b",
  "sense-voice-small": "sense-voice-small",
  "paraformer-zh": "paraformer-zh",
  "zipformer-stream-zh-en": "zipformer-stream-zh-en",
  medasr: "medasr",
} as const;
export type ModelDictionaryKey = (typeof MODEL_KEYS)[keyof typeof MODEL_KEYS];

function isCatalogueId(id: string): id is keyof typeof MODEL_KEYS {
  return Object.hasOwn(MODEL_KEYS, id);
}

/** The dictionary key of a catalogue id, `undefined` for a model the dictionary does not know. */
export function modelDictionaryKey(id: string): ModelDictionaryKey | undefined {
  return isCatalogueId(id) ? MODEL_KEYS[id] : undefined;
}

/** A model's display name for the locale: the core sends the Chinese tier names (`均衡`), so
 *  under `zh-CN` the core's `name` is shown as is; in other locales the dictionary's name by id wins,
 *  falling back to the core's name for an id the dictionary does not know. */
export function modelDisplayName(
  id: string,
  name: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const key = modelDictionaryKey(id);
  if (locale === DEFAULT_LOCALE || key === undefined) return name;
  return translate(locale, `model.name.${key}`);
}

/** The product behind a model's tier (`Qwen3-ASR 0.6B`, `SenseVoice Small`): the secondary text of
 *  the 语音模型 menu. `fallback` (the core's name) for an id the dictionary does not know. */
export function modelFamilyName(
  id: string,
  fallback: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const key = modelDictionaryKey(id);
  return key === undefined ? fallback : translate(locale, `model.family.${key}`);
}

/** The core's own catalogue text, localised by id when the dictionary knows the model. */
export function modelDescription(
  id: string,
  description: string,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const key = modelDictionaryKey(id);
  return key === undefined ? description : translate(locale, `model.description.${key}`);
}

/** `balanced` → 均衡 / Balanced. */
export function modelTierLabel(tier: ModelTier, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `model.tier.${tier}`);
}

export function processingStageLabel(
  stage: ProcessingStage,
  locale: Locale = DEFAULT_LOCALE,
): string {
  return translate(locale, `dictation.stage.${stage}`);
}

/** A machine prefix the core and the shell put in front of a refusal (`scenes: `, `phone text: `,
 *  `history.keep: `, `openai.asr_url: `): it names the field for the log, not for a reader. */
const MACHINE_PREFIX = /^[a-z][a-z_]*(?:\.[a-z_]+)*(?: [a-z]+)?: /;

/** A core or shell message as the interface shows it: without its machine prefix
 *  (docs/frontend.md §8). */
export function coreMessageText(message: string, t = createTranslator(DEFAULT_LOCALE).t): string {
  const text = message.replace(MACHINE_PREFIX, "");
  return /^profile_[a-z_]+$/.test(text) ? profileProblem(text, t) : text;
}

/** Why the recording take could not become another kind (docs/dictation.md §39.4), as the pill says
 *  it: short, and with what happens to the take when that is not plain. */
export function switchRefusedText(reason: SwitchRefusal, locale: Locale = DEFAULT_LOCALE): string {
  return translate(locale, `dictation.switchRefused.${reason}`);
}

/** An `error` event as a toast says it: a refused switch in the interface's language, naming the
 *  page where a missing AI service is set up; every other message as the core worded it. */
export function errorEventText(
  event: Pick<Extract<UiEvent, { type: "error" }>, "message" | "switch_refused">,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const reason = event.switch_refused;
  if (reason === undefined) return coreMessageText(event.message, createTranslator(locale).t);
  return reason === "translate_unavailable" || reason === "ask_unavailable"
    ? translate(locale, `dictation.failureCode.${reason}`)
    : switchRefusedText(reason, locale);
}

type ServiceReasonKey =
  | "unauthorized"
  | "unverified"
  | "rateLimited"
  | "rateLimitedRetry"
  | "overloaded"
  | "server"
  | "network"
  | "timeout"
  | "badResponse"
  | "empty"
  | "truncated"
  | "quota"
  | "closed"
  | "service"
  | "config"
  | "audio";

/** The recognition and polish clients' own words (`crates/voltip-asr/src/error.rs`,
 *  `crates/voltip-refine/src/error.rs`, keep them in step): which phrase each opening is, the
 *  parameters of that phrase, and what the service said after it. */
const SERVICE_REASONS: readonly {
  pattern: RegExp;
  read: (m: RegExpExecArray) => {
    key: ServiceReasonKey;
    params?: Record<string, string>;
    said?: string;
  };
}[] = [
  {
    // The built-in service's gateway: this device has no valid ticket (docs/pairing.md 「设备票据」).
    pattern: /^(?:ASR|refine service) rejected the credentials: ticket_required$/,
    read: () => ({ key: "unverified" }),
  },
  {
    pattern: /^(?:ASR|refine service) rejected the credentials(?:: ([\s\S]*))?$/,
    read: (m) => ({ key: "unauthorized", said: m[1] }),
  },
  {
    pattern: /^(?:ASR|refine service) rate limited(?: \(retry after (\d+) ms\))?(?:: ([\s\S]*))?$/,
    read: (m) =>
      m[1] === undefined
        ? { key: "rateLimited", said: m[2] }
        : {
            key: "rateLimitedRetry",
            params: { s: String(Math.max(1, Math.ceil(Number(m[1]) / 1000))) },
            said: m[2],
          },
  },
  {
    pattern: /^refine service overloaded \(HTTP 503\)(?:: ([\s\S]*))?$/,
    read: (m) => ({ key: "overloaded", said: m[1] }),
  },
  {
    pattern: /^(?:ASR|refine) server error (\d{3})(?:: ([\s\S]*))?$/,
    read: (m) => ({ key: "server", params: { status: m[1] ?? "" }, said: m[2] }),
  },
  {
    pattern: /^(?:ASR|refine) network error: ([\s\S]*)$/,
    read: (m) => ({ key: "network", said: m[1] }),
  },
  { pattern: /^(?:ASR|refine) request timed out$/, read: () => ({ key: "timeout" }) },
  {
    pattern: /^(?:ASR|refine service) returned an unexpected response: ([\s\S]*)$/,
    read: (m) => ({ key: "badResponse", said: m[1] }),
  },
  { pattern: /^refine service returned an empty answer$/, read: () => ({ key: "empty" }) },
  {
    pattern: /^refine answer was cut off at the output limit$/,
    read: () => ({ key: "truncated" }),
  },
  {
    pattern: /^(?:ASR|refine) quota used up \(([^)]*)\): ([\s\S]*)$/,
    read: (m) => ({ key: "quota", params: { code: m[1] ?? "" }, said: m[2] }),
  },
  {
    // docs/dictation.md §3.19: the built-in service itself said that its clean-up has closed.
    pattern: /^refine service closed: ([\s\S]*)$/,
    read: (m) => ({ key: "closed", said: m[1] }),
  },
  {
    pattern: /^ASR service error (\S+): ([\s\S]*)$/,
    read: (m) => ({ key: "service", params: { code: m[1] ?? "" }, said: m[2] }),
  },
  {
    pattern: /^invalid (?:ASR|refine) configuration: ([\s\S]*)$/,
    read: (m) => ({ key: "config", said: m[1] }),
  },
  { pattern: /^ASR audio: ([\s\S]*)$/, read: (m) => ({ key: "audio", said: m[1] }) },
];

/** The core's own name for the kind of a refusal, before the client's words (`DictationError`'s
 *  `RateLimited`, `Overloaded`, `QuotaExhausted` and `RefineClosed`); the client's words name the
 *  kind again. */
const CORE_KIND_PREFIX = /^(?:请求过于频繁|服务繁忙|额度已用完|内置 AI 润色已关闭)：/;

/** Why a recognition or a polish request failed, as the interface shows it (docs/dictation.md
 *  §3.12): the clients' own English words (`ASR rejected the credentials`) in the interface's
 *  language, and after them what the service said, as it said it. Text in any other shape is shown
 *  as it came, without its machine prefix. */
export function serviceReasonText(
  reason: string,
  locale: Locale = DEFAULT_LOCALE,
  editing = false,
): string {
  const text = coreMessageText(reason);
  const words = text.replace(CORE_KIND_PREFIX, "");
  for (const { pattern, read } of SERVICE_REASONS) {
    const m = pattern.exec(words);
    if (m === null) continue;
    const { key, params, said } = read(m);
    if (editing && key === "truncated")
      return translate(locale, "dictation.edit.refineTruncatedReason");
    const label = translate(locale, `dictation.serviceReason.${key}`, params);
    return said === undefined || said.length === 0
      ? label
      : translate(locale, "dictation.serviceReason.said", { reason: label, said });
  }
  return text;
}

/** The system calls a shortcut backend goes through: implementation, never shown. */
const HOTKEY_SYSTEM_CALLS: ReadonlySet<string> = new Set(["RegisterHotKey", "Carbon"]);

/** The shell's shortcut backend (`global-shortcut · Windows · RegisterHotKey`) in the words a reader
 *  needs: the system and, on Linux, the session (`Windows`, `Linux · Wayland`), which decide what a
 *  shortcut can do. The library and the system call are implementation. Any other text (the browser
 *  preview's mock) is shown as it is. */
export function hotkeyMethodText(backend: string): string {
  const [library, ...rest] = backend.split(" · ");
  if (library !== "global-shortcut") return backend;
  const shown = rest.filter((part) => !HOTKEY_SYSTEM_CALLS.has(part));
  return shown.length > 0 ? shown.join(" · ") : backend;
}

export type PhoneTextView = "polished" | "raw" | "processed";

/** The badge of an entry that is no dictation; a dictation is the usual thing and has none. */
export function historyKindLabel(
  kind: TakeKind,
  locale: Locale = DEFAULT_LOCALE,
): string | undefined {
  if (kind === "dictation") return undefined;
  return kind === "edit" ? translate(locale, "history.edit.badge") : takeKindLabel(kind, locale);
}

/** The answer to a question was written over the selected text (docs/dictation.md §39.3). */
export function replacedSelection(entry: Pick<HistoryEntry, "kind" | "edit" | "outcome">): boolean {
  return (
    entry.kind === "ask" &&
    entry.edit !== undefined &&
    entry.outcome.kind === "inserted" &&
    entry.outcome.check !== "not_written"
  );
}

/** What an entry's two texts are called: a question and its answer, what was recognised or selected
 *  and its translation with the language it is in, the instruction and the text of a rewrite, or
 *  what was recognised and what became of it (docs/dictation.md §39.2, §39.3, §39.11). */
export function historyTextLabels(
  entry: Pick<HistoryEntry, "kind" | "refined" | "raw_text" | "text" | "output_language">,
  locale: Locale = DEFAULT_LOCALE,
): { raw: string; text: string } {
  const t = (key: MessageKey) => translate(locale, key);
  if (entry.kind === "edit")
    return { raw: t("history.edit.instruction"), text: t("history.edit.result") };
  if (entry.kind === "ask")
    return { raw: t("history.ask.question"), text: t("history.ask.answer") };
  if (entry.kind === "translate" || entry.kind === "translate_selection") {
    const raw = t(
      entry.kind === "translate" ? "history.view.recognised" : "history.translateSelection.source",
    );
    // Without a translation the text is what was recognised, corrected by the dictionary.
    if (!entry.refined) return { raw, text: raw };
    if (entry.output_language === undefined) return { raw, text: t("history.view.translated") };
    const language = outputLanguageShortName(entry.output_language, createTranslator(locale).t);
    return { raw, text: translate(locale, "history.view.translatedTo", { language }) };
  }
  const raw = t("history.view.raw");
  if (entry.refined) return { raw, text: t("history.view.polished") };
  return { raw, text: entry.raw_text === entry.text ? raw : t("history.view.inserted") };
}

/** Both phone apps copy and share the text currently displayed. An edit stores the
 *  instruction as raw text. A take sent to a computer returns only its result.
 *  A local dictation may have three versions even when automatic polish failed. */
export function phoneHistoryText(
  entry: HistoryEntry,
  processed: HistoryEntry["processed"],
  view: PhoneTextView,
  locale: Locale = DEFAULT_LOCALE,
) {
  const localDictation =
    entry.kind !== "edit" && entry.kind !== "home" && entry.origin === undefined;
  const original = !entry.refined && entry.raw_text === entry.text;
  const labels = historyTextLabels(entry, locale);
  const views: { value: PhoneTextView; label: string }[] = [
    { value: "polished", label: labels.text },
  ];
  if (localDictation && !original && entry.raw_text.trim())
    views.push({ value: "raw", label: labels.raw });
  if (localDictation && processed !== undefined)
    views.push({ value: "processed", label: translate(locale, "history.view.processed") });
  const shown = views.some((option) => option.value === view) ? view : "polished";
  const text =
    shown === "raw" ? entry.raw_text : shown === "processed" ? (processed?.text ?? "") : entry.text;
  return { views, shown, text };
}

/** History row outcome: `已写入`, `已复制到剪贴板`, `未写入 · <reason>`; a paste the field never
 *  received is `未写入` (docs/dictation.md §28). */
export function outcomeLabel(outcome: HistoryOutcome, locale: Locale = DEFAULT_LOCALE): Labelled {
  switch (outcome.kind) {
    case "inserted":
      if (outcome.check === "not_written") {
        return { text: translate(locale, "insertCheck.notWritten"), tone: "warn" };
      }
      return { text: translate(locale, "outcome.inserted"), tone: "ok" };
    case "clipboard":
      // The reason is explained under the entry (docs/dictation.md §4.2), never in the label.
      return { text: translate(locale, "outcome.clipboard"), tone: "warn" };
    case "failed":
      return {
        text: translate(locale, "outcome.failed", { reason: outcome.reason }),
        tone: "danger",
      };
    case "answered":
      return { text: translate(locale, "outcome.answered"), tone: "ok" };
  }
}

/** The outcome in an entry's details: the row's label with the way it went in (`已写入 · 粘贴`), and
 *  for a paste the insert check could not confirm (docs/dictation.md §28) `· 未确认是否写入` — it
 *  counts as inserted everywhere else. */
export function outcomeDetailText(
  outcome: HistoryOutcome,
  locale: Locale = DEFAULT_LOCALE,
): string {
  if (outcome.kind !== "inserted" || outcome.check === "not_written")
    return outcomeLabel(outcome, locale).text;
  const label = translate(locale, "outcome.insertedVia", { via: viaLabel(outcome.via, locale) });
  return outcome.check === "unconfirmed"
    ? `${label} · ${translate(locale, "insertCheck.unconfirmed")}`
    : label;
}

/** `{ set: true, source: "builtin" }` → `已内置`; user → `已设置`; none → `未设置`. */
export function secretStateLabel(state: SecretState, locale: Locale = DEFAULT_LOCALE): Labelled {
  if (!state.set) return { text: translate(locale, "secret.none"), tone: "danger" };
  return state.source === "user"
    ? { text: translate(locale, "secret.user"), tone: "ok" }
    : { text: translate(locale, "secret.builtin"), tone: "ok" };
}

/** `https://api.example.com/openai/v1` → `api.example.com`; a bare host or garbage is returned as is. */
export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url.replace(/^[a-z]+:\/\//i, "").split("/")[0] ?? url;
  }
}

/** Where a phone's copy of a computer stands (docs/dictation.md §20.8), as the 记录 tab, 设置 ›
 *  电脑 and the device cards word it. `now` is unix seconds. */
export function mirrorStateText(
  view: MirrorView,
  now: number,
  locale: Locale = DEFAULT_LOCALE,
): string {
  const n = formatCount(view.entries);
  const when =
    view.synced_at_ms === undefined
      ? undefined
      : relativeTime(Math.floor(view.synced_at_ms / 1000), now, locale);
  switch (view.state) {
    case "syncing":
      return translate(locale, "mirror.state.syncing", { n });
    case "up_to_date":
      return when === undefined
        ? translate(locale, "mirror.state.up_to_date_never", { n })
        : translate(locale, "mirror.state.up_to_date", { n, when });
    case "offline":
      return when === undefined
        ? translate(locale, "mirror.state.up_to_date_never", { n })
        : translate(locale, "mirror.state.offline", { n, when });
    case "revoked":
    case "needs_upgrade":
      return translate(locale, `mirror.state.${view.state}`);
    case "limit":
      return translate(locale, "mirror.state.limit", { max: MAX_SYNC_PEERS });
  }
}
