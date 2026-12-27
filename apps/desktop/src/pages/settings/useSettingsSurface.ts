import { isDarkTheme, isGlassTheme } from "@voltip/ui";
import { useLayoutEffect, useRef } from "react";
import { useAppearance } from "../../app/appearance";
import { useMediaQuery } from "../../app/media-query";
import type { SettingsSection } from "../../app/router";

/** A travelling highlight must not extend the scrollable list or move its focus
 * targets. Animate a copy behind the whole navigation. At rest the selected button
 * draws its own background, so font changes and resizing need no measurements. */
function useSelection(active: SettingsSection | undefined, motion: boolean) {
  const nav = useRef<HTMLElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const flight = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const host = nav.current;
    const layer = host?.querySelector<HTMLElement>(".settings-selection");
    if (!host || !layer) return;
    const prior = previous.current;
    const target =
      active === undefined
        ? null
        : host.querySelector<HTMLElement>('[aria-selected="true"],[aria-current="page"]');
    previous.current = target;
    // A click during a slide starts at the current painted position.
    const from =
      motion && prior && target && prior !== target
        ? (flight.current ? layer : prior).getBoundingClientRect()
        : null;
    const finish = () => {
      delete host.dataset.sliding;
      flight.current = undefined;
    };
    flight.current?.cancel();
    finish();
    if (!target || !from?.width || !layer.animate) return;
    const list = host.querySelector('[role="tablist"]');
    if (list && list.scrollHeight > list.clientHeight) return;
    const to = target.getBoundingClientRect();
    if (!to.width || !to.height) return;
    const origin = host.getBoundingClientRect();
    const dx = from.left - to.left;
    const dy = from.top - to.top;
    Object.assign(layer.style, {
      left: `${to.left - origin.left - host.clientLeft}px`,
      top: `${to.top - origin.top - host.clientTop}px`,
      width: `${to.width}px`,
      height: `${to.height}px`,
    });
    host.dataset.sliding = "";
    const slide = layer.animate(
      [
        {
          transform: `translate(${dx}px, ${dy}px) scale(${from.width / to.width}, ${from.height / to.height})`,
          easing: "cubic-bezier(.24,.8,.3,1)",
        },
        {
          transform: `translate(${-Math.sign(dx) * 1.35}px, ${-Math.sign(dy) * 2.2}px)`,
          offset: 0.8,
        },
        { transform: "none" },
      ],
      { duration: 315 },
    );
    flight.current = slide;
    slide.onfinish = () => {
      if (flight.current === slide) finish();
    };
  }, [active, motion]);
  useLayoutEffect(() => () => flight.current?.cancel(), []);
  return nav;
}

function move(node: HTMLElement | null, left: number, top: number) {
  if (node) node.style.transform = `translate3d(${left}px,${top}px,0)`;
}

/** No React renders on pointer movement. Only the small decorative layers move,
 * at most once per frame. Nothing runs while the pointer is at rest. */
function trackLight(panel: HTMLElement, glass: boolean) {
  const light = glass ? panel.querySelector<HTMLElement>(".settings-light") : null;
  const edge = glass ? panel.querySelector<HTMLElement>(".settings-edge") : null;
  const wave = panel.querySelector<HTMLElement>(".settings-wave");
  let frame = 0;
  let pointer: PointerEvent;
  let row: HTMLElement | null = null;
  const paint = () => {
    frame = 0;
    const bounds = panel.getBoundingClientRect();
    if (!bounds.width || !bounds.height) return;
    const x = pointer.clientX - bounds.left;
    const y = pointer.clientY - bounds.top;
    const over =
      pointer.target instanceof Element
        ? pointer.target.closest<HTMLElement>("summary[data-setting-row]")
        : null;
    const left = over?.getBoundingClientRect().left;
    if (row !== over) row?.style.removeProperty("--shine-x");
    row = over;
    if (row && left !== undefined)
      row.style.setProperty("--shine-x", `${pointer.clientX - left}px`);
    move(light, x, y);
    move(edge, x, y);
    move(wave, (x / bounds.width - 0.5) * 21, (y / bounds.height - 0.5) * 19);
  };
  const follow = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    pointer = event;
    if (!frame) frame = requestAnimationFrame(paint);
  };
  const reset = () => {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    row?.style.removeProperty("--shine-x");
    row = null;
    for (const node of [light, edge, wave]) node?.style.removeProperty("transform");
  };
  panel.addEventListener("pointermove", follow, { passive: true });
  panel.addEventListener("pointerleave", reset);
  window.addEventListener("blur", reset);
  return () => {
    reset();
    panel.removeEventListener("pointermove", follow);
    panel.removeEventListener("pointerleave", reset);
    window.removeEventListener("blur", reset);
  };
}

export function useSettingsSurface(active: SettingsSection | undefined) {
  const panel = useRef<HTMLDivElement>(null);
  const { resolvedTheme, local, systemReducedMotion } = useAppearance();
  const horizontal = useMediaQuery("(width < 700px)");
  const opaque = useMediaQuery("(prefers-reduced-transparency: reduce), (forced-colors: active)");
  const glass =
    isGlassTheme(resolvedTheme) &&
    !opaque &&
    (window.CSS?.supports?.(
      "(backdrop-filter: blur(1px)) or (-webkit-backdrop-filter: blur(1px))",
    ) ??
      true);
  // The neutral themes share the ribbon and pointer feedback, but never show
  // glass or make the page behind the settings visible.
  const showWave = glass || (!opaque && (resolvedTheme === "light" || resolvedTheme === "dark"));
  const motion = !local.reduceMotion && !systemReducedMotion;
  const nav = useSelection(active, motion);
  useLayoutEffect(() => {
    if (!motion || !showWave || !panel.current) return undefined;
    return trackLight(panel.current, glass);
  }, [glass, showWave, motion]);
  return { panel, nav, horizontal, glass, showWave, dark: isDarkTheme(resolvedTheme) };
}
