import {
  type PromptStats,
  type StarMoment,
  type WhatsNewBlock,
  type WhatsNewDue,
  type WhatsNewTarget,
  dueBlocks,
  enginesReported,
} from "@voltip/shared";
import { useBackend, useI18n, useLayerOpen, useNow, useUiState } from "@voltip/ui";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { isBackgroundRoute, useRouter } from "../app/router";
import { useShell } from "../app/shell-context";
import { StarDialog, StarToast } from "../features/prompts/StarPrompt";
import { STAR_TOAST_MOMENTS, openStarPage } from "../features/prompts/star";
import { WechatCard } from "../features/prompts/WechatCard";
import { useWhatsNewContent, whatsNewPlatform } from "../features/whats-new/content";
import { openReleasePage, whatsNewRoute } from "../features/whats-new/navigation";
import { WhatsNewDialog, whatsNewTitle } from "../features/whats-new/WhatsNewDialog";
import { PolishClosing } from "./PolishClosing";

/** The page is there first: what opens with it (a drawer its address names) has the window then. */
export const AFTER_PAGE_MS = 300;
/** A prompt counts as seen once it has been on screen this long, or once it is closed: right after
 *  an update the page may load once more (`ui_guard`), and what came up a moment before that went
 *  unseen. */
export const SHOWN_AFTER_MS = 3000;
/** The Star dialog and the official account's card wait until the app has run this long… */
export const UPTIME_MS = 60_000;
/** …and nobody has moved the pointer or pressed a key in the window for this long: the user opened
 *  it to do something, and that comes first. */
export const IDLE_MS = 8000;

type Prompt =
  | { kind: "polish" }
  | {
      kind: "whats_new";
      due: WhatsNewDue;
      blocks: WhatsNewBlock<string>[];
      earlier: boolean;
    }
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

/** The Star invitation that is a message in the corner, not a dialog. */
function isToast(prompt: Prompt | undefined): boolean {
  return prompt?.kind === "star" && STAR_TOAST_MOMENTS.includes(prompt.moment);
}

/** What waits for the user to be done with the window. */
function waitsForIdle(prompt: Prompt | undefined): boolean {
  return prompt?.kind === "wechat" || (prompt?.kind === "star" && !isToast(prompt));
}

/** The local day of `ms`: one automatic prompt a day. */
function localDay(ms: number): string {
  const day = new Date(ms);
  return `${day.getFullYear()}-${day.getMonth() + 1}-${day.getDate()}`;
}

const INPUTS = ["pointerdown", "pointermove", "keydown", "wheel"] as const;

/** Whether the app has run `UPTIME_MS` since this window's page started and nobody has used the
 *  window for `IDLE_MS` while it was in front (`front`); asked only while `enabled`. Out of sight
 *  the window is not left alone, it is not there: the time starts again when it comes to the front. */
function useIdle(enabled: boolean, front: boolean): boolean {
  const [started] = useState(() => Date.now());
  const last = useRef(started);
  const [idle, setIdle] = useState(false);
  const idleNow = useRef(false);
  const asked = enabled && front;
  // Into the tray and back, or away to another window and back: what was waited before is gone.
  const [wasFront, setWasFront] = useState(front);
  if (wasFront !== front) {
    setWasFront(front);
    setIdle(false);
  }
  useEffect(() => {
    if (front) last.current = Date.now();
  }, [front]);
  useEffect(() => {
    const used = () => {
      last.current = Date.now();
      if (!idleNow.current) return;
      idleNow.current = false;
      setIdle(false);
    };
    for (const type of INPUTS)
      window.addEventListener(type, used, { capture: true, passive: true });
    return () => {
      for (const type of INPUTS) window.removeEventListener(type, used, { capture: true });
    };
  }, []);
  useEffect(() => {
    if (!asked || idle) return undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const check = () => {
      const wait = Math.max(started + UPTIME_MS, last.current + IDLE_MS) - Date.now();
      if (wait > 0) {
        timer = setTimeout(check, wait);
        return;
      }
      idleNow.current = true;
      setIdle(true);
    };
    check();
    return () => {
      clearTimeout(timer);
    };
  }, [asked, idle, started]);
  return asked && idle;
}

