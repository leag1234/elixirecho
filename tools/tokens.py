#!/usr/bin/env python3
"""Echo theme tokens: single source of truth. Checks contrast, emits themes.css and markdown tables."""
import json, sys

def _lum(h):
    h = h.lstrip('#'); r, g, b = [int(h[i:i+2], 16) / 255 for i in (0, 2, 4)]
    f = lambda c: c / 12.92 if c <= 0.03928 else ((c + 0.055) / 1.055) ** 2.4
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
def cr(a, b):
    la, lb = _lum(a), _lum(b); return (max(la, lb) + 0.05) / (min(la, lb) + 0.05)

ROLES = [
 ('bg', 'App background'),
 ('surface', 'Cards, sheets, dialogs, banners'),
 ('surface-2', 'Containers: list hover, quoted reply, poll option, day separator'),
 ('surface-3', 'Higher containers: composer field, input fill, pressed state'),
 ('text', 'Main text and icons'),
 ('text-muted', 'Secondary text, timestamps outside bubbles, placeholder'),
 ('line', 'Dividers, input outline, focus-free borders (non-text, 1 px)'),
 ('primary', 'Main actions: send, primary button, links, active switch'),
 ('on-primary', 'Text and icons on primary'),
 ('primary-soft', 'Tonal containers: Write button, selected chip, poll choice, join moment'),
 ('on-primary-soft', 'Text and icons on primary-soft'),
 ('bubble-mine', 'My message bubble'),
 ('on-bubble-mine', 'Text in my bubble'),
 ('bubble-mine-meta', 'Time, sent and received ticks in my bubble'),
 ('tick-read', 'Read ticks in my bubble'),
 ('bubble-theirs', 'Their message bubble'),
 ('on-bubble-theirs', 'Text in their bubble'),
 ('bubble-theirs-meta', 'Time in their bubble'),
 ('seal', 'Seal (logo, send and verify moments)'),
 ('on-seal', 'Icon on the seal'),
 ('accent', 'Unread badge, verified check, unread time'),
 ('on-accent', 'Text on accent'),
 ('warning-bg', 'Notices, bot warning card, offline bar'),
 ('on-warning', 'Text on warning-bg'),
 ('danger', 'Failed message icon, destructive actions (text on bg)'),
]

