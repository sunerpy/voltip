// What 说话 shows by itself (docs/dictation.md §40), one at a time: the built-in AI polish's closing,
// what's new after an update, the Star invitation, the official account's sheet. The core says what
// is due; this waits for a moment that suits one and tells the core what was shown.
import { useIsFocused } from "@react-navigation/native";
import {
  type PromptStats,
  type StarMoment,
  type UiState,
  type WhatsNewBlock,
  type WhatsNewDue,
  dueBlocks,
  enginesReported,
  phoneTakeFinal,
} from "@voltip/shared";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { AppState } from "react-native";

import { useBackend, useUiState } from "../../backend/BackendProvider";
import { useI18n } from "../../backend/i18n";
import { useNow } from "../../backend/useNow";
import { useRootNavigation } from "../../routes";
import { useShell } from "../../shell";
import { useOccupied } from "../../ui/occupied";
import { PolishClosing } from "../PolishClosing";
import { PHONE_PLATFORM, useWhatsNewContent } from "../whats-new/content";
import { whatsNewGo } from "../whats-new/navigation";
import { WhatsNewDialog, whatsNewTitle } from "../whats-new/WhatsNewDialog";
import { STAR_CARD_MOMENTS, StarCard, StarDialog, openStarPage } from "./StarPrompt";
import { WechatSheet } from "./WechatSheet";

/** The page is there first. */
export const AFTER_PAGE_MS = 500;
/** A take that has just ended: what became of it is read first. */
export const AFTER_TAKE_MS = 2500;
/** A prompt counts as seen once it has been on screen this long, or once it is closed. */
export const SHOWN_AFTER_MS = 3000;

type Prompt =
  | { kind: "polish" }
  | { kind: "whats_new"; due: WhatsNewDue; blocks: WhatsNewBlock<string>[]; earlier: boolean }
  | { kind: "star"; moment: StarMoment; stats: PromptStats }
  | { kind: "wechat" };

function keyOf(prompt: Prompt): string {
  switch (prompt.kind) {
    case "whats_new":
      return `whats_new ${prompt.due.since} ${prompt.due.running}`;
    case "star":
      return `star ${prompt.moment}`;
    default:
      return prompt.kind;
  }
}

/** The local day of `ms`: one automatic prompt a day. */
function localDay(ms: number): string {
  const day = new Date(ms);
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
}

/** Whether the app is in front: Android pauses it under its own dialogs, such as the one that asks
 *  for the microphone. */
function useInFront(): boolean {
  const [front, setFront] = useState(true);
  useEffect(() => {
    const follow = (state: string | null | undefined) => {
      setFront(state !== "background" && state !== "inactive");
    };
    follow(AppState.currentState);
    const subscription = AppState.addEventListener("change", follow);
    return () => {
      subscription.remove();
    };
  }, []);
  return front;
}

/** A take records or is worked on, here (the floating bubble's too) or on a computer. */
function takeRuns({ dictation, phone_take: sent }: UiState): boolean {
  const { phase } = dictation.phase;
  return (
    phase === "listening" ||
    phase === "processing" ||
    (sent !== undefined && !phoneTakeFinal(sent.state))
  );
}

/** No computer is paired and nothing was recognised here: the history and the built-in services'
 *  meter are empty. */
function unused({ devices, history_total, usage }: UiState): boolean {
  return (
    devices.length === 0 &&
    history_total === 0 &&
    usage.days.every((day) => day.asr_seconds === 0 && day.refine === 0)
  );
}

/** The first-run page, to someone new: what the closing of the built-in polish goes by. */
function untouched(state: UiState): boolean {
  return enginesReported(state.engines) && unused(state);
}

/** Someone new, for what's new, the Star and the account: no successful take counted either
 *  (`UiState.prompts`). The count is what tells a phone with its own recognition service and the
 *  history off, which has nothing in either; the history and the meter tell an update from a version
 *  without the count. */
function newcomer(state: UiState): boolean {
  return state.prompts !== undefined && state.prompts.stats.takes === 0 && unused(state);
}

