import { LOGO_CANVAS, LOGO_PATHS, LOGO_RADIUS, LOGO_TRANSFORM } from "@voltip/shared";
import { type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface LogoProps {
  /** Rendered width and height in px. */
  size?: number;
  className?: string;
  /** Accessible name; omit for a purely decorative mark next to the product name. */
  label?: string;
}

function currentRatio(): number {
  return typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
}

/** The device pixel ratio, updated when the window moves to a screen with another one. */
function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(currentRatio);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return undefined;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    // A partial MediaQueryList (an old engine, a test's stand-in) just stops following the ratio.
    if (typeof query.addEventListener !== "function") return undefined;
    const update = () => setRatio(currentRatio());
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, [ratio]);
  return ratio;
}

/** Moves the mark by less than a device pixel each way so that its top-left corner is on a whole
 *  device pixel. The layout is in rem, so at the default 14 px text size the sidebar can put the
 *  mark at x 17.5, y 5.5, and the browser smears every side of the tile across two pixels. The shift is a
 *  relative offset, not a transform: Chromium draws a fractional transform with the same smear.
 *  It is written to the element itself (no render depends on it), and only on a mark the page
 *  has not positioned itself. */
function useWholePixelPosition(ref: RefObject<SVGSVGElement | null>, ratio: number): void {
  useLayoutEffect(() => {
    const svg = ref.current;
    if (!svg) return undefined;
    const position = getComputedStyle(svg).position;
    if (position !== "" && position !== "static") return undefined;
    let shift = [0, 0];
    const snap = () => {
      const rect = svg.getBoundingClientRect();
      // Where the mark sits without the shift already applied.
      const x = rect.left - (shift[0] ?? 0);
      const y = rect.top - (shift[1] ?? 0);
      const next = [Math.round(x * ratio) / ratio - x, Math.round(y * ratio) / ratio - y];
      if (next.some((value, i) => Math.abs(value - (shift[i] ?? 0)) > 1e-3)) {
        shift = next;
        const moved = next.some((value) => Math.abs(value) > 1e-3);
        svg.style.position = moved ? "relative" : "";
        svg.style.left = moved ? `${next[0]}px` : "";
        svg.style.top = moved ? `${next[1]}px` : "";
      }
    };
    snap();
    // The layout around the mark moves it: a text size or density change, a collapsed sidebar, a
    // resized window.
    const observer =
      typeof ResizeObserver === "undefined" || !svg.parentElement
        ? undefined
        : new ResizeObserver(snap);
    if (observer && svg.parentElement) observer.observe(svg.parentElement);
    return () => {
      observer?.disconnect();
      svg.style.position = "";
      svg.style.left = "";
      svg.style.top = "";
    };
  }, [ref, ratio]);
}

/** The app mark, `size` px square: one stroke on a rounded tile, black on white in a light theme and
 *  white on black in a dark one (`--logo-tile` and `--logo-mark` of the theme around it). It is moved
 *  by less than a pixel onto whole device pixels, so the tile's sides are sharp. */
export function Logo({ size = 24, className, label }: LogoProps) {
  const ref = useRef<SVGSVGElement>(null);
  useWholePixelPosition(ref, useDevicePixelRatio());
  return (
    <svg
      ref={ref}
      data-testid="app-logo"
      width={size}
      height={size}
      viewBox={`0 0 ${LOGO_CANVAS} ${LOGO_CANVAS}`}
      role={label ? "img" : "presentation"}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={className}
      focusable="false">
      <rect width={LOGO_CANVAS} height={LOGO_CANVAS} rx={LOGO_RADIUS} className="fill-logo-tile" />
      <g transform={LOGO_TRANSFORM} className="fill-logo-mark">
        {LOGO_PATHS.map((path) => (
          <path key={path} d={path} />
        ))}
      </g>
    </svg>
  );
}
