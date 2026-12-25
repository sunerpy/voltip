import { isDark, isDarkImage } from "./icon-tone";

/** `count` pixels of each colour. */
function pixels(...parts: [count: number, rgba: [number, number, number, number]][]) {
  return parts.flatMap(([count, rgba]) => Array.from({ length: count }, () => rgba).flat());
}

describe("isDark", () => {
  it("a black drawing without a ground is dark, whatever its transparent part holds", () => {
    expect(isDark(pixels([20, [0, 0, 0, 255]], [80, [255, 255, 255, 0]]))).toBe(true);
    // Its smooth edge, and a deep blue.
    expect(isDark(pixels([20, [12, 10, 40, 255]], [5, [255, 255, 255, 60]]))).toBe(true);
  });

  it("a coloured or a white one is not, nor a black tile with a drawing on it", () => {
    expect(isDark(pixels([20, [255, 255, 255, 255]]))).toBe(false);
    expect(isDark(pixels([20, [47, 111, 237, 255]]))).toBe(false);
    expect(isDark(pixels([80, [0, 0, 0, 255]], [20, [255, 255, 255, 255]]))).toBe(false);
  });

  it("nothing drawn is not dark", () => {
    expect(isDark(pixels([20, [0, 0, 0, 0]]))).toBe(false);
    expect(isDark([])).toBe(false);
  });
});

describe("isDarkImage", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    Reflect.deleteProperty(HTMLImageElement.prototype, "decode");
  });

  function decodes(decode: () => Promise<void>) {
    Object.defineProperty(HTMLImageElement.prototype, "decode", {
      configurable: true,
      value: decode,
    });
  }

  it("reads a small drawing of the image", async () => {
    decodes(() => Promise.resolve());
    const drawImage = vi.fn();
    const data = Uint8ClampedArray.from(pixels([4, [0, 0, 0, 255]]));
    const context = { drawImage, getImageData: () => ({ data }) };
    const canvas = vi
      .spyOn(HTMLCanvasElement.prototype, "getContext")
      .mockReturnValue(context as unknown as ReturnType<HTMLCanvasElement["getContext"]>);
    expect(await isDarkImage("data:image/png;base64,AAAA")).toBe(true);
    expect(drawImage).toHaveBeenCalledExactlyOnceWith(expect.any(HTMLImageElement), 0, 0, 24, 24);
    canvas.mockReturnValue(null);
    expect(await isDarkImage("data:image/png;base64,AAAA")).toBe(false);
  });

  it("one that cannot be decoded, or a webview that cannot tell, is not dark", async () => {
    expect(await isDarkImage("data:image/png;base64,AAAA")).toBe(false);
    decodes(() => Promise.reject(new Error("no image")));
    expect(await isDarkImage("data:image/png;base64,AAAA")).toBe(false);
  });
});
