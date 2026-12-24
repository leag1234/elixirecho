#!/usr/bin/env python3
"""Builds web/app/icons/sprite.svg (the Lucide icons Echo uses, plus the seal) and img/scallop-8.svg.

    python3 tools/icons.py <path to lucide-static/icons>

Lucide (ISC licence, lucide-static 1.76.0): only the icons listed below are shipped. Add a name here,
rerun, and use it in the app with icon("name").
"""
import math, pathlib, re, sys

ICONS = """
arrow-left plus smile mic send-horizontal check check-check clock triangle-alert calendar-clock
chart-bar map-pin image file paperclip x shield-check bell wifi-off play pause trash-2 reply copy
settings qr-code link mail message-square share-2 user-plus bot chevron-right info smartphone laptop
key-round palette sun moon monitor ban user-minus external-link rotate-ccw lock user-x package-x
pencil users navigation camera images file-text circle-alert globe eye square-pen lock-keyhole search flag ellipsis
timer eye-off shield archive phone phone-off phone-incoming video video-off mic-off switch-camera volume-2 megaphone repeat
""".split()

APP = pathlib.Path(__file__).resolve().parent.parent / "web" / "app"


def scallop(n, r0, amp, cx=12.0, cy=12.0, steps=360):
    """Closed path of a circle with n rounded lobes (r = r0 + amp*|cos(n·θ/2)|-like, smoothed)."""
    pts = []
    for i in range(steps):
        th = 2 * math.pi * i / steps
        r = r0 + amp * (0.5 + 0.5 * math.cos(n * th))
        pts.append((cx + r * math.sin(th), cy - r * math.cos(th)))
    return "M" + " L".join(f"{x:.2f} {y:.2f}" for x, y in pts) + "Z"


def main(src):
    src = pathlib.Path(src)
    out = ['<svg xmlns="http://www.w3.org/2000/svg">',
           '<!-- Icons: Lucide (lucide-static 1.76.0), ISC licence, see LICENSE-lucide.txt. Seal: Echo. -->']
    for name in ICONS:
        svg = (src / f"{name}.svg").read_text()
        body = re.search(r"<svg[^>]*>(.*)</svg>", svg, re.S).group(1)
        body = re.sub(r"<!--.*?-->", "", body, flags=re.S)
        body = " ".join(body.split())
        out.append(f'<symbol id="{name}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" '
                   f'stroke-linecap="round" stroke-linejoin="round">{body}</symbol>')
    # Seal: 12-lobed scallop (filled with currentColor) and its envelope mark (stroked with currentColor),
    # two symbols so that each takes its own colour (--seal, --on-seal) from the <use> element.
    out.append(f'<symbol id="seal-shape" viewBox="0 0 24 24"><path fill="currentColor" d="{scallop(12, 10.4, 1.4)}"/></symbol>')
    out.append('<symbol id="seal-ring" viewBox="0 0 24 24"><path fill="none" stroke="currentColor" stroke-width="1.6" '
               f'd="{scallop(12, 10.0, 1.4)}"/></symbol>')
    out.append('<symbol id="seal-mark" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" '
               'stroke-linecap="round" stroke-linejoin="round"><rect x="7.2" y="8.6" width="9.6" height="7" rx="1.2"/>'
               '<path d="M7.6 9.4 12 12.6l4.4-3.2"/></symbol>')
    out.append("</svg>")
    (APP / "icons").mkdir(exist_ok=True)
    (APP / "icons" / "sprite.svg").write_text("\n".join(out) + "\n")
    # Group avatar mask: 8 soft lobes.
    (APP / "img").mkdir(exist_ok=True)
    (APP / "img" / "scallop-8.svg").write_text(
        f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24"><path fill="#000" d="{scallop(8, 11.0, 1.0)}"/></svg>\n')
    print(f"{len(ICONS)} icons + seal -> {APP / 'icons' / 'sprite.svg'}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(sys.argv[1])
