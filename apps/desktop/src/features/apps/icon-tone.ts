/** A drawing this small says enough about an icon. */
const SIDE = 24;
/** Below this, a colour is lost on the card of a dark theme (0 black, 1 white). */
const DARK = 0.3;
/** The part of an icon that has to stand out for the whole to be seen. */
const ENOUGH = 0.1;

/** Whether nearly everything that is drawn in `pixels` (RGBA, one byte each) is black or close to
 *  it. What is transparent does not count. */
export function isDark(pixels: ArrayLike<number>): boolean {
  let drawn = 0;
  let bright = 0;
  for (let at = 0; at + 3 < pixels.length; at += 4) {
    const [r = 0, g = 0, b = 0, alpha = 0] = [0, 1, 2, 3].map((i) => pixels[at + i]);
    drawn += alpha;
    if ((0.299 * r + 0.587 * g + 0.114 * b) / 255 > DARK) bright += alpha;
  }
  return drawn > 0 && bright < drawn * ENOUGH;
}

/** Whether the image `src` is dark; `false` for one that cannot be drawn or read. */
export async function isDarkImage(src: string): Promise<boolean> {
  try {
    const image = new Image();
    image.src = src;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = SIDE;
    canvas.height = SIDE;
    const context = canvas.getContext("2d");
    if (context === null) return false;
    context.drawImage(image, 0, 0, SIDE, SIDE);
    return isDark(context.getImageData(0, 0, SIDE, SIDE).data);
  } catch {
    return false;
  }
}
