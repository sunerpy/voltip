import { memo, useId } from "react";

/** A quiet line drawing while idle. LiveTake replaces it with the recorder's own levels during a
 *  take. Each curve follows the same crests with a small phase shift. */
const strands = Array.from({ length: 17 }, (_, index) => {
  const p = index / 16;
  const d = Array.from({ length: 66 }, (_point, step) => {
    const t = step / 65;
    const crest = (center: number, width: number) => Math.exp(-(((t - center) / width) ** 2));
    const amplitude = 0.18 * crest(0.18, 0.125) + crest(0.56, 0.165) + 0.4 * crest(0.83, 0.11);
    const y =
      51 +
      (13 + 26 * amplitude) * Math.sin(12.6 * t - 2.1 + 1.8 * p) * Math.sin(Math.PI * t) +
      amplitude * 31 * (p - 0.5) * Math.cos(6 * t - 0.1) -
      8 * t;
    return `${step === 0 ? "M" : "L"}${step * 5} ${y.toFixed(1)}`;
  }).join(" ");
  return { d, opacity: 0.35 + 0.52 * Math.sin((index * Math.PI) / 17) };
});

export const VoiceSignature = memo(function VoiceSignature() {
  const ink = useId();
  return (
    <svg
      className="home-signature"
      viewBox="0 0 326 110"
      preserveAspectRatio="none"
      fill="none"
      aria-hidden
      focusable="false">
      <defs>
        <linearGradient id={ink}>
          <stop stopColor="currentColor" stopOpacity="0" />
          <stop offset=".26" stopColor="currentColor" stopOpacity=".62" />
          <stop offset=".64" stopColor="currentColor" />
          <stop offset="1" stopColor="currentColor" stopOpacity=".12" />
        </linearGradient>
      </defs>
      {strands.map(({ d, opacity }, index) => (
        <path
          key={d}
          d={d}
          stroke={`url(#${ink})`}
          strokeWidth={index % 4 === 0 ? 1.3 : 1}
          opacity={opacity}
        />
      ))}
    </svg>
  );
});
