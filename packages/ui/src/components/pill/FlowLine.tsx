/** A gentle wave across `width`, flat at both ends. */
function path(width: number, middle: number): string {
  const steps = Math.max(8, Math.round(width / 4));
  const at = (i: number): string => {
    const x = (i / steps) * width;
    const y = middle + 3.4 * Math.sin((Math.PI * i) / steps) * Math.sin((2 * Math.PI * x) / 58);
    return `${x.toFixed(2)} ${y.toFixed(2)}`;
  };
  return `M${Array.from({ length: steps + 1 }, (_, i) => at(i)).join("L")}`;
}

/** The step between recording and the result: a thin line along which a light travels to the right.
 *  It stands still, its light in the middle, when less motion is asked for. */
export function FlowLine({ width, height }: { width: number; height: number }) {
  const line = path(width, height / 2);
  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className="block min-w-0 overflow-visible"
      data-testid="pill-flow"
      fill="none"
      stroke="var(--pill-hue)"
      strokeLinecap="round">
      <path d={line} strokeWidth={1.4} opacity={0.34} />
      <path d={line} pathLength={100} strokeWidth={3.4} opacity={0.22} className="pill-flow" />
      <path d={line} pathLength={100} strokeWidth={2} className="pill-flow" />
    </svg>
  );
}