T = {
 'prairie': {
  'light': dict(bg='#F7F6F1', surface='#FFFFFF', s2='#EEEDE6', s3='#E6E5DC', text='#1B1C1A', muted='#4A4B47', line='#CFCEC5',
                primary='#3E5AA8', on_primary='#FFFFFF', ps='#DCE3FF', on_ps='#0E1B42',
                mine='#DCE3FF', on_mine='#0E1B42', mine_meta='#4A5785', tick='#3E5AA8',
                theirs='#FFFFFF', on_theirs='#1B1C1A', theirs_meta='#5A5B56',
                seal='#D9482B', on_seal='#FFFFFF', accent='#C23A1F', on_accent='#FFFFFF', warn='#FFE9C7', on_warn='#4A2800', danger='#BA1A1A'),
  'dark': dict(bg='#121311', surface='#1B1C19', s2='#242522', s3='#2E2F2B', text='#E4E3DC', muted='#C6C5BC', line='#45463F',
               primary='#B3C5FF', on_primary='#0F2A6B', ps='#2B3F7A', on_ps='#DCE3FF',
               mine='#2B3F7A', on_mine='#DCE3FF', mine_meta='#AEBCEB', tick='#FFE07A',
               theirs='#2E2F2B', on_theirs='#E4E3DC', theirs_meta='#BAB9B0',
               seal='#FF8A6B', on_seal='#3A0A00', accent='#FFB4A2', on_accent='#5C1405', warn='#4A3000', on_warn='#FFDDB0', danger='#FFB4AB'),
 },
 'pop': {
  'light': dict(bg='#FFF8E6', surface='#FFFFFF', s2='#FFF0C9', s3='#FFE8AD', text='#17140F', muted='#565046', line='#DDD0AE',
                primary='#5A3FD0', on_primary='#FFFFFF', ps='#FFE45C', on_ps='#17140F',
                mine='#D9CCFF', on_mine='#17140F', mine_meta='#463B78', tick='#1F45E0',
                theirs='#FFFFFF', on_theirs='#17140F', theirs_meta='#5E574B',
                seal='#E8492A', on_seal='#17140F', accent='#E8492A', on_accent='#17140F', warn='#FFF0B3', on_warn='#3D2E00', danger='#B3261E'),
  'dark': dict(bg='#16141F', surface='#201D2B', s2='#2A2638', s3='#353047', text='#F3EFE6', muted='#C9C2D6', line='#3D3850',
               primary='#C9B8FF', on_primary='#2A1670', ps='#FFE45C', on_ps='#17140F',
               mine='#4B3A99', on_mine='#F3EFFF', mine_meta='#D3C9F7', tick='#FFE45C',
               theirs='#2A2638', on_theirs='#F3EFE6', theirs_meta='#C2BBD0',
               seal='#FF8A6E', on_seal='#17140F', accent='#FF8A6E', on_accent='#17140F', warn='#4A3A00', on_warn='#FFE9A0', danger='#FFB4AB'),
 },
 'jardin': {
  'light': dict(bg='#F2F5EB', surface='#FAFCF4', s2='#E5EBDA', s3='#DCE3CF', text='#1A1C16', muted='#46493F', line='#C6CAB9',
                primary='#3B6634', on_primary='#FFFFFF', ps='#C9EBB9', on_ps='#0D2109',
                mine='#FFDCC2', on_mine='#2E1500', mine_meta='#6B4A2E', tick='#3B6634',
                theirs='#FFFFFF', on_theirs='#1A1C16', theirs_meta='#5C6054',
                seal='#B5532F', on_seal='#FFFFFF', accent='#3B6634', on_accent='#FFFFFF', warn='#FFDDB8', on_warn='#2B1700', danger='#BA1A1A'),
  'dark': dict(bg='#11140F', surface='#1A1D17', s2='#23281F', s3='#2D3328', text='#E2E4D9', muted='#C5C8B9', line='#44483D',
               primary='#A4D597', on_primary='#0B3907', ps='#244E1F', on_ps='#C9EBB9',
               mine='#683C16', on_mine='#FFDCC2', mine_meta='#E6BC98', tick='#A4D597',
               theirs='#2D3328', on_theirs='#E2E4D9', theirs_meta='#B9BDAE',
               seal='#E08A63', on_seal='#2E1000', accent='#A4D597', on_accent='#0B3907', warn='#4A2C00', on_warn='#FFDDB8', danger='#FFB4AB'),
 },
 'terrasse': {
  'light': dict(bg='#FBF6EE', surface='#FFFFFF', s2='#F5EADB', s3='#EFE0CC', text='#231A14', muted='#6A584B', line='#E2CFBA',
                primary='#A63F21', on_primary='#FFFFFF', ps='#F7E2C8', on_ps='#3D2304',
                mine='#A63F21', on_mine='#FFF7F0', mine_meta='#FFDCC9', tick='#FFE08A',
                theirs='#FFFFFF', on_theirs='#231A14', theirs_meta='#6E5C4F',
                seal='#A63F21', on_seal='#FFFFFF', accent='#B87A0E', on_accent='#231A14', warn='#FBE3B0', on_warn='#3D2600', danger='#B3261E'),
  'dark': dict(bg='#17120F', surface='#201914', s2='#2A211B', s3='#352A22', text='#F5ECE2', muted='#C4B2A3', line='#3A2E26',
               primary='#F2936D', on_primary='#2B0D02', ps='#3D2B12', on_ps='#F7E2C8',
               mine='#93381C', on_mine='#FFF1E8', mine_meta='#F6C3AA', tick='#FFE08A',
               theirs='#2A211B', on_theirs='#F5ECE2', theirs_meta='#C4B2A3',
               seal='#F2936D', on_seal='#2B0D02', accent='#F0B84E', on_accent='#2B1A00', warn='#4A3200', on_warn='#FFE1A6', danger='#FFB4AB'),
 },
}
KEYMAP = dict(bg='bg', surface='surface', s2='surface-2', s3='surface-3', text='text', muted='text-muted', line='line',
              primary='primary', on_primary='on-primary', ps='primary-soft', on_ps='on-primary-soft',
              mine='bubble-mine', on_mine='on-bubble-mine', mine_meta='bubble-mine-meta', tick='tick-read',
              theirs='bubble-theirs', on_theirs='on-bubble-theirs', theirs_meta='bubble-theirs-meta',
              seal='seal', on_seal='on-seal', accent='accent', on_accent='on-accent', warn='warning-bg', on_warn='on-warning', danger='danger')

