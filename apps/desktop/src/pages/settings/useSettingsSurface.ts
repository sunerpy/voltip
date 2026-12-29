import { useLayoutEffect, useRef } from "react";
import { useSurfaceAppearance } from "../../app/appearance";
import { useNavigationSelection } from "../../app/navigation-selection";
import { useMediaQuery } from "../../app/media-query";
import type { SettingsSection } from "../../app/router";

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
  const { resolvedTheme, glass, motion, opaque, dark } = useSurfaceAppearance();
  const horizontal = useMediaQuery("(width < 700px)");
  // The neutral themes share the ribbon and pointer feedback, but never show
  // glass or make the page behind the settings visible.
  const showWave = glass || (!opaque && (resolvedTheme === "light" || resolvedTheme === "dark"));
  const nav = useNavigationSelection(active, motion);
  useLayoutEffect(() => {
    if (!motion || !showWave || !panel.current) return undefined;
    return trackLight(panel.current, glass);
  }, [glass, showWave, motion]);
  return { panel, nav, horizontal, glass, showWave, dark };
}
