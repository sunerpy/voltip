import {
  type Backend,
  OVERLAY_HEIGHT,
  OVERLAY_MAX_HEIGHT,
  OVERLAY_WIDTH,
  type OverlayArea,
  type OverlayExtent,
  type OverlayPlacement,
  type OverlayPosition,
  type OverlaySize,
  overlayExtentSchema,
} from "@voltip/shared";
import { PILL_METRICS } from "@voltip/ui";
import { isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  type RefObject,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** The shell tells the pill's page the height of its window and the side it grew on, when that is
 *  not what the page was answered (`voltip_desktop_lib::overlay::OVERLAY_EXTENT_EVENT`). */
export const OVERLAY_EXTENT_EVENT = "voltip://overlay-extent";

/** What a window with a box under or over the capsule is at least: room for four lines of text, so
 *  that a take's words do not make it grow line by line (docs/dictation.md §39.10). */
export const BOXED_HEIGHT = 280;
/** Room for the shadow at the end the window grows to. */
const SPARE = 12;
/** The least a scrolling text keeps in a window that has no more room, in px. */
const LEAST_TEXT = 48;
/** How long a pill waits for its window's height before it shows as it is, in ms. */
const LONGEST_WAIT = 300;

export interface ExtentSource {
  available: () => boolean;
  listen: (handler: (payload: unknown) => void) => Promise<() => void>;
}

const tauriSource: ExtentSource = {
  available: () => isTauri(),
  listen: (handler) => listen<unknown>(OVERLAY_EXTENT_EVENT, (e) => handler(e.payload)),
};

export interface PillExtentView {
  /** On the element the pill is the only child of. */
  frame: RefObject<HTMLDivElement | null>;
  /** The side of the capsule the box has its room on. */
  grows: OverlayExtent["grows"];
  /** Between the capsule and the edge of the window it stays at, in px. */
  edge: number;
  /** The window has only the capsule's height yet: a box in it would be cut. */
  short: boolean;
}

/** The parts of the page that take clicks, in whole device pixels around them. */
function areasIn(frame: HTMLElement): OverlayArea[] {
  const ratio = window.devicePixelRatio;
  return [...frame.querySelectorAll("[data-pill-surface]")].map((surface) => {
    const { left, top, right, bottom } = surface.getBoundingClientRect();
    const [x, y] = [Math.floor(left * ratio), Math.floor(top * ratio)];
    return { x, y, width: Math.ceil(right * ratio) - x, height: Math.ceil(bottom * ratio) - y };
  });
}

/** How many of the window's pixels one of the page's takes. More than one with a larger text size in
 *  the Windows settings: WebView2 makes everything on the page larger by it, and the window, whose
 *  width the shell sets, is then fewer of the page's pixels wide. */
function windowPixels(source: ExtentSource): number {
  if (!source.available() || window.innerWidth <= 0) return 1;
  return Math.max(1, OVERLAY_WIDTH / window.innerWidth);
}

/** Whether the page has the height its window was given. The shell's word comes before the window's
 *  new size does; a pixel or two go in the rounding of a scale. */
function hasHeight(source: ExtentSource, extent: OverlayExtent): boolean {
  return !source.available() || window.innerHeight * windowPixels(source) + 2 >= extent.height;
}

/** Keeps the pill's window as tall as what it shows, and tells the shell which parts of it are the
 *  pill, so that everything around them stays with the application behind it (docs/dictation.md
 *  §39.10). The window grows on one side of the capsule, which stays where it is; within one take it
 *  only grows. While it is hidden it already has the height the next take needs, so a take starts
 *  with its box in place. A take that comes sooner is painted once the page has that height: what
 *  was drawn for a lower window is seen at the top of the taller one, away from the capsule's
 *  place, until it is drawn again. */
export function usePillExtent(
  backend: Backend,
  {
    placement,
    position,
    size,
    boxed,
  }: {
    placement: OverlayPlacement;
    /** Where the user dragged the pill. */
    position: OverlayPosition | undefined;
    size: OverlaySize;
    /** A take in this look has a box. */
    boxed: boolean;
  },
  source: ExtentSource = tauriSource,
): PillExtentView {
  const frame = useRef<HTMLDivElement>(null);
  const [told, setTold] = useState<OverlayExtent>({
    height: OVERLAY_HEIGHT,
    grows: placement === "top" ? "down" : "up",
  });
  const unit = windowPixels(source);
  const edge = Math.max(0, OVERLAY_HEIGHT / 2 / unit - PILL_METRICS[size].height / 2);
  const place = JSON.stringify([placement, position]);
  // What the shell was asked for last, the areas it was told, where the pill went then, and whether
  // it has answered.
  const asked = useRef<
    { height: number; areas: string; place: string; answered: boolean } | undefined
  >(undefined);
  // The pill in the window was painted, or how long it still waits.
  const painted = useRef(false);
  const wait = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const hear = (extent: OverlayExtent): void => {
    // A pill that waits is looked at again, also when the answer is what the page knew.
    const waits = wait.current !== undefined;
    setTold((now) =>
      !waits && now.height === extent.height && now.grows === extent.grows ? now : extent,
    );
  };

  /** Paints the first pill of a show only in a page that has its window's height, or after
   *  `LONGEST_WAIT`. One that was painted stays, however its window changes. */
  const reveal = useEffectEvent((extent: OverlayExtent) => {
    const host = frame.current;
    if (!host) return;
    const show = (): void => {
      clearTimeout(wait.current);
      wait.current = undefined;
      host.style.visibility = "";
    };
    if (host.firstElementChild === null) {
      painted.current = false;
      show();
      return;
    }
    if (painted.current) return;
    const request = asked.current;
    const grows = request !== undefined && !request.answered && request.height > extent.height;
    if (!grows && hasHeight(source, extent)) {
      painted.current = true;
      show();
      return;
    }
    host.style.visibility = "hidden";
    wait.current ??= setTimeout(() => {
      painted.current = true;
      show();
    }, LONGEST_WAIT);
  });

  /** Measures what is shown, gives a scrolling text the room there is, and asks for a window that
   *  has it all. */
  const fit = useEffectEvent((extent: OverlayExtent) => {
    const host = frame.current;
    const pill = host?.firstElementChild;
    // What is measured is in the page's pixels, what is asked for in the window's.
    const scale = windowPixels(source);
    const boxHeight = BOXED_HEIGHT * scale;
    let height = Math.max(boxed ? boxHeight : OVERLAY_HEIGHT, asked.current?.height ?? 0);
    let areas: OverlayArea[] | undefined;
    if (host && pill instanceof HTMLElement) {
      const text = pill.querySelector<HTMLElement>("[data-pill-scroll]");
      const rest = pill.offsetHeight - (text?.clientHeight ?? 0) + edge + SPARE;
      height = Math.max(height, Math.ceil((rest + (text?.scrollHeight ?? 0)) * scale));
      const room = Math.max(LEAST_TEXT, Math.floor(extent.height / scale - rest));
      if (text !== null) host.style.setProperty("--pill-body", `${room}px`);
      if (pill.querySelector('[data-testid="pill-box"]') !== null)
        height = Math.max(height, boxHeight);
      areas = areasIn(host);
    }
    height = Math.min(OVERLAY_MAX_HEIGHT, height);
    const key = JSON.stringify(areas ?? []);
    // A page that shows nothing has no areas to correct, but its window goes where the next take
    // will be; one that shows a pill goes there with the take's next step.
    if (
      asked.current?.height === height &&
      (areas === undefined ? asked.current.place === place : asked.current.areas === key)
    )
      return;
    const request = { height, areas: key, place, answered: false };
    asked.current = request;
    const answer = (has: OverlayExtent): void => {
      request.answered = true;
      hear(has);
    };
    backend.overlayResize(height, areas).then(answer, () => {
      // A shell without this window: what is shown has the page it is on.
      answer({ height, grows: extent.grows });
    });
  });

  // After every render, before it is painted: what is shown is what decides, and the shell is told
  // only what changed.
  useLayoutEffect(() => {
    fit(told);
    reveal(told);
  });
  useEffect(
    () => () => {
      clearTimeout(wait.current);
    },
    [],
  );

  const refit = useEffectEvent(() => {
    fit(told);
    reveal(told);
  });
  // The window got its new size, or text in the pill took another line without a render here.
  const watcher = useRef<ResizeObserver | undefined>(undefined);
  const watched = useRef<Element | null>(null);
  useEffect(() => {
    window.addEventListener("resize", refit);
    watcher.current = typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(refit);
    return () => {
      window.removeEventListener("resize", refit);
      watcher.current?.disconnect();
      watcher.current = undefined;
      watched.current = null;
    };
  }, []);
  useEffect(() => {
    const pill = frame.current?.firstElementChild ?? null;
    if (watched.current === pill) return;
    watcher.current?.disconnect();
    watched.current = pill;
    if (pill !== null) watcher.current?.observe(pill);
  });

  const changed = useEffectEvent((extent: OverlayExtent) => {
    // Hidden, the window went back to the capsule's height: the next take starts anew, also one that
    // the page heard of first.
    if (extent.height < (asked.current?.height ?? 0)) {
      asked.current = undefined;
      if (extent.height <= OVERLAY_HEIGHT) painted.current = false;
    }
    hear(extent);
    fit(extent);
  });
  useEffect(() => {
    if (!source.available()) return undefined;
    let alive = true;
    let stop: (() => void) | undefined;
    source
      .listen((payload) => {
        const extent = overlayExtentSchema.safeParse(payload);
        if (alive && extent.success) changed(extent.data);
      })
      .then(
        (unlisten) => {
          if (alive) stop = unlisten;
          else unlisten();
        },
        () => undefined,
      );
    return () => {
      alive = false;
      try {
        stop?.();
      } catch {
        // As in `useOverlayWindowState`: the listener dies with the page.
      }
    };
  }, [source]);

  return { frame, grows: told.grows, edge, short: told.height <= OVERLAY_HEIGHT };
}