# Prairie hues: (hue, on-hue, soft, on-soft, soft-meta, read tick on soft)
HUES = {
 'cornflower': dict(light=('#3E5AA8', '#FFFFFF', '#DCE3FF', '#0E1B42', '#4A5785', '#3E5AA8'), dark=('#B3C5FF', '#0F2A6B', '#2B3F7A', '#DCE3FF', '#AEBCEB', '#FFE07A')),
 'poppy':      dict(light=('#B3361C', '#FFFFFF', '#FFDAD2', '#3D0A00', '#8A3A28', '#B3361C'), dark=('#FFB4A2', '#5C1405', '#7A2A18', '#FFDAD2', '#F2B5A6', '#FFE07A')),
 'buttercup':  dict(light=('#7A5900', '#FFFFFF', '#FFE7A3', '#261A00', '#6B5200', '#7A5900'), dark=('#F2C14E', '#3F2E00', '#5B4300', '#FFE7A3', '#E6CB86', '#B3E3FF')),
 'sage':       dict(light=('#3F6A3A', '#FFFFFF', '#D2EBC8', '#0D2109', '#3F5F38', '#3F6A3A'), dark=('#A6D6A0', '#0F3A10', '#2F5129', '#D2EBC8', '#B3D2AA', '#FFE07A')),
 'lavender':   dict(light=('#6B4FA0', '#FFFFFF', '#EBDDFF', '#22104A', '#5E4A86', '#6B4FA0'), dark=('#D3BBFF', '#3A2170', '#52397F', '#EBDDFF', '#CDBBEA', '#FFE07A')),
 'sea':        dict(light=('#1D6674', '#FFFFFF', '#CDE7EE', '#06262E', '#3F5F68', '#1D6674'), dark=('#88D1E2', '#00363F', '#1B4A5A', '#D7EEF8', '#A2C6D5', '#FFE07A')),
}

# Accent colours (Appearance): same shape as HUES; they apply to every theme and override the Prairie hues.
ACCENTS = {
 'bleuet':     dict(light=('#3E5AA8', '#FFFFFF', '#DCE3FF', '#0E1B42', '#4A5785', '#3E5AA8'), dark=('#B3C5FF', '#0F2A6B', '#2B3F7A', '#DCE3FF', '#AEBCEB', '#FFE07A')),
 'ocean':      dict(light=('#0B6A9E', '#FFFFFF', '#D3ECFA', '#062E45', '#2F5D78', '#0B6A9E'), dark=('#8FD0F5', '#063049', '#124B6E', '#D3ECFA', '#A8CDE3', '#FFE07A')),
 'lagon':      dict(light=('#0B6E63', '#FFFFFF', '#CDEFE9', '#06322C', '#2E5E57', '#0B6E63'), dark=('#7ED8CB', '#053A33', '#11504A', '#CDEFE9', '#A6D3CC', '#FFE07A')),
 'prairie':    dict(light=('#2F6E24', '#FFFFFF', '#DCF2C8', '#173A10', '#3B5E30', '#2F6E24'), dark=('#A8DD8E', '#173A10', '#2C5422', '#DCF2C8', '#B5D4A6', '#FFE07A')),
 'moutarde':   dict(light=('#7A5600', '#FFFFFF', '#F6E7BC', '#3D2C02', '#6A5320', '#7A5600'), dark=('#F0C95C', '#3D2C02', '#5A440E', '#F6E7BC', '#E2CC8E', '#B3E3FF')),
 'abricot':    dict(light=('#A2461A', '#FFFFFF', '#FBDDCB', '#47200A', '#7E4A30', '#A2461A'), dark=('#FFB38A', '#47200A', '#6A3416', '#FBDDCB', '#EDBFA5', '#FFE07A')),
 'coquelicot': dict(light=('#B0322A', '#FFFFFF', '#FAD5D1', '#4A1210', '#8A3A33', '#B0322A'), dark=('#FFA59C', '#4A1210', '#6E2520', '#FAD5D1', '#EDB2AB', '#FFE07A')),
 'framboise':  dict(light=('#A32A5E', '#FFFFFF', '#F8D3E2', '#45102A', '#7E3A58', '#A32A5E'), dark=('#F7A0C4', '#45102A', '#64203F', '#F8D3E2', '#E6B0C6', '#FFE07A')),
 'lavande':    dict(light=('#6446B0', '#FFFFFF', '#E5DCFA', '#2A1A50', '#5A4A86', '#6446B0'), dark=('#C9B5FF', '#2A1A50', '#43327A', '#E5DCFA', '#C7BAEA', '#FFE07A')),
 'ardoise':    dict(light=('#4A5562', '#FFFFFF', '#E1E5EA', '#1D232A', '#4A5562', '#4A5562'), dark=('#C3CCD7', '#1D232A', '#39424D', '#E1E5EA', '#BAC3CE', '#FFE07A')),
}

