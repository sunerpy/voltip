#!/usr/bin/env python3
"""Cut the overlay pills out of a capture of the desktop front end's /overlay page.

Input, per capture: `<stem>.png`, a viewport screenshot taken at device pixel ratio 2,
and `<stem>.json`, the pills' surfaces read in the same page (see docs/site/README.md).
A pill is one surface or two, the box of text and the capsule, each with the corner
radius `r` it is drawn with:

    {"dpr": 2, "surfaces": {"listening": [{"x": .., "y": .., "w": .., "h": .., "r": ..}, ...], ...}}

The stem ends in `-<lang>-<theme>`, for example `overlay-en-dark`. Each pill named by
--states (default: the home page's listening, processing and inserted) is cut at the
bounding box of its surfaces, everything outside them made transparent (a mask drawn at
4x and downsampled for a smooth edge), and centred on a transparent canvas of one common
width, so every frame of the home page's cross-fade has the same scale. Without --width
each image is as wide as its pill. --pad adds transparent space above and below: the
output page shows the result card as a figure that fills the text column, so the card
sits at its real size in the middle of a column-wide canvas.

Output: `overlay-<state>-<lang>-<theme>.webp` (quality 85) in --out.

    python3 docs/site/tools/crop-overlay.py --width 440 --out docs/site/public/screens /tmp/overlay-*-*.png
    python3 docs/site/tools/crop-overlay.py --states card --width 688 --pad 20 --out docs/site/public/screens /tmp/overlay-*-*.png
"""

import argparse
import json
import math
from pathlib import Path

from PIL import Image, ImageDraw

STATES = ("listening", "processing", "inserted")
SUPERSAMPLE = 4


def cut(capture: Image.Image, surfaces: list[dict], dpr: float) -> Image.Image:
    """The pill's bounding box out of the capture, transparent outside its surfaces."""
    boxes = [
        (round(s["x"] * dpr), round(s["y"] * dpr), round((s["x"] + s["w"]) * dpr), round((s["y"] + s["h"]) * dpr))
        for s in surfaces
    ]
    left, top = min(b[0] for b in boxes), min(b[1] for b in boxes)
    right, bottom = max(b[2] for b in boxes), max(b[3] for b in boxes)
    big = Image.new("L", ((right - left) * SUPERSAMPLE, (bottom - top) * SUPERSAMPLE), 0)
    draw = ImageDraw.Draw(big)
    for surface, (x0, y0, x1, y1) in zip(surfaces, boxes):
        # The browser reports a capsule's radius as a number larger than the capsule.
        radius = min(surface["r"] * dpr, (x1 - x0) / 2, (y1 - y0) / 2)
        draw.rounded_rectangle(
            (
                (x0 - left) * SUPERSAMPLE,
                (y0 - top) * SUPERSAMPLE,
                (x1 - left) * SUPERSAMPLE - 1,
                (y1 - top) * SUPERSAMPLE - 1,
            ),
            radius=round(radius * SUPERSAMPLE),
            fill=255,
        )
    tile = capture.crop((left, top, right, bottom)).convert("RGBA")
    tile.putalpha(big.resize(tile.size, Image.LANCZOS))
    return tile


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument("--width", type=float, help="canvas width in CSS px, at least the widest pill; omitted, each pill's own")
    parser.add_argument("--states", nargs="+", default=list(STATES), help=f"the pills to cut (default: {' '.join(STATES)})")
    parser.add_argument("--pad", type=float, default=0, help="transparent space above and below each pill, in CSS px")
    parser.add_argument("--out", type=Path, required=True, help="output directory")
    parser.add_argument("captures", nargs="+", help="the .png captures (or their paths without a suffix)")
    args = parser.parse_args()
    args.out.mkdir(parents=True, exist_ok=True)

    stems = dict.fromkeys(str(Path(c).with_suffix("")) if Path(c).suffix in (".png", ".json") else c for c in args.captures)
    for stem in stems:
        meta = json.loads(Path(f"{stem}.json").read_text(encoding="utf-8"))
        # A zoomed browser window reports 2.0000000596 for 2.
        dpr = round(meta["dpr"], 3)
        capture = Image.open(f"{stem}.png")
        lang, theme = Path(stem).name.split("-")[-2:]
        for state in args.states:
            if not meta["surfaces"].get(state):
                raise SystemExit(f"{stem}.json: no surface for {state}")
            tile = cut(capture, meta["surfaces"][state], dpr)
            canvas_width = tile.width if args.width is None else math.ceil(args.width * dpr)
            if tile.width > canvas_width:
                raise SystemExit(f"{stem}: the {state} pill is wider than --width {args.width}")
            pad = round(args.pad * dpr)
            canvas = Image.new("RGBA", (canvas_width, tile.height + 2 * pad), (0, 0, 0, 0))
            canvas.alpha_composite(tile, ((canvas_width - tile.width) // 2, pad))
            target = args.out / f"overlay-{state}-{lang}-{theme}.webp"
            canvas.save(target, "WEBP", quality=85, method=6)
            print(f"{target}  {canvas.width}x{canvas.height}")


if __name__ == "__main__":
    main()