const NOT_TEXT = new Set([
  "button",
  "checkbox",
  "radio",
  "range",
  "submit",
  "reset",
  "file",
  "color",
]);

/** Whether the focus is in something the user types into. */
function editing(): boolean {
  const field = document.activeElement;
  if (!(field instanceof HTMLElement)) return false;
  if (field.isContentEditable || field.tagName === "TEXTAREA" || field.tagName === "SELECT")
    return true;
  return field instanceof HTMLInputElement && !NOT_TEXT.has(field.type);
}

function useTyping(): boolean {
  const [typing, setTyping] = useState(editing);
  useEffect(() => {
    const follow = () => {
      setTyping(editing());
    };
    document.addEventListener("focusin", follow);
    document.addEventListener("focusout", follow);
    return () => {
      document.removeEventListener("focusin", follow);
      document.removeEventListener("focusout", follow);
    };
  }, []);
  return typing;
}

/**
 * What the main window shows by itself (docs/dictation.md §40), one at a time and in this order:
 * the closing of the built-in AI polish (§3.19), what's new after an update, the invitation to star
 * Voltip, the official account's card. The setup guide of a new install comes before all of them
 * (`useSetupGuide`). The core says what is due, one a day (`UiState.prompts`); this decides when the
 * moment suits one:
 *
 * - the window is in front of the user (`front`: shown, not minimized, focused);
 * - its page is not the setup guide, a dialog of its own (设置, 反馈, 新功能介绍) or the overlay's,
 *   and nothing else is open over it: no confirmation, the update dialog, the command menu, a menu
 *   or a drawer, nor a message;
 * - no take records or is worked on.
 *
 * What's new comes as soon as that holds. The Star message in the corner also waits for the focus to
 * leave a text field; the Star dialog and the account's card wait until the app has run a minute and
 * the window has been in front and left alone for eight seconds, counted again each time it comes to
 * the front. The account's card comes in a Chinese interface only.
 *
 * What the user opens while a dialog of these is there takes its place until it is closed again; a
 * take or a message that comes meanwhile leaves it. A prompt counts as shown when it is closed or has
 * been on screen `SHOWN_AFTER_MS` (`prompt_shown`), and then the day is taken here too, whatever the
 * core answers. What's new with nothing for this computer is marked as seen without showing it.
 */