# Chat wallpapers (Appearance): 4 corner colours (light), and the doodles' colour in light. In dark, the
# doodles are painted with the same gradient on a near-black ground, which only shows it faintly.
WALLPAPERS = {
 'prairie': (['#D7E8A2', '#A5D29A', '#72B996', '#C8DF92'], '#4E7A3A'),
 'lagon':   (['#B4EDE4', '#8CCFE6', '#B8E7CB', '#86D3C6'], '#2C7A72'),
 'abricot': (['#FFD8B8', '#FFB9A2', '#FFE4A8', '#F7AFAE'], '#A2512E'),
 'lavande': (['#DCCCFF', '#BDB6F6', '#F3CAE9', '#C9D6FF'], '#6450AE'),
 'aube':    (['#FFCCDA', '#CAD6FF', '#FFE7C8', '#E4CBFF'], '#8A5A86'),
 'ocean':   (['#A6CCF3', '#86AFEA', '#ADE0EC', '#96BDDB'], '#2F5F96'),
 'sable':   (['#F0DFBD', '#E3CCA6', '#F6EAD0', '#DCC6A4'], '#8B6B3E'),
 'menthe':  (['#C9EED6', '#A8DFC3', '#E0F3CC', '#BAE6DB'], '#3E7F62'),
}

AV = dict(
 light=dict(bg=['#CFE6D7', '#D6E2F5', '#F1D6E6', '#F7DCC6', '#E0DAF7', '#CFE8E7', '#F4D3D0', '#EDE5C0'], on='#1B1C1A',
            name=['#2A7553', '#3563A8', '#9A4383', '#A04A1A', '#5F4FC2', '#1C7272', '#AD3F36', '#6E600E']),
 dark=dict(bg=['#2F5A43', '#34507A', '#6A3A5E', '#7A4422', '#4B4189', '#245E5D', '#7A3530', '#5E5418'], on='#F2F0EA',
           name=['#7FD1A8', '#9DBEF0', '#E3A6D2', '#F2AE7E', '#B9AEF5', '#7FD3D1', '#F2A39C', '#D6C774']),
)

