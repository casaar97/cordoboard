#!/usr/bin/env python3
"""Generate public/og.png (1200x630 social preview) with the Cordoboard brand.

Anti-slop pass (web-design-references): real brand typeface (Public Sans,
downloaded to /tmp/PublicSans.ttf), safe margins on every edge so platform
crops never slice text or arches, and no element touches the canvas edge.
Run: python3 scripts/make-og.py
"""
import math
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
PAPER = (250, 246, 238)
INK = (36, 26, 18)
TERRA = (179, 74, 36)
SAND = (231, 211, 172)
DARK = (147, 57, 26)
MUTED = (93, 79, 66)
LINE = (228, 217, 200)
OUT = Path(__file__).resolve().parent.parent / "public" / "og.png"

CANDIDATES = [
    ("/tmp/PublicSans.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
     "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
    ("/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf", None,
     "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
]


def font(size, weight=400):
    for bold_path, _unused, regular_path in CANDIDATES:
        path = bold_path if weight >= 600 else (regular_path or bold_path)
        try:
            f = ImageFont.truetype(path, size)
        except OSError:
            continue
        try:
            f.set_variation_by_axes([weight])
        except Exception:
            pass
        return f
    return ImageFont.load_default()


def arch_points(x, y, w, h, steps=48):
    r = w / 2
    points = [(x, y + h), (x, y + r)]
    for step in range(1, steps):
        angle = math.pi - (step / steps) * math.pi
        points.append((x + r + r * math.cos(angle), y + r - r * math.sin(angle)))
    points.append((x + w, y + h))
    return points


def arch(draw, x, y, w, h, colour, width=7):
    # One continuous stroke so arc and legs never show a step at the join.
    draw.line(arch_points(x, y, w, h), fill=colour, width=width, joint="curve")


def striped_arch(draw, x, y, w, h, width=9):
    # Mezquita voussoirs: sand base, terracotta segments drawn over it.
    draw.line(arch_points(x, y, w, h), fill=SAND, width=width, joint="curve")
    r = w / 2
    segments = 5
    for index in range(0, segments, 2):
        points = []
        for step in range(-1, 10):
            angle = math.pi - ((index + step / 8) / segments) * math.pi
            points.append((
                x + r + r * math.cos(angle),
                y + r - r * math.sin(angle),
            ))
        draw.line(points, fill=TERRA, width=width, joint="curve")


def main():
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)
    left = 110
    right = 1090

    # Brand mark + wordmark, top-left, well inside the safe margin
    striped_arch(d, left, 80, 76, 104, width=9)
    arch(d, left + 22, 102, 34, 82, DARK, width=7)
    word = font(56, 700)
    d.text((left + 104, 102), "Cordo", font=word, fill=INK)
    w1 = d.textlength("Cordo", font=word)
    d.text((left + 104 + w1, 102), "board", font=word, fill=TERRA)

    # Headline
    title = font(90, 700)
    d.text((left, 226), "Córdoba en datos,", font=title, fill=INK)
    d.text((left, 332), "en directo.", font=title, fill=TERRA)

    # Accent rule + subtitle
    d.rectangle([left + 4, 456, left + 244, 468], fill=DARK)
    d.text((left, 484), "Paneles con datos abiertos de Córdoba", font=font(34, 400), fill=MUTED)

    # Complete arches sitting on a baseline, fully inside the canvas
    baseline = 578
    d.line([left, baseline, right, baseline], fill=LINE, width=3)
    x = left
    colours = [TERRA, DARK]
    i = 0
    while x + 64 <= right:
        arch(d, x, baseline - 44, 64, 44, colours[i % 2], width=6)
        x += 92
        i += 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT, optimize=True)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
