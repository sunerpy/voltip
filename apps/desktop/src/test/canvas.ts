/** The colours every canvas is filled with from now on: a waveform's bars. */
export function filledColours(): ReadonlySet<string> {
  const colours = new Set<string>();
  const nothing = () => undefined;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(() => {
    const context = {
      fillStyle: "",
      setTransform: nothing,
      getTransform: () => ({ a: 1 }),
      clearRect: nothing,
      beginPath: nothing,
      rect: nothing,
      roundRect: nothing,
      fill: () => {
        colours.add(context.fillStyle);
      },
      createLinearGradient: () => ({ addColorStop: nothing }),
    };
    return context as unknown as null;
  });
  return colours;
}

/** Where `#rrggbb` is on the colour wheel, in degrees. */
export function hueOf(colour: string): number {
  const [r = 0, g = 0, b = 0] = [1, 3, 5].map((at) =>
    Number.parseInt(colour.slice(at, at + 2), 16),
  );
  const most = Math.max(r, g, b);
  const span = most - Math.min(r, g, b) || 1;
  const turn = most === r ? (g - b) / span : most === g ? 2 + (b - r) / span : 4 + (r - g) / span;
  return (turn * 60 + 360) % 360;
}