def checks():
    bad, worst = [], {}
    def need(label, a, b, m):
        r = cr(a, b)
        worst.setdefault(label.split(':')[0], []).append(r)
        if r < m: bad.append(f'{label} {a} on {b} = {r:.2f} < {m}')
    for th, modes in T.items():
        for mo, c in modes.items():
            p = f'{th}/{mo}'
            for fg, bg in [('text', 'bg'), ('text', 'surface'), ('text', 's2'), ('text', 's3'), ('muted', 'bg'), ('muted', 'surface'), ('muted', 's2'),
                           ('on_primary', 'primary'), ('on_ps', 'ps'), ('on_mine', 'mine'), ('mine_meta', 'mine'),
                           ('on_theirs', 'theirs'), ('theirs_meta', 'theirs'), ('on_accent', 'accent'), ('on_warn', 'warn'),
                           ('primary', 'bg'), ('primary', 'surface'), ('danger', 'bg')]:
                need(f'{p}:{fg}/{bg}', c[fg], c[bg], 4.5)
            for fg, bg in [('tick', 'mine'), ('seal', 'bg'), ('on_seal', 'seal'), ('accent', 'bg'), ('line', 'bg')]:
                need(f'{p}:{fg}/{bg}', c[fg], c[bg], 3 if fg != 'line' else 1.3)
            for i, n in enumerate(AV[mo]['name']):
                need(f'{p}:name{i}/theirs', n, c['theirs'], 4.5)
        for mo in ('light', 'dark'):
            c = modes[mo]
            for hn, h in HUES.items():
                hue, on, soft, on_soft, meta, tick = h[mo]
                need(f'{th}/{mo}:hue {hn} on', on, hue, 4.5) if th == 'prairie' else None
                if th == 'prairie':
                    need(f'prairie/{mo}:hue {hn} soft', on_soft, soft, 4.5)
                    need(f'prairie/{mo}:hue {hn} meta', meta, soft, 4.5)
                    need(f'prairie/{mo}:hue {hn} tick', tick, soft, 3)
                    need(f'prairie/{mo}:hue {hn} hue/bg', hue, c['bg'], 4.5)
    for mo in ('light', 'dark'):
        for b in AV[mo]['bg']:
            need(f'avatar/{mo}', AV[mo]['on'], b, 4.5)
    # Accents: on every theme's background; plain bubbles (Appearance: "coloured bubbles" off) use surface-3.
    for an, a in ACCENTS.items():
        for mo in ('light', 'dark'):
            hue, on, soft, on_soft, meta, tick = a[mo]
            need(f'accent/{mo}:{an} on', on, hue, 4.5)
            need(f'accent/{mo}:{an} soft', on_soft, soft, 4.5)
            need(f'accent/{mo}:{an} meta', meta, soft, 4.5)
            need(f'accent/{mo}:{an} tick', tick, soft, 3)
            for th, modes in T.items():
                need(f'accent/{mo}:{an} on {th} bg', hue, modes[mo]['bg'], 4.5)
                need(f'accent/{mo}:{an} on {th} surface', hue, modes[mo]['surface'], 4.5)
    for th, modes in T.items():
        for mo, c in modes.items():
            need(f'plain/{th}/{mo}: text', c['text'], c['s3'], 4.5)
            need(f'plain/{th}/{mo}: meta', c['muted'], c['s3'], 4.5)
            need(f'plain/{th}/{mo}: tick', c['primary'], c['s3'], 3)
    return bad

def css():
    out = ['/* Echo themes: generated from tokens.py. Do not edit by hand. */', '']
    for th, modes in T.items():
        for mo, c in modes.items():
            # The second selector lets a theme card in Settings preview its palette in place.
            out.append(f':root[data-theme="{th}"][data-scheme="{mo}"], :root[data-scheme="{mo}"] [data-theme-preview="{th}"] {{')
            for k, name in KEYMAP.items():
                out.append(f'  --{name}: {c[k]};')
            out.append(f'  --bar: {c["bg"]};')
            out.append(f'  --focus: {c["primary"]};')
            out.append('}')
    out.append('')
    for mo in ('light', 'dark'):
        out.append(f':root[data-scheme="{mo}"] {{')
        for i, (b, n) in enumerate(zip(AV[mo]['bg'], AV[mo]['name'])):
            out.append(f'  --avatar-{i+1}: {b}; --name-{i+1}: {n};')
        out.append(f'  --on-avatar: {AV[mo]["on"]};')
        out.append('}')
    out.append('')
    out.append('/* Prairie: per-conversation hue. Set data-hue on the chat screen root and on list avatars. */')
    for mo in ('light', 'dark'):
        for hn, h in HUES.items():
            hue, on, soft, on_soft, meta, tick = h[mo]
            out.append(f':root[data-theme="prairie"][data-scheme="{mo}"] [data-hue="{hn}"] {{')
            out.append(f'  --primary: {hue}; --on-primary: {on}; --focus: {hue};')
            out.append(f'  --primary-soft: {soft}; --on-primary-soft: {on_soft};')
            out.append(f'  --bubble-mine: {soft}; --on-bubble-mine: {on_soft}; --bubble-mine-meta: {meta}; --tick-read: {tick};')
            out.append('}')
    out.append('')
    out.append('/* Accent colour chosen in Appearance: every theme, over the Prairie hues. */')
    for an, a in ACCENTS.items():
        for mo in ('light', 'dark'):
            hue, on, soft, on_soft, meta, tick = a[mo]
            out.append(f':root[data-accent="{an}"][data-scheme="{mo}"], :root[data-accent="{an}"][data-scheme="{mo}"] [data-hue] {{')
            out.append(f'  --primary: {hue}; --on-primary: {on}; --focus: {hue};')
            out.append(f'  --primary-soft: {soft}; --on-primary-soft: {on_soft};')
            out.append(f'  --bubble-mine: {soft}; --on-bubble-mine: {on_soft}; --bubble-mine-meta: {meta}; --tick-read: {tick};')
            out.append('}')
    out.append('')
    out.append('/* Discreet bubbles ("coloured bubbles" off): my messages on a neutral surface. */')
    out.append(':root[data-bubbles="plain"], :root[data-bubbles="plain"] [data-hue] {')
    out.append('  --bubble-mine: var(--surface-3); --on-bubble-mine: var(--text); --bubble-mine-meta: var(--text-muted); --tick-read: var(--primary);')
    out.append('}')
    out.append('')
    out.append('/* Chat wallpapers: gradient (--wall-bg) under the doodles (--wall-ink through img/doodles.svg). */')
    grad = lambda c: ', '.join(f'radial-gradient(circle at {x}, {col}, transparent 70%)' for x, col in zip(['0% 0%', '100% 0%', '100% 100%', '0% 100%'], c))
    for wn, (c, ink) in WALLPAPERS.items():
        # The second selector: a wallpaper swatch in Appearance previews itself (data-wall-preview).
        out.append(f':root[data-wall="{wn}"][data-scheme="light"], :root[data-scheme="light"] [data-wall-preview="{wn}"] {{ --wall-bg: {grad(c)}, {c[0]}; --wall-ink: {ink}; --wall-ink-opacity: .3; }}')
        out.append(f':root[data-wall="{wn}"][data-scheme="dark"], :root[data-scheme="dark"] [data-wall-preview="{wn}"] {{ --wall-bg: {grad([x + "2E" for x in c])}, #0C0D0C; --wall-ink: {grad(c)}, {c[1]}; --wall-ink-opacity: .7; }}')
    out.append('')
    out.append(':root.scheme-light { color-scheme: light; }')
    out.append(':root.scheme-dark { color-scheme: dark; }')
    return '\n'.join(out) + '\n'

