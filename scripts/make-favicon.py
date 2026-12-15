#!/usr/bin/env python3
"""Generate PNG favicons from the brand arches (see public/favicon.svg).

Writes public/apple-touch-icon.png (180x180, full bleed for iOS masking)
and public/favicon-32.png (32x32 downscale). Run: python3 scripts/make-favicon.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw

PAPER = (250, 246, 238)
TERRA = (179, 74, 36)
SAND = (231, 211, 172)
DARK = (147, 57, 26)
OUT_DIR = Path(__file__).resolve().parent.parent / "public"


def arch(draw, x, y, w, h, colour, width):
    # One continuous stroke: leg, sampled semicircle, leg. Drawing the
    # arc and legs separately leaves a visible step at the joins.
    radius = w / 2
    points = [(x, y + h), (x, y + radius)]
    for step in range(1, 49):
        angle = math.pi - (step / 48) * math.pi
        points.append((x + radius + radius * math.cos(angle), y + radius - radius * math.sin(angle)))
    points.append((x + w, y + h))
    draw.line(points, fill=colour, width=width, joint="curve")


def striped_arch(draw, x, y, w, h, width):
    # Mezquita voussoirs: alternating terracotta and sand segments.
    # Draw the whole arch in sand first, then the terracotta segments
    # slightly extended, so joints between colours stay clean.
    radius = w / 2
    sand_points = [(x, y + h), (x, y + radius)]
    for step in range(1, 49):
        angle = math.pi - (step / 48) * math.pi
        sand_points.append((
            x + radius + radius * math.cos(angle),
            y + radius - radius * math.sin(angle),
        ))
    sand_points.append((x + w, y + h))
    draw.line(sand_points, fill=SAND, width=width, joint="curve")
    draw.line([(x, y + radius), (x, y + h)], fill=TERRA, width=width)
    draw.line([(x + w, y + radius), (x + w, y + h)], fill=TERRA, width=width)
    segments = 5
    for index in range(0, segments, 2):
        points = []
        for step in range(-1, 10):
            angle = math.pi - ((index + step / 8) / segments) * math.pi
            points.append((
                x + radius + radius * math.cos(angle),
                y + radius - radius * math.sin(angle),
            ))
        draw.line(points, fill=TERRA, width=width, joint="curve")


def symmetrise(img):
    """Mirror-average each pixel pair, left with right.

    The design is mirror-symmetric, but PIL wide-line rasterisation
    offsets strokes by up to a pixel between mirrored sides (the
    inner arch left leg came out heavier). Averaging mirror pairs
    makes the raster pixel-perfect symmetric at every size.
    """
    pixels = img.load()
    out = img.copy()
    out_pixels = out.load()
    width, height = img.size
    for y in range(height):
        for x in range(width // 2):
            left = pixels[x, y]
            right = pixels[width - 1 - x, y]
            avg = tuple((left[i] + right[i] + 1) // 2 for i in range(3))
            out_pixels[x, y] = avg
            out_pixels[width - 1 - x, y] = avg
    return out


def main():
    img = Image.new("RGB", (180, 180), PAPER)
    draw = ImageDraw.Draw(img)
    striped_arch(draw, 42, 38, 96, 104, width=12)
    arch(draw, 72, 66, 36, 76, DARK, width=9)
    img = symmetrise(img)

    touch = OUT_DIR / "apple-touch-icon.png"
    img.save(touch, optimize=True)
    small = OUT_DIR / "favicon-32.png"
    img.resize((32, 32), Image.LANCZOS).save(small, optimize=True)
    print(f"wrote {touch} and {small}")


if __name__ == "__main__":
    main()