/** `onReturn` each time the app comes to the front again after it was in the background. */
function useReturns(onReturn: () => void) {
  useEffect(() => {
    let away = AppState.currentState === "background";
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "background") away = true;
      else if (state === "active" && away) {
        away = false;
        onReturn();
      }
    });
    return () => {
      subscription.remove();
    };
  }, [onReturn]);
}

/**
 * What 说话 shows by itself (docs/dictation.md §40), one at a time and in this order: the closing
 * of the built-in AI polish (§3.19), what's new after an update, the invitation to star Voltip, the
 * official account's sheet. The core says what is due, one a day (`UiState.prompts`); this decides
 * when the moment suits one:
 *
 * - 说话 is what the user sees and the app is in front;
 * - nothing is open over the page (a sheet, a full-screen editor, a confirmation, a finger on the
 *   talk button: `useOccupied`);
 * - no take records or is worked on, here, in the floating bubble or on a computer;
 * - this is not somebody's first visit. For the polish's closing that visit lasts as long as 说话
 *   stays open, however far it has come; for the others it ends when the app comes back from the
 *   background, and someone new is whoever the phone has no sign of use from (`newcomer`).
 *
 * It comes `AFTER_PAGE_MS` after the page appeared, `AFTER_TAKE_MS` after a take. The account's
 * sheet comes in a Chinese interface only. Once a prompt is there a take that starts leaves it, and
 * so does leaving the app; another page opened over 说话 takes its place until the user is back. A
 * prompt counts as shown when it is closed or has been on screen `SHOWN_AFTER_MS` (`prompt_shown`),
 * and then the day is taken here too, whatever the core answers. What's new with nothing for the
 * phone is marked as seen without showing it.
 */