def md_table():
    themes = list(T)
    head = '| Token | Role | ' + ' | '.join(f'{t.capitalize()} light | {t.capitalize()} dark' for t in themes) + ' |'
    sep = '| --- | --- | ' + ' | '.join('--- | ---' for _ in themes) + ' |'
    rows = [head, sep]
    inv = {v: k for k, v in KEYMAP.items()}
    for name, role in ROLES:
        k = inv[name]
        cells = []
        for t in themes:
            cells += [f'`{T[t]["light"][k]}`', f'`{T[t]["dark"][k]}`']
        rows.append(f'| `--{name}` | {role} | ' + ' | '.join(cells) + ' |')
    return '\n'.join(rows)

def md_hues():
    rows = ['| Hue | Light: primary · soft (my bubble) · on-soft · meta | Dark: primary · soft (my bubble) · on-soft · meta |', '| --- | --- | --- |']
    for hn, h in HUES.items():
        l, d = h['light'], h['dark']
        rows.append(f'| {hn} | `{l[0]}` · `{l[2]}` · `{l[3]}` · `{l[4]}` | `{d[0]}` · `{d[2]}` · `{d[3]}` · `{d[4]}` |')
    return '\n'.join(rows)

def md_avatars():
    rows = ['| # | Light bg | Light name | Dark bg | Dark name |', '| --- | --- | --- | --- | --- |']
    for i in range(8):
        rows.append(f'| {i+1} | `{AV["light"]["bg"][i]}` | `{AV["light"]["name"][i]}` | `{AV["dark"]["bg"][i]}` | `{AV["dark"]["name"][i]}` |')
    rows.append(f'| letter | `{AV["light"]["on"]}` | | `{AV["dark"]["on"]}` | |')
    return '\n'.join(rows)

# Usage:
#   python3 tools/tokens.py web/app/themes.css           check contrast, write the CSS (fails if a check fails)
#   python3 tools/tokens.py --tables                     print the markdown tables of the spec
if __name__ == '__main__':
    if '--tables' in sys.argv:
        print(md_table() + '\n\n' + md_hues() + '\n\n' + md_avatars())
        sys.exit(0)
    b = checks()
    print('\n'.join(b) if b else 'ALL CONTRAST CHECKS PASS')
    if b:
        sys.exit(1)
    if len(sys.argv) > 1:
        open(sys.argv[1], 'w').write(css())
