#!/usr/bin/env python3
"""Draw the app mark into the raster icons the desktop app and the React Native app ship.

The mark is one stroke in black on a white tile (packages/shared/src/logo.ts). Its two outlines are
read from docs/site/public/voltip-logo.svg, on a 1024 canvas with the corner radius 232. The places
these files are for do not follow the theme, so they all have the black-on-white one; only the phone
app's launch screen has a dark appearance, with the colours the other way round.

Writes:
- apps/desktop/src-tauri/icons/: 32x32.png, 128x128.png, 128x128@2x.png (256 px), icon.png
  (1024 px); icon.ico with the sizes Windows draws at 100-400 % scaling, 32 px first because Tauri
  takes the first entry as the default window icon; icon.icns, 16 to 1024 px. No system masks these,
  so the tile brings its round corners.
- apps/mobile-rn/assets/: icon.png (the whole mark), splash-dark.png (the same, white on black, for
  the dark launch screen), adaptive-icon.png (the stroke at 67 %, inside
  the 66 dp safe circle of the 108 dp canvas), adaptive-icon-background.png (white, full bleed: the
  launcher masks the shape) and adaptive-icon-monochrome.png (the stroke alone, which the launcher
  tints), 1024 px each. Expo resizes them for each density.

The Tauri phone app's launcher icons come from `cargo tauri icon` (apps/mobile/src-tauri/icon-source/).

Needs Python 3 with numpy and Pillow (`pip install numpy pillow`):

    python3 scripts/render-icons.py
"""

from __future__ import annotations

import argparse
import io
import re
import struct
from pathlib import Path

import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
MARK = ROOT / "docs" / "site" / "public" / "voltip-logo.svg"
DESKTOP = ROOT / "apps" / "desktop" / "src-tauri" / "icons"
MOBILE_RN = ROOT / "apps" / "mobile-rn" / "assets"

CANVAS = 1024
TILE_RADIUS = 232
WHITE, BLACK = 255, 0
# The adaptive icon's stroke: at 67 % its farthest point (437 from the centre of the 1024 canvas)
# stays inside the 66 dp safe circle of the 108 dp canvas (radius 312.9).
ADAPTIVE_SCALE = 0.67
# The sizes Windows draws an app icon at, 100-400 % scaling (learn.microsoft.com, "Construct your
# Windows app's icon"). The first entry is Tauri's default window icon.
ICO_SIZES = (32, 16, 20, 24, 30, 36, 40, 48, 60, 64, 72, 80, 96, 256)
# Straight pieces a curve is drawn with.
CURVE_STEPS = 64

Point = tuple[float, float]


def outlines() -> list[list[Point]]:
    """The stroke's outlines as polygons on the 1024 canvas."""
    svg = MARK.read_text(encoding="utf-8")
    placed = re.search(r'transform="translate\(([\d.]+) ([\d.]+)\) scale\(([\d.]+)\)"', svg)
    assert placed is not None, "the mark's transform"
    dx, dy, scale = (float(value) for value in placed.groups())
    polygons = []
    for path in re.findall(r' d="([^"]+)"', svg):
        points: list[Point] = []
        for command, numbers in re.findall(r"([MCL])([-\d. ]+)", path):
            values = [float(value) for value in numbers.split()]
            pairs = list(zip(values[::2], values[1::2]))
            if command != "C":
                points += pairs
                continue
            for i in range(0, len(pairs), 3):
                a, (b, c, d) = points[-1], pairs[i : i + 3]
                for step in range(1, CURVE_STEPS + 1):
                    t = step / CURVE_STEPS
                    u = 1 - t
                    weights = (u**3, 3 * u * u * t, 3 * u * t * t, t**3)
                    points.append(tuple(sum(w * p[axis] for w, p in zip(weights, (a, b, c, d))) for axis in (0, 1)))
        polygons.append([(x * scale + dx, y * scale + dy) for x, y in points])
    assert len(polygons) == 2, "the stroke's body and its loop"
    return polygons


OUTLINES = outlines()


def spans(outline: list[Point], y: float) -> list[Point]:
    """Where the row `y` runs inside an outline, by the nonzero rule SVG fills with: the loop crosses
    itself, and the even-odd rule would leave a hole there."""
    crossings = []
    for (x0, y0), (x1, y1) in zip(outline, outline[1:] + outline[:1]):
        if (y0 <= y) != (y1 <= y):
            crossings.append((x0 + (y - y0) * (x1 - x0) / (y1 - y0), 1 if y1 > y0 else -1))
    inside, winding, start = [], 0, 0.0
    for x, turn in sorted(crossings):
        if winding == 0:
            start = x
        winding += turn
        if winding == 0:
            inside.append((start, x))
    return inside