export function AutoPrompts() {
  const { backend } = useBackend();
  const { t, locale } = useI18n();
  const shell = useShell();
  const navigation = useRootNavigation();
  const content = useWhatsNewContent();
  const state = useUiState();
  const { engines, refine_closing: closing, prompts } = state;
  const focused = useIsFocused();
  const front = useInFront();
  const occupied = useOccupied();
  const now = useNow();
  const running = takeRuns(state);
  const [took, setTook] = useState(false);
  if (running && !took) setTook(true);
  // What a new user does first ends the first-run page, not the first visit.
  const [firstVisit, setFirstVisit] = useState(false);
  const fresh = untouched(state);
  if (fresh && !firstVisit && (running || !focused)) setFirstVisit(true);
  // The other prompts' first visit, which leaving the app ends.
  const [firstSession, setFirstSession] = useState(false);
  const isNew = newcomer(state);
  if (isNew && !firstSession && (running || !focused)) setFirstSession(true);
  useReturns(
    useCallback(() => {
      setFirstSession(false);
    }, []),
  );
  const [answered, setAnswered] = useState(false);
  const [current, setCurrent] = useState<Prompt | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const [dayTaken, setDayTaken] = useState<string | undefined>(undefined);
  const recorded = useRef(false);

  const polishDue = !answered && closing?.reminder === "dialog" && enginesReported(engines);
  const whatsNew = prompts?.whats_new;
  const shown = useMemo(
    () =>
      whatsNew === undefined ? undefined : dueBlocks(content.manifests, whatsNew, PHONE_PLATFORM),
    [content.manifests, whatsNew],
  );

  // A version with nothing for the phone is seen without being shown, and takes no day.
  const silent =
    whatsNew !== undefined && shown?.blocks.length === 0
      ? `${whatsNew.since} ${whatsNew.running}`
      : undefined;
  const silenced = useRef<string | undefined>(undefined);
  useEffect(() => {
    if (silent === undefined || silenced.current === silent) return;
    silenced.current = silent;
    backend.invoke("prompt_shown", { kind: "whats_new", silent: true }).catch(() => undefined);
  }, [silent, backend]);

  // Each kind waits for its own first visit to end; the polish's closing comes first once it may.
  const polishWaits = fresh || firstVisit;
  const othersWait = isNew || firstSession;
  let due: Prompt | undefined;
  if (polishDue && !polishWaits) due = { kind: "polish" };
  else if (prompts !== undefined && !othersWait && dayTaken !== localDay(now * 1000)) {
    if (whatsNew !== undefined && shown !== undefined && shown.blocks.length > 0)
      due = { kind: "whats_new", due: whatsNew, ...shown };
    else if (prompts.star !== undefined && !prompts.star_opened)
      due = { kind: "star", moment: prompts.star, stats: prompts.stats };
    else if (prompts.wechat && !prompts.wechat_followed && locale.startsWith("zh"))
      due = { kind: "wechat" };
  }
  // Once shown, a prompt stays the one until it is closed, whatever the core says meanwhile; the
  // polish's sheet goes once it is no longer asked for.
  const next = current ?? due;
  if (current?.kind === "polish" && !polishDue) {
    setCurrent(undefined);
    setVisible(false);
  }
  // Another page over 说话 takes the prompt's place until the user is back.
  if (visible && !focused) setVisible(false);
  const waits = next?.kind === "polish" ? polishWaits : othersWait;
  const clear =
    next !== undefined && !visible && focused && front && !occupied && !running && !waits
      ? keyOf(next)
      : undefined;
  const pinned = current !== undefined;
  const upcoming = useRef(next);
  useLayoutEffect(() => {
    upcoming.current = next;
  });
  useEffect(() => {
    if (clear === undefined) return;
    const timer = setTimeout(
      () => {
        const prompt = upcoming.current;
        if (prompt === undefined) return;
        if (!pinned) recorded.current = false;
        setCurrent(prompt);
        setVisible(true);
      },
      took ? AFTER_TAKE_MS : AFTER_PAGE_MS,
    );
    return () => {
      clearTimeout(timer);
    };
  }, [clear, took, pinned]);

  const record = useCallback(
    (prompt: Prompt) => {
      if (recorded.current || prompt.kind === "polish") return;
      recorded.current = true;
      setDayTaken(localDay(Date.now()));
      const done =
        prompt.kind === "star"
          ? backend.invoke("prompt_shown", { kind: "star", moment: prompt.moment })
          : backend.invoke("prompt_shown", { kind: prompt.kind });
      done.catch(() => undefined);
    },
    [backend],
  );
  useEffect(() => {
    if (!visible || current === undefined) return;
    const prompt = current;
    const timer = setTimeout(() => {
      record(prompt);
    }, SHOWN_AFTER_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [visible, current, record]);

  const close = useCallback(() => {
    if (current !== undefined) record(current);
    setCurrent(undefined);
    setVisible(false);
  }, [current, record]);

  const openStar = () => {
    close();
    void openStarPage(backend, shell, t).then((opened) => {
      if (opened) shell.toast(t("prompts.star.thanks"));
    });
  };

  return (
    <>
      <PolishClosing
        open={visible && current?.kind === "polish"}
        onAnswered={() => {
          // It goes at once: not being saved only brings it back with the app's next start.
          setAnswered(true);
          setDayTaken(localDay(Date.now()));
          setCurrent(undefined);
          setVisible(false);
          backend.invoke("refine_reminder", { reminder: "reminded" }).catch(() => undefined);
        }}
      />
      {current?.kind === "whats_new" && (
        <WhatsNewDialog
          open={visible}
          automatic
          blocks={current.blocks}
          earlier={current.earlier}
          title={whatsNewTitle(current.blocks, { automatic: true, since: current.due.since }, t)}
          onClose={close}
          onGoTo={(target) => {
            close();
            whatsNewGo(navigation, target);
          }}
          onFullNotes={(version) => backend.releasePageOpen(version)}
        />
      )}
      {current?.kind === "star" &&
        (STAR_CARD_MOMENTS.includes(current.moment) ? (
          visible && (
            <StarCard
              moment={current.moment}
              stats={current.stats}
              onOpen={openStar}
              onLater={close}
            />
          )
        ) : (
          <StarDialog
            open={visible}
            moment={current.moment}
            stats={current.stats}
            onOpen={openStar}
            onLater={close}
          />
        ))}
      {current?.kind === "wechat" && (
        <WechatSheet
          open={visible}
          onClose={close}
          onFollowed={() => {
            close();
            backend.invoke("wechat_followed").catch(() => undefined);
            shell.toast(t("prompts.wechat.thanks"));
          }}
        />
      )}
    </>
  );
}
