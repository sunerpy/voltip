import type { SVGProps } from "react";

const PATHS = {
  home: "M3 10.5 12 3l9 7.5V20a1 1 0 0 1-1 1h-5v-6H9v6H4a1 1 0 0 1-1-1z",
  history: "M3 12a9 9 0 1 0 3-6.7M3 4v5h5M12 7v5l3 2",
  book: "M4 4h11a3 3 0 0 1 3 3v13H7a3 3 0 0 0-3 3zM4 4v16M8 9h6",
  sparkles:
    "M12 3l1.8 4.7L18 9.5l-4.2 1.8L12 16l-1.8-4.7L6 9.5l4.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8zM5 15l.6 1.4L7 17l-1.4.6L5 19l-.6-1.4L3 17l1.4-.6z",
  /** Rules: three sliders. */
  sliders: "M21 5h-7M10 5H3M21 12h-9M8 12H3M21 19h-5M12 19H3M14 3v4M8 10v4M16 17v4",
  cpu: "M7 7h10v10H7zM10 10h4v4h-4zM9 2v3M15 2v3M9 19v3M15 19v3M2 9h3M2 15h3M19 9h3M19 15h3",
  terminal: "M4 6l6 6-6 6M12 18h8",
  phone: "M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2",
  settings:
    "M12 8.5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7zM19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1z",
  search: "M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14zM20 20l-4-4",
  copy: "M9 9h10v10H9zM5 15V5h10",
  // A clipboard with an arrow into it: paste into another window.
  paste: "M9 3h6v3H9zM9 4.5H6V21h12V4.5h-3M12 10v7M9 14l3 3 3-3",
  check: "M5 12l5 5L20 7",
  alert: "M12 3 2 21h20zM12 10v5M12 18h.01",
  mic: "M12 3a3 3 0 0 1 3 3v6a3 3 0 0 1-6 0V6a3 3 0 0 1 3-3zM6 11a6 6 0 0 0 12 0M12 17v4M9 21h6",
  lock: "M6 11h12v9H6zM9 11V7a3 3 0 0 1 6 0v4",
  user: "M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 21a8 8 0 0 1 16 0",
  chat: "M4 5h16v11H9l-5 4z",
  send: "M21 3 10 14M21 3l-6.5 18-4.5-7-7-4.5z",
  info: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 11v5M12 8h.01",
  qr: "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h3v3h-3zM18 18h3v3h-3zM18 14h3M14 18v3",
  x: "M6 6l12 12M18 6 6 18",
  plus: "M12 5v14M5 12h14",
  minus: "M5 12h14",
  upload: "M12 16V4M6 10l6-6 6 6M4 20h16",
  // Three linked dots: hand something to another app (the phone's share sheet).
  share:
    "M18 2a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM6 9a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM18 16a3 3 0 1 0 0 6 3 3 0 1 0 0-6zM8.6 13.5l6.8 4M15.4 6.5l-6.8 4",
  refresh: "M20 12a8 8 0 1 1-2.3-5.7M20 4v5h-5",
  eye: "M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z",
  external: "M14 4h6v6M20 4l-9 9M18 14v6H4V6h6",
  star: "M12 3l2.8 5.7 6.2.9-4.5 4.4 1.1 6.2L12 17.3 6.4 20.2l1.1-6.2L3 9.6l6.2-.9z",
  trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v6M14 11v6",
  edit: "M4 20h4l10-10-4-4L4 16zM13 7l4 4",
  play: "M7 4l12 8-12 8z",
  pause: "M7 4h4v16H7zM13 4h4v16h-4z",
  stop: "M6 6h12v12H6z",
  shield: "M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z",
  arrowRight: "M5 12h14M13 6l6 6-6 6",
  keyboard: "M3 6h18v12H3zM7 10h.01M11 10h.01M15 10h.01M7 14h10",
  monitor: "M3 4h18v12H3zM8 20h8M12 16v4",
  wave: "M4 12v2M8 8v8M12 5v14M16 9v6M20 11v2",
  /** AI polish: a magic wand with sparkles (the 润色 toggle on the title bar). */
  wand: "M15 4V2M15 10V8M11.5 6h2M18.5 6h2M4 20l10-10M17.5 9.5 14.5 6.5M20 17l.6 1.4L22 19l-1.4.6L20 21l-.6-1.4L18 19l1.4-.6zM5 3l.5 1.2L6.7 4.7l-1.2.5L5 6.4l-.5-1.2L3.3 4.7l1.2-.5z",
  minimize: "M5 12h14",
  maximize: "M5 5h14v14H5z",
  restore: "M8 8h11v11H8zM5 16V5h11",
  close: "M6 6l12 12M18 6 6 18",
  cloud: "M7 18a4 4 0 0 1-.5-8A6 6 0 0 1 18 9a4.5 4.5 0 0 1-.5 9z",
  download: "M12 3v12M7 10l5 5 5-5M4 21h16",
  chevronRight: "M9 6l6 6-6 6",
  chevronLeft: "M15 6l-6 6 6 6",
  // The first and the last page (`Pagination`).
  chevronsLeft: "M11 7l-5 5 5 5M18 7l-5 5 5 5",
  chevronsRight: "M6 7l5 5-5 5M13 7l5 5-5 5",
  chevronDown: "M6 9l6 6 6-6",
  chevronUp: "M6 15l6-6 6 6",
  grid: "M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z",
  globe: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18",
  folder: "M3 7h6l2 2h10v10H3z",
  key: "M15 3a6 6 0 1 0 0 12 6 6 0 0 0 0-12zM9.5 14.5 3 21M6 18l2 2M4 20l2 2",
  gauge: "M4 14a8 8 0 1 1 16 0M12 14l4-4M12 14h.01",
  drag: "M9 5h.01M15 5h.01M9 12h.01M15 12h.01M9 19h.01M15 19h.01",
  clock: "M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 7v5l3 2",
  calendar: "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h4",
  calendarGrid:
    "M4 6h16v14H4zM4 10h16M8 3v4M16 3v4M8 14h.01M12 14h.01M16 14h.01M8 17h.01M12 17h.01M16 17h.01",
  /** 外观: a painter's palette. */
  palette:
    "M12 3a9 9 0 0 0 0 18c1.2 0 1.9-.9 1.9-1.9 0-.5-.2-.9-.5-1.3-.3-.3-.4-.7-.4-1.1 0-1 .8-1.7 1.8-1.7h2.1A4.1 4.1 0 0 0 21 10.9C21 6.5 17 3 12 3zM7.5 12h.01M9 7.8h.01M13.5 6.8h.01M17 9.6h.01",
  link: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
  /** A broken link: end a pairing. */
  unlink:
    "M18.5 12.5l1.8-1.8a4.7 4.7 0 0 0-6.7-6.7l-1.8 1.8M5.5 11.5l-1.8 1.8a4.7 4.7 0 0 0 6.7 6.7l1.8-1.8M8 3v2.5M3 8h2.5M16 18.5V21M18.5 16H21",
  railCollapse: "M4 4h16v16H4zM9 4v16M16 9l-3 3 3 3",
  railExpand: "M4 4h16v16H4zM9 4v16M13 9l3 3-3 3",
  sidebarHide: "M12 7l-5 5 5 5M19 7l-5 5 5 5",
  pin: "M9 3h6l-1 6 4 4H6l4-4zM12 13v8",
  sun: "M12 8a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4",
  moon: "M20 14.5A8.5 8.5 0 1 1 9.5 4a7 7 0 0 0 10.5 10.5z",
  /** 澄空: the sun over the horizon (the theme switch's glyph). */
  sky: "M8 15a4 4 0 0 1 8 0M3 19h18M12 5v2M5.6 8.6l1.4 1.4M18.4 8.6 17 10M3 15h2M19 15h2",
  /** 夜空: the moon and a star. */
  nightSky:
    "M18 14.5A6.5 6.5 0 1 1 10 6.5a5 5 0 0 0 8 8zM18 3l.6 1.4L20 5l-1.4.6L18 7l-.6-1.4L16 5l1.4-.6z",
  /** 晨曦: the sun coming up. */
  sunrise:
    "M12 9V3M9 5.5 12 2.5l3 3M8 18a4 4 0 0 1 8 0M3 18h2M19 18h2M5.6 11.6 7 13M18.4 11.6 17 13M3 21.5h18",
  /** 暮霞: the sun going down. */
  sunset:
    "M12 2.5v6M9 6l3 3 3-3M8 18a4 4 0 0 1 8 0M3 18h2M19 18h2M5.6 11.6 7 13M18.4 11.6 17 13M3 21.5h18",
  /** 青岚: mist over a slope. */
  mist: "M3 18 9 9l3.5 5L15 11l6 7M4 5h9M16 5h4M3 21h11M17 21h4",
  /** 深海: waves. */
  waves:
    "M3 7c1.5-1.4 3-1.4 4.5 0s3 1.4 4.5 0 3-1.4 4.5 0 3 1.4 4.5 0M3 12c1.5-1.4 3-1.4 4.5 0s3 1.4 4.5 0 3-1.4 4.5 0 3 1.4 4.5 0M3 17c1.5-1.4 3-1.4 4.5 0s3 1.4 4.5 0 3-1.4 4.5 0 3 1.4 4.5 0",
  /** 石墨: a ring of carbon. */
  carbon: "M12 3l7.8 4.5v9L12 21l-7.8-4.5v-9zM12 6.8l4.5 2.6M16.5 14.6 12 17.2M7.5 9.4v5.2",
  /** Translating: a character and a letter. */
  translate:
    "M3 5.5h11M8.5 3v2.5M12 5.5c-1 4-4 7.5-8.5 9M5.5 9c1.5 2.5 3.5 4.3 6 5.5M12.5 21l4.5-10.5L21.5 21M14 17.5h6",
  /** Asking: a question in a bubble. */
  ask: "M4 4.5h16v12H9.5L5 20.5v-4H4zM9.7 8.7a2.4 2.4 0 1 1 3.3 2.2c-.7.3-1 .7-1 1.3M12 14h.01",
  /** The computer's sound. */
  speaker: "M4 9.5h3.5L12 5.5v13l-4.5-4H4zM15.5 9.5a4 4 0 0 1 0 5M18 7a7.5 7.5 0 0 1 0 10",
  /** Time saved. */
  hourglass: "M6.5 3h11M6.5 21h11M8 3v3.5L12 11l4-4.5V3M8 21v-3.5L12 13l4 4.5V21",
  /** Text written. */
  text: "M5 7.5V5h14v2.5M12 5v14M9 19h6",
  /** Three dots: what else a row can do. */
  more: "M5.5 12h.01M12 12h.01M18.5 12h.01",
  paper: "M6 3h9l3 3v15H6zM15 3v3h3M9 11h6M9 15h6",
  image: "M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.5L20 16M15 9h.01",
  video: "M3 6h12v12H3zM15 10l6-3v10l-6-3z",
} as const;

export type IconName = keyof typeof PATHS;

export function isIconName(name: string): name is IconName {
  return Object.hasOwn(PATHS, name);
}

export const ICON_NAMES: IconName[] = Object.keys(PATHS).filter(isIconName);

export interface IconProps extends Omit<SVGProps<SVGSVGElement>, "name"> {
  name: IconName;
  size?: number;
}

/** 16 px stroke icons; colour follows `currentColor`, decorative by default. */
export function Icon({ name, size = 16, className, ...rest }: IconProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.75}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden={rest["aria-label"] ? undefined : true}
      className={className}
      data-icon={name}
      {...rest}>
      <path d={PATHS[name]} />
    </svg>
  );
}