def stroke(size: int, scale: float = 1.0) -> np.ndarray:
    """How much of each pixel of a size x size image the stroke covers, 0 to 1, scaled about the
    centre of the canvas: exact along a row, and the average of several rows a pixel."""
    rows = max(4, 2048 // size)
    left = np.arange(size, dtype=float)
    k = size / CANVAS
    placed = [[tuple((CANVAS / 2 + (c - CANVAS / 2) * scale) * k for c in point) for point in outline] for outline in OUTLINES]
    out = np.zeros((size, size))
    for row in range(size * rows):
        y = (row + 0.5) / rows
        end = -1.0
        for x0, x1 in sorted(span for outline in placed for span in spans(outline, y)):
            # The outlines overlap: what the one before covered is not counted twice.
            x0, end = max(x0, end), max(x1, end)
            if end > x0:
                out[row // rows] += np.clip(end - left, 0, 1) - np.clip(x0 - left, 0, 1)
    return np.clip(out / rows, 0, 1)


def tile(size: int) -> np.ndarray:
    """The coverage of the tile with its round corners."""
    ss = 32 if size <= 64 else 16 if size <= 256 else 8 if size <= 512 else 4
    side = size * ss
    mask = Image.new("L", (side, side), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, side - 1, side - 1), TILE_RADIUS * side / CANVAS, fill=255)
    return np.asarray(mask, dtype=float).reshape(size, ss, size, ss).mean(axis=(1, 3)) / 255


def image(grey: np.ndarray, alpha: np.ndarray) -> Image.Image:
    channels = [np.clip(np.rint(channel), 0, 255).astype(np.uint8) for channel in (grey, grey, grey, alpha * 255)]
    return Image.fromarray(np.dstack(channels), "RGBA")


def icon(size: int, ground: int = WHITE, mark: int = BLACK) -> Image.Image:
    """The whole mark at `size` px."""
    return image(ground + (mark - ground) * stroke(size), tile(size))


def adaptive_stroke(size: int) -> Image.Image:
    """The stroke alone on transparency, for the adaptive icon."""
    alpha = stroke(size, ADAPTIVE_SCALE)
    return image(np.full_like(alpha, BLACK), alpha)


def png(image: Image.Image) -> bytes:
    buffer = io.BytesIO()
    image.save(buffer, "PNG", optimize=True)
    return buffer.getvalue()


def ico(frames: list[Image.Image]) -> bytes:
    """An .ico of PNG frames, in the order given."""
    data = [png(frame) for frame in frames]
    out = bytearray(struct.pack("<HHH", 0, 1, len(frames)))
    offset = 6 + 16 * len(frames)
    for frame, blob in zip(frames, data):
        side = frame.width if frame.width < 256 else 0
        out += struct.pack("<BBBBHHII", side, side, 0, 0, 1, 32, len(blob), offset)
        offset += len(blob)
    for blob in data:
        out += blob
    return bytes(out)


def icns_rle(channel: bytes) -> bytes:
    """Apple's run-length coding for the 16 and 32 px icns entries, one colour channel."""
    out = bytearray()
    i = 0
    while i < len(channel):
        run = 1
        while i + run < len(channel) and run < 130 and channel[i + run] == channel[i]:
            run += 1
        if run >= 3:
            out += bytes([0x80 + run - 3, channel[i]])
            i += run
            continue
        start = i
        while i < len(channel) and i - start < 128:
            if i + 2 < len(channel) and channel[i] == channel[i + 1] == channel[i + 2]:
                break
            i += 1
        out += bytes([i - start - 1]) + channel[start:i]
    return bytes(out)


def icns(frames: dict[int, Image.Image]) -> bytes:
    """An .icns: the 16 and 32 px sizes as RLE RGB plus an 8-bit mask (what every macOS version
    reads), the rest as PNG, @2x included."""
    entries: list[tuple[bytes, bytes]] = []
    for size, (rgb_type, mask_type) in ((16, (b"is32", b"s8mk")), (32, (b"il32", b"l8mk"))):
        r, g, b, a = frames[size].split()
        entries.append((rgb_type, b"".join(icns_rle(channel.tobytes()) for channel in (r, g, b))))
        entries.append((mask_type, a.tobytes()))
    for kind, size in ((b"ic11", 32), (b"ic12", 64), (b"ic07", 128), (b"ic13", 256), (b"ic08", 256), (b"ic14", 512), (b"ic09", 512), (b"ic10", 1024)):
        entries.append((kind, png(frames[size])))
    body = b"".join(kind + struct.pack(">I", len(data) + 8) + data for kind, data in entries)
    return b"icns" + struct.pack(">I", len(body) + 8) + body


def write(path: Path, data: bytes) -> None:
    path.write_bytes(data)
    print(f"{path.relative_to(ROOT)}  {len(data):,} bytes")


def main() -> None:
    argparse.ArgumentParser(description=__doc__.split("\n\n")[0]).parse_args()
    frames = {size: icon(size) for size in sorted({16, 32, 64, 128, 256, 512, 1024, *ICO_SIZES})}
    write(DESKTOP / "32x32.png", png(frames[32]))
    write(DESKTOP / "128x128.png", png(frames[128]))
    write(DESKTOP / "128x128@2x.png", png(frames[256]))
    write(DESKTOP / "icon.png", png(frames[1024]))
    write(DESKTOP / "icon.ico", ico([frames[size] for size in ICO_SIZES]))
    write(DESKTOP / "icon.icns", icns(frames))

    write(MOBILE_RN / "icon.png", png(frames[1024]))
    write(MOBILE_RN / "splash-dark.png", png(icon(1024, ground=BLACK, mark=WHITE)))
    write(MOBILE_RN / "adaptive-icon.png", png(adaptive_stroke(1024)))
    write(MOBILE_RN / "adaptive-icon-background.png", png(Image.new("RGBA", (1024, 1024), (WHITE, WHITE, WHITE, 255))))
    write(MOBILE_RN / "adaptive-icon-monochrome.png", png(adaptive_stroke(1024)))


if __name__ == "__main__":
    main()
