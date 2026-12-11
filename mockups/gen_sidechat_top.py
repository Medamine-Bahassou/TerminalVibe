# Side chat top: "Side chat of …" as a description + "Show beside the thread" in the floating corner group.
import os
BG, SURF, HOVER, LINE, EDGE = '#141414', '#1c1c1c', '#222', '#242424', '#2b2b2b'
FG, MUTED, DIM, ACC = '#e6e6e6', '#8a8a8a', '#666', '#5b9cf5'
W, H = 1000, 230
TITLE = 'add possibility to choose to show remaining or used quotas, in [Image 1] and [Image 2]'
OUT = os.path.dirname(os.path.abspath(__file__))

def t(x, y, s, size=13, fill=FG, w=400, mono=False, anchor='start', extra=''):
    fam = 'Geist Mono, monospace' if mono else 'Geist, Inter, Segoe UI, sans-serif'
    s = s.replace('&', '&amp;').replace('<', '&lt;')
    return f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" font-weight="{w}" fill="{fill}" text-anchor="{anchor}" {extra}>{s}</text>'

def r(x, y, w, h, fill, rx=0, stroke=None):
    st = f' stroke="{stroke}"' if stroke else ''
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}"{st}/>'

def ico(kind, cx, cy, c=MUTED):
    s = f'fill="none" stroke="{c}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"'
    x, y = cx - 7, cy - 7
    if kind == 'bottom':
        return f'<rect x="{x}" y="{y}" width="14" height="14" rx="2.5" {s}/><line x1="{x}" y1="{y+9.5}" x2="{x+14}" y2="{y+9.5}" {s}/>'
    if kind == 'right':
        return f'<rect x="{x}" y="{y}" width="14" height="14" rx="2.5" {s}/><line x1="{x+9.5}" y1="{y}" x2="{x+9.5}" y2="{y+14}" {s}/><path d="M{x+6.5} {y+4.5} l-2.5 2.5 l2.5 2.5" {s}/>'
    if kind == 'in':
        return f'<path d="M{x+6} {y} h6 a2 2 0 0 1 2 2 v10 a2 2 0 0 1 -2 2 h-10 a2 2 0 0 1 -2 -2 v-6" {s}/><path d="M{x+9.5} {y+4.5} l-6 6 M{x+3.5} {y+5.5} v5 h5" {s}/>'
    if kind == 'chat':
        return f'<circle cx="{cx}" cy="{cy}" r="6.5" {s}/>' + ''.join(f'<circle cx="{cx+d}" cy="{cy}" r="0.9" fill="{c}"/>' for d in (-3, 0, 3))
    if kind == 'ctx':
        return f'<path d="M{x+13} {y+12} v-3 a4 4 0 0 0 -4 -4 h-8 M{x+5} {y+1} l-4 4 l4 4" {s}/>'

def float_group(right_x, buttons, sep=False, hi=None):
    # .tg-float: --bg tile, 2px padding, 28px buttons, 8px corners
    n = len(buttons); w = n * 28 + 4 + (9 if sep else 0)
    x0 = right_x - w
    out = r(x0, 8, w, 32, BG, 8)
    x = x0 + 2
    for i, b in enumerate(buttons):
        if sep and i == 1:
            out += f'<line x1="{x+4}" y1="16" x2="{x+4}" y2="32" stroke="{LINE}"/>'; x += 9
        if hi == i: out += r(x, 10, 28, 28, HOVER, 6)
        out += ico(b, x + 14, 24, FG if hi == i else MUTED); x += 28
    return out, x0

def history(y0):
    out = r(560, y0, 400, 34, SURF, 10) + t(576, y0 + 21, 'can u make the remaining toggle easier to find?', 13, FG)
    out += t(40, y0 + 64, 'Claude · Opus 5.5', 12, DIM)
    out += t(40, y0 + 88, 'Sure — it lives under Settings → Threads → Display. I can add a shortcut', 13, FG)
    out += t(40, y0 + 108, 'next to the usage meter too.', 13, FG)
    return out

def frame(name, body, caption):
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H+28}" viewBox="0 0 {W} {H+28}">'
    svg += r(0, 0, W, H + 28, '#0e0e0e') + t(12, 19, caption, 12, MUTED, 500)
    svg += f'<g transform="translate(0,28)">' + r(0, 0, W, H, BG) + body + '</g></svg>'
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(svg)

TRUNC = TITLE[:62] + '…'

# A: one quiet line, no hairline; plain dim description, title in muted (not bold, no ↗). Dock button first in the float group.
g, gx = float_group(W - 12, ['in', 'bottom', 'right'], hi=0)
a = ico('chat', 24, 24, DIM) + t(38, 28.5, 'Side chat of', 12, DIM) + t(112, 28.5, TRUNC, 12, MUTED)
a += g + r(gx - 54, 46, 140, 22, SURF, 6, EDGE) + t(gx + 16, 61, 'Show beside the thread', 11, FG, anchor='middle')
a += history(88)
frame('sidechat-a.svg', a, 'A · one quiet line (12px dim + muted title), dock icon joins the corner group (tooltip shown)')

# B: description as a centered caption over the history (scrolls with it); dock icon split from the panel toggles by a hairline.
g, gx = float_group(W - 12, ['in', 'bottom', 'right'], sep=True)
b = g + t(W / 2 - 260, 64, 'Side chat of', 12, DIM)
b += t(W / 2 - 186, 64, TRUNC, 12, MUTED) + f'<line x1="40" y1="80" x2="{W-40}" y2="80" stroke="{LINE}"/>'
b += history(96)
frame('sidechat-b.svg', b, 'B · centered caption above the history with a hairline under it; dock icon set apart in the group')

# C: two-line header block (label above, title below in fg 13px/500), no bar chrome; dock icon as its own tile left of the group.
g, gx = float_group(W - 12, ['bottom', 'right'])
d, dx = float_group(gx - 6, ['in'])
c = d + g + t(40, 30, 'Side chat of', 11.5, DIM) + t(40, 50, TRUNC, 13, FG, 500)
c += history(88)
frame('sidechat-c.svg', c, 'C · small label over the title (two-line header, no bar), dock icon as its own tile beside the group')
print('ok')
