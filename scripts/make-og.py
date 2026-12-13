#!/usr/bin/env python3
"""Generate public/og.png (1200x630 social preview) with the Cordoboard brand.

Requires Pillow. Run: python3 scripts/make-og.py
"""
from pathlib import Path

from PIL import Image, ImageDraw, ImageFont

W, H = 1200, 630
PAPER = (250, 246, 238)
INK = (36, 26, 18)
TERRA = (179, 74, 36)
TEAL = (18, 89, 79)
MUTED = (93, 79, 66)
FONT_DIR = "/usr/share/fonts/truetype/dejavu"
OUT = Path(__file__).resolve().parent.parent / "public" / "og.png"


def font(name, size):
    return ImageFont.truetype(f"{FONT_DIR}/{name}", size)


def arch(draw, x, y, w, h, colour, width=7):
    r = w // 2
    draw.arc([x, y, x + w, y + 2 * r], 180, 360, fill=colour, width=width)
    draw.line([x, y + r, x, y + h], fill=colour, width=width)
    draw.line([x + w, y + r, x + w, y + h], fill=colour, width=width)


def main():
    img = Image.new("RGB", (W, H), PAPER)
    d = ImageDraw.Draw(img)

    # Brand mark + wordmark, top-left
    arch(d, 86, 64, 54, 86, TERRA, width=6)
    arch(d, 108, 88, 32, 62, TEAL, width=5)
    word = font("DejaVuSans-Bold.ttf", 54)
    d.text((165, 92), "Cordo", font=word, fill=INK)
    w1 = d.textlength("Cordo", font=word)
    d.text((165 + w1, 92), "board", font=word, fill=TERRA)

    # Headline
    title = font("DejaVuSans-Bold.ttf", 96)
    d.text((86, 210), "Córdoba en datos,", font=title, fill=INK)
    d.text((86, 322), "en directo.", font=title, fill=TERRA)

    # Accent rule + subtitle
    d.rectangle([90, 458, 330, 470], fill=TEAL)
    d.text((86, 486), "Paneles con datos abiertos de Córdoba", font=font("DejaVuSans.ttf", 36), fill=MUTED)

    # Arch strip along the bottom edge, alternating brand colours
    x = 30
    colours = [TERRA, TEAL]
    i = 0
    while x + 84 < W:
        arch(d, x, H - 92, 84, 92, colours[i % 2], width=7)
        x += 118
        i += 1

    OUT.parent.mkdir(parents=True, exist_ok=True)
    img.save(OUT, optimize=True)
    print(f"wrote {OUT} ({OUT.stat().st_size} bytes)")


if __name__ == "__main__":
    main()
