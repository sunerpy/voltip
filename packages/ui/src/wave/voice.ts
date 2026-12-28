import { levelFraction } from "./loudness";

/** A spoken phrase: when it starts, how loud it is, and each syllable's length and how much louder
 *  than the phrase it is; a number alone is the gap between two words. */
type Note = readonly [number, number] | number;

function phrase(
  start: number,
  dbfs: number,
  notes: readonly Note[],
): { t: number; length: number; dbfs: number }[] {
  let t = start;
  return notes.flatMap((note) => {
    if (typeof note === "number") {
      t += note;
      return [];
    }
    const [length, louder] = note;
    const syllable = { t, length, dbfs: dbfs + louder };
    t += length;
    return [syllable];
  });
}

/** How long the example voice runs before it starts over. */
export const EXAMPLE_VOICE_MS = 12_000;
/** A moment in its loudest phrase. */
export const EXAMPLE_LOUD_MS = 6000;
const FLOOR_DBFS = -63;

/** Five phrases with pauses between them: ordinary, soft, loud, ordinary, soft. */
const SYLLABLES = [
  ...phrase(500, -26, [
    [190, 2],
    [170, -3],
    60,
    [180, 4],
    [160, -1],
    [230, 1],
    110,
    [170, -4],
    [200, 5],
    [180, 0],
    70,
    [170, -2],
    [300, -5],
  ]),
  ...phrase(3150, -40, [[200, 1], [190, -2], 70, [180, 2], [220, 0], 60, [190, -1], [280, -4]]),
  ...phrase(5150, -13, [
    [210, 1],
    [180, -5],
    50,
    [240, 3],
    [170, -3],
    60,
    [190, 0],
    [260, 4],
    80,
    [180, -4],
    [320, 1],
  ]),
  ...phrase(7650, -24, [
    [170, 0],
    [180, 3],
    [160, -4],
    60,
    [220, 2],
    [170, -2],
    [190, 4],
    90,
    [180, -1],
    [170, 1],
    [200, -5],
  ]),
  ...phrase(9900, -34, [[180, 3], [190, 0], 50, [180, 2], [330, -4]]),
];

/** An example voice for previews: the `levelFraction` of someone talking, `ms` into it. Every
 *  moment has one value, so a preview can start anywhere. */
export function exampleLevel(ms: number): number {
  const t = ((ms % EXAMPLE_VOICE_MS) + EXAMPLE_VOICE_MS) % EXAMPLE_VOICE_MS;
  let loudest = FLOOR_DBFS;
  for (const syllable of SYLLABLES) {
    for (const turn of [0, EXAMPLE_VOICE_MS]) {
      const into = t - syllable.t + turn;
      const share = into / syllable.length;
      let dbfs: number;
      if (into < 0) dbfs = syllable.dbfs - 6 + into * 0.5;
      else if (share <= 1) {
        dbfs =
          syllable.dbfs -
          6 * (1 - Math.min(1, share / 0.22)) ** 2 -
          7 * Math.max(0, (share - 0.5) / 0.5) ** 1.6;
      } else dbfs = syllable.dbfs - 7 - (into - syllable.length) * 0.3;
      loudest = Math.max(loudest, dbfs);
    }
  }
  return levelFraction(loudest);
}