export function AutoPrompts({
  front,
  starting = false,
}: {
  /** The window is in front of the user (`useWindowSeen`). */
  front: boolean;
  /** The window waits for the core to say whether the setup guide opens. */
  starting?: boolean;
}) {
  const { backend } = useBackend();
  const { route, navigate } = useRouter();
  const shell = useShell();
  const { t, locale } = useI18n();
  const layered = useLayerOpen();
  const now = useNow();
  const typing = useTyping();
  const content = useWhatsNewContent();
  const state = useUiState();
  const { engines, refine_closing: closing, dictation, settings, prompts, identity } = state;
  const [current, setCurrent] = useState<Prompt | undefined>(undefined);
  const [visible, setVisible] = useState(false);
  const [answered, setAnswered] = useState(false);
  const [took, setTook] = useState<string | undefined>(undefined);
  const recorded = useRef(false);

  const { phase } = dictation.phase;
  const running = phase === "listening" || phase === "processing";
  const polishDue = !answered && closing?.reminder === "dialog" && enginesReported(engines);
  const platform = whatsNewPlatform(identity?.platform);
  const whatsNew = prompts?.whats_new;
  const shown = useMemo(
    () => (whatsNew === undefined ? undefined : dueBlocks(content.manifests, whatsNew, platform)),
    [content.manifests, whatsNew, platform],
  );

  // A version with nothing for this computer is seen without being shown, and takes no day.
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

  let due: Prompt | undefined;
  if (polishDue) due = { kind: "polish" };
  else if (prompts !== undefined && took !== localDay(now * 1000)) {
    if (whatsNew !== undefined && shown !== undefined && shown.blocks.length > 0)
      due = { kind: "whats_new", due: whatsNew, ...shown };
    else if (prompts.star !== undefined && !prompts.star_opened)
      due = { kind: "star", moment: prompts.star, stats: prompts.stats };
    else if (prompts.wechat && !prompts.wechat_followed && locale.startsWith("zh"))
      due = { kind: "wechat" };
  }
  // Once shown, a prompt stays the one until it is closed, whatever the core says meanwhile.
  const next = current ?? due;
  if (current?.kind === "polish" && !polishDue) {
    setCurrent(undefined);
    setVisible(false);
  }

  const page =
    !starting &&
    isBackgroundRoute(route) &&
    !shell.updateOpen &&
    !shell.paletteOpen &&
    shell.pending === undefined &&
    settings.setup_guide_pending !== true;
  const toast = isToast(next);
  // The message in the corner lets the user go on; a dialog gives way to what they opened.
  if (visible && !page && !toast) setVisible(false);
  // Once it is there the window is its own, and a take or a message no longer matters.
  const quiet = front && !running && !layered && shell.toasts.toasts.length === 0;
  const idle = useIdle(next !== undefined && !visible && waitsForIdle(next), front);
  const suits = toast ? !typing : waitsForIdle(next) ? idle : true;
  // Which prompt may come now; another one starts the wait over.
  const clear = next !== undefined && !visible && page && quiet && suits ? keyOf(next) : undefined;
  const pinned = current !== undefined;
  const upcoming = useRef(next);
  useLayoutEffect(() => {
    upcoming.current = next;
  });
  useEffect(() => {
    if (clear === undefined) return undefined;
    const timer = setTimeout(() => {
      const prompt = upcoming.current;
      if (prompt === undefined) return;
      if (!pinned) recorded.current = false;
      setCurrent(prompt);
      setVisible(true);
    }, AFTER_PAGE_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [clear, pinned]);

  const record = useCallback(
    (prompt: Prompt) => {
      if (recorded.current || prompt.kind === "polish") return;
      recorded.current = true;
      setTook(localDay(Date.now()));
      const done =
        prompt.kind === "star"
          ? backend.invoke("prompt_shown", { kind: "star", moment: prompt.moment })
          : backend.invoke("prompt_shown", { kind: prompt.kind });
      done.catch(() => undefined);
    },
    [backend],
  );
  useEffect(() => {
    if (!visible || current === undefined) return undefined;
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
    void openStarPage(backend, shell).then((opened) => {
      if (opened) shell.toast({ message: t("prompts.star.thanks"), duration: 3000 });
    });
  };

  return (
    <>
      <PolishClosing
        open={visible && current?.kind === "polish"}
        onAnswered={() => {
          // It goes at once: not being saved only brings it back with the app's next start.
          setAnswered(true);
          setTook(localDay(Date.now()));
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
          onGoTo={(target: WhatsNewTarget) => {
            close();
            navigate(whatsNewRoute(target));
          }}
          onFullNotes={(version) => {
            openReleasePage(backend, shell, version);
          }}
        />
      )}
      {current?.kind === "star" &&
        (isToast(current) ? (
          visible && (
            <StarToast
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
        <WechatCard
          open={visible}
          mode="prompt"
          onClose={close}
          onFollowed={() => {
            close();
            backend.invoke("wechat_followed").catch(() => undefined);
            shell.toast({ message: t("prompts.wechat.thanks"), duration: 3000 });
          }}
        />
      )}
    </>
  );
}
