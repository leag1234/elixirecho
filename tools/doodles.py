#!/usr/bin/env python3
"""Builds web/app/img/doodles.svg: the doodle pattern of Echo's chat wallpapers (a seamless 600 x 600 tile).

    python3 tools/doodles.py <path to lucide-static/icons>

Line drawings from Lucide (ISC licence, as for the app's icons, see icons/LICENSE-lucide.txt): animals,
food, nature and everyday things, scattered with varied sizes and angles, plus small dots. Black on
transparent: the app uses it as a mask, so the doodles take the wallpaper's colours (CSS). Deterministic
(fixed seed): rebuilding gives the same file.
"""
import pathlib, random, re, sys

NAMES = """cat dog fish bird rabbit turtle squirrel snail bug panda pizza ice-cream-cone cherry croissant coffee cake
cookie apple banana carrot egg sandwich popcorn candy cup-soda flower flower-2 leaf sprout trees mountain cloud
cloud-sun sun moon star umbrella snowflake rainbow rocket plane bike sailboat tent guitar music headphones camera
glasses gift party-popper puzzle dice-5 anchor shell feather mail lock key-round send paw-print heart citrus grape
donut lollipop orbit balloon""".split()
T = 600
OUT = pathlib.Path(__file__).resolve().parent.parent / "web" / "app" / "img" / "doodles.svg"


def main(src):
    src = pathlib.Path(src)
    body = {}
    for n in NAMES:
        svg = (src / f"{n}.svg").read_text()
        b = re.search(r"<svg[^>]*>(.*)</svg>", svg, re.S).group(1)
        body[n] = re.sub(r"\s+", " ", re.sub(r"<!--.*?-->", "", b, flags=re.S)).strip()
    rnd = random.Random(11)
    order = NAMES[:]
    rnd.shuffle(order)
    placed, k, tries = [], 0, 0
    # Random spots kept only if far enough from the others (wrapping around the tile edges).
    while len(placed) < 62 and tries < 20000:
        tries += 1
        s = rnd.choice([1.7, 1.9, 2.1, 2.3, 2.6, 2.9])
        size = 24 * s
        x, y = rnd.uniform(0, T), rnd.uniform(0, T)
        cx, cy = x + size / 2, y + size / 2
        if all(((cx - (x2 + 12 * s2) - dx) ** 2 + (cy - (y2 + 12 * s2) - dy) ** 2) ** .5 >= (size + 24 * s2) / 2 + 14
               for (_, x2, y2, _, s2) in placed for dx in (-T, 0, T) for dy in (-T, 0, T)):
            placed.append((order[k % len(order)], x, y, rnd.uniform(-32, 32), s))
            k += 1
    dots = []
    for _ in range(60):
        x, y = rnd.uniform(0, T), rnd.uniform(0, T)
        if all(((x - (x2 + 12 * s2) - dx) ** 2 + (y - (y2 + 12 * s2) - dy) ** 2) ** .5 > 12 * s2 + 8
               for (_, x2, y2, _, s2) in placed for dx in (-T, 0, T) for dy in (-T, 0, T)):
            dots.append((x, y, rnd.choice([2, 2.6, 3.2])))
    parts = []
    for n, x, y, r, s in placed:
        for dx in (-T, 0, T):
            for dy in (-T, 0, T):
                X, Y = x + dx, y + dy
                if X < -80 or Y < -80 or X > T + 5 or Y > T + 5:
                    continue
                parts.append(f'<g transform="translate({X:.1f} {Y:.1f}) rotate({r:.0f} {12*s:.1f} {12*s:.1f}) scale({s:.2f})" stroke-width="{2.1/s:.2f}">{body[n]}</g>')
    for x, y, r in dots:
        parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="#000" stroke="none"/>')
    OUT.write_text(f'<svg xmlns="http://www.w3.org/2000/svg" width="{T}" height="{T}" viewBox="0 0 {T} {T}">'
                   f'<!-- Echo wallpaper doodles, built by tools/doodles.py; drawings: Lucide (ISC licence). -->'
                   f'<g fill="none" stroke="#000" stroke-linecap="round" stroke-linejoin="round">{"".join(parts)}</g></svg>\n')
    print(f"{OUT}: {len(placed)} drawings, {len(dots)} dots, {OUT.stat().st_size} bytes")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else sys.exit(__doc__))
