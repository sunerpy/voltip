import { useLayoutEffect, useRef } from "react";

/** A travelling highlight must not extend the scrollable list or move its focus
 * targets. Animate a copy behind the whole navigation. At rest the selected button
 * draws its own background, so font changes and resizing need no measurements. */
export function useNavigationSelection(
  active: string | undefined,
  motion: boolean,
  duration = 315,
) {
  const nav = useRef<HTMLElement>(null);
  const previous = useRef<HTMLElement | null>(null);
  const flight = useRef<Animation | undefined>(undefined);
  useLayoutEffect(() => {
    const host = nav.current;
    const layer = host?.querySelector<HTMLElement>("[data-nav-highlight]");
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
    const list = host.querySelector('[role="tablist"], .sidebar-list');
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
      { duration },
    );
    flight.current = slide;
    slide.onfinish = () => {
      if (flight.current === slide) finish();
    };
  }, [active, motion, duration]);
  useLayoutEffect(() => () => flight.current?.cancel(), []);
  return nav;
}
