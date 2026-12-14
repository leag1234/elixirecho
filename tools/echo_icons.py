#!/usr/bin/env python3
"""Echo app icon asset pack, v2 (December 2026): bold dragonfly, tight framing, the website's palette.

    python3 tools/echo_icons.py <out dir>      (needs rsvg-convert and Pillow)

Where the files go:
    web/app/icon.svg                 <- echo-favicon.svg        web/app/favicon.ico <- favicon.ico
    web/app/img/echo-icon.svg        <- echo-icon.svg           web/app/img/*.png   <- the PNGs of the same name
    android/res/mipmap-xxxhdpi/ic_launcher.png      <- icon-192.png
    android/res/drawable-nodpi/ic_launcher_fg.png   <- android-fg.svg at 512 px (opaque)
    android/res/drawable-nodpi/ic_launcher_mono.png <- android-mono.svg at 512 px
    android/res/drawable-nodpi/ic_notification.png <- echo-icon-mono.svg at 512 px
    android/res/values/colors.xml icon_background = LIME
An Android adaptive icon is a 108 dp canvas of which the launcher shows at most the central 72 dp: the
Android foreground is the whole tile shrunk to 72/108, the monochrome layer the glyph at 0.58.
"""
import math, os, subprocess, sys
from PIL import Image

OUT = sys.argv[1]
os.makedirs(OUT, exist_ok=True)

LIME, INK, BLUE = '#E4FF5C', '#111111', '#2B59FF'

def leaf(x1, y1, x2, y2, w, lead=1.0, trail=0.65):
    dx, dy = x2 - x1, y2 - y1
    L = math.hypot(dx, dy); nx, ny = -dy / L, dx / L
    if ny > 0:
        nx, ny = -nx, -ny
    m1 = (x1 + dx * 0.45, y1 + dy * 0.45)
    a = (m1[0] + nx * w * 2 * lead, m1[1] + ny * w * 2 * lead)
    b = (m1[0] - nx * w * 2 * trail, m1[1] - ny * w * 2 * trail)
    c1 = (x2 + nx * w * 0.6, y2 + ny * w * 0.6)
    c2 = (x2 - nx * w * 0.4, y2 - ny * w * 0.4)
    f = lambda p: f'{p[0]:.2f} {p[1]:.2f}'
    return f'M{f((x1, y1))} C{f(a)} {f(c1)} {f((x2, y2))} C{f(c2)} {f(b)} {f((x1, y1))} Z'

# Bold glyph, in its own 100-unit space
WING_FRONT = leaf(66, 44, 38, 12, 5.7)
WING_BACK = leaf(61, 45, 27, 24, 5.2)
TAIL = 'M64 44.20 C48 45.20 30 50.92 10 59.00 L10 61.00 C30 56.62 48 53.80 64 53.80 Z'

def glyph(w1, w2, body):
    return (f'<g transform="translate(1.7 14.1)">'
            f'<path d="{WING_FRONT}" fill="{w1}"/><path d="{WING_BACK}" fill="{w2}"/>'
            f'<path d="{TAIL}" fill="{body}"/><ellipse cx="68" cy="49" rx="9.8" ry="7.2" fill="{body}"/>'
            f'<circle cx="80" cy="47" r="7.7" fill="{body}"/></g>')

def framing_tight():
    """Head-to-wing-tip midpoint on the tile centre, scale 1.08, tilted -8 deg: head and wings in the 80 % safe circle, tail to the corner."""
    sc, rot = 1.08, -8
    x, y = 53.5 + 1.7 - 50, 35.5 + 14.1 - 50
    x, y = x * sc, y * sc
    a = math.radians(rot)
    x, y = x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a)
    return f'translate({50 - x:.2f} {50 - y:.2f}) rotate({rot}) scale({sc}) translate(-50 -50)'

def framing_whole(sc):
    return f'translate(50 50) scale({sc}) translate(-50 -50)'

def svg(inner, clip=None):
    c = ''
    if clip:
        c = f'<defs><clipPath id="t">{clip}</clipPath></defs>'
        inner = f'<g clip-path="url(#t)">{inner}</g>'
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" width="100" height="100">{c}{inner}</svg>\n'

ROUND = '<rect width="100" height="100" rx="22.5"/>'
FAVR = '<rect width="100" height="100" rx="18"/>'
TIGHT = f'<g transform="{framing_tight()}">{glyph(BLUE, INK, INK)}</g>'
FILES = {
    'echo-icon.svg': svg(f'<rect width="100" height="100" fill="{LIME}"/>' + TIGHT, ROUND),
    'echo-icon-maskable.svg': svg(f'<rect width="100" height="100" fill="{LIME}"/>' + TIGHT, '<rect width="100" height="100"/>'),
    'echo-icon-apple.svg': svg(f'<rect width="100" height="100" fill="{LIME}"/>' + TIGHT, '<rect width="100" height="100"/>'),
    'echo-favicon.svg': svg(f'<rect width="100" height="100" fill="{LIME}"/>' + TIGHT, FAVR),
    'echo-icon-mono.svg': svg(f'<g transform="{framing_whole(0.86)}">{glyph("#FFFFFF", "#FFFFFF", "#FFFFFF")}</g>'),
    'echo-mark.svg': svg(f'<g transform="{framing_whole(1.0)}">{glyph("currentColor", "currentColor", "currentColor")}</g>'),
    'android-fg.svg': svg(f'<rect width="100" height="100" fill="{LIME}"/><g transform="translate(50 50) scale(0.6667) translate(-50 -50)">{TIGHT}</g>'),
    'android-mono.svg': svg(f'<g transform="{framing_whole(0.58)}">{glyph("#FFFFFF", "#FFFFFF", "#FFFFFF")}</g>'),
}
for name, content in FILES.items():
    open(os.path.join(OUT, name), 'w').write(content)

def png(src, size, dst):
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', os.path.join(OUT, dst), os.path.join(OUT, src)], check=True)

png('echo-icon.svg', 192, 'icon-192.png')
png('echo-icon.svg', 512, 'icon-512.png')
png('echo-icon-maskable.svg', 192, 'icon-maskable-192.png')
png('echo-icon-maskable.svg', 512, 'icon-maskable-512.png')
png('echo-icon-mono.svg', 512, 'icon-monochrome-512.png')
png('echo-icon-mono.svg', 96, 'badge-96.png')
png('echo-icon-apple.svg', 180, 'apple-touch-icon.png')
png('android-fg.svg', 512, 'ic_launcher_fg.png')
png('android-mono.svg', 512, 'ic_launcher_mono.png')
png('echo-icon-mono.svg', 512, 'ic_notification.png')
Image.open(os.path.join(OUT, 'ic_launcher_fg.png')).convert('RGB').save(os.path.join(OUT, 'ic_launcher_fg.png'))
for s in (16, 32, 48):
    png('echo-favicon.svg', s, f'favicon-{s}.png')
imgs = [Image.open(os.path.join(OUT, f'favicon-{s}.png')).convert('RGBA') for s in (16, 32, 48)]
imgs[2].save(os.path.join(OUT, 'favicon.ico'), sizes=[(16, 16), (32, 32), (48, 48)], append_images=imgs[:2])
Image.open(os.path.join(OUT, 'apple-touch-icon.png')).convert('RGB').save(os.path.join(OUT, 'apple-touch-icon.png'))
for s in (16, 32, 48):
    os.remove(os.path.join(OUT, f'favicon-{s}.png'))
print(sorted(os.listdir(OUT)))
