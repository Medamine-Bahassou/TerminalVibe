# Composer context + plan-usage indicators: 3 options (indicator in the bar, narrow bar, pinned detail card).
# Run: python mockups/gen_ctxusage.py -> mockups/ctxu-a.svg, ctxu-b.svg, ctxu-c.svg
import math, os
from gen_orchestrator import t, r, logo, BG, SB, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC, ERR, OUT

CTX = dict(p=42, used='84k', max='200k', left='116k', last='3.1k new · 80k cached · 1.2k out',
           sess='41k new · 1.9M cached · 18k out', cost='$1.84', model='claude-opus-4-5')
USE = [('5-hour', 61, '2h 14m'), ('Weekly', 23, '4d 6h')]
HOT = [('5-hour', 93, '38m'), ('Weekly', 71, '4d 6h')]
TRACK = '#2a2a2a'


def arc(cx, cy, R, p, c, sw=2.2, track=TRACK):
    L = 2 * math.pi * R
    return (f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="none" stroke="{track}" stroke-width="{sw}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="none" stroke="{c}" stroke-width="{sw}" stroke-linecap="round" '
            f'stroke-dasharray="{L*p/100:.1f} {L:.1f}" transform="rotate(-90 {cx} {cy})"/>')


def bar(x, y, w, p, c=None, h=4):
    c = c or (ERR if p >= 90 else FG if False else ACC)
    return r(x, y, w, h, TRACK, h / 2) + r(x, y, max(h, w * p / 100), h, c, h / 2)


def col(p):  # quiet fill, red only near the limit
    return ERR if p >= 90 else '#b4b4b4'


def composer(o, x, y, w, ind, ind_w):
    """Chat composer box; ind(o, x, y) draws the indicator group ending left of the send button."""
    o += [r(x, y, w, 92, SB, 12, EDGE), t(x + 14, y + 26, 'Ask Claude to change something…', DIM, 13)]
    by = y + 56
    o.append(f'<path d="M{x+18} {by+7}h10M{x+23} {by+2}v10" stroke="{MUT}" stroke-width="1.3" stroke-linecap="round"/>')
    o += [logo(x + 44, by, 'claude', 14), t(x + 63, by + 11, 'Opus 4.5' if w > 300 else '', MUT, 12)]
    o += [r(x + w - 38, by - 6, 26, 26, ACC, 13),
          f'<path d="M{x+w-25} {by+12}V{by+1}M{x+w-30} {by+6}l5-5 5 5" stroke="#0d1017" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round"/>']
    ind(o, x + w - 46 - ind_w, by - 7)


def card(o, x, y, w, h):
    o.append(f'<rect x="{x}" y="{y+6}" width="{w}" height="{h}" rx="10" fill="#000" opacity=".35" filter="url(#sh)"/>')
    o.append(r(x, y, w, h, SURF, 10, '#262626'))


def frame(name, title, sub, draw):
    W, H = 960, 480
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
         '<defs><filter id="sh" x="-20%" y="-20%" width="140%" height="160%"><feGaussianBlur stdDeviation="10"/></filter></defs>',
         r(0, 0, W, H, '#0e0e0e'), t(24, 30, title, FG, 14, 600), t(24, 50, sub, MUT, 12),
         t(24, 462, 'Wide chat · detail card (hover, click pins)', DIM, 11), t(680, 462, 'Panel width 250 · normal / near limit', DIM, 11)]
    draw(o)
    o.append('</svg>')
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(''.join(o))


# ── A: ring + number, grouped in one quiet chip; card = two titled sections with bars ──
def indA(use, narrow=False):
    def f(o, x, y):
        top = max(u[1] for u in use)
        o.append(r(x, y, 112 if not narrow else 92, 26, HOV, 8))
        o += [arc(x + 14, y + 13, 5.5, CTX['p'], '#b4b4b4'), t(x + 24, y + 17, f"{CTX['p']}%", MUT, 11, mono=True)]
        o.append(r(x + 54, y + 7, 1, 12, '#333'))
        if narrow:
            o += [arc(x + 68, y + 13, 5.5, top, col(top)), t(x + 78, y + 17, f'{top}', ERR if top >= 90 else MUT, 11, mono=True)]
        else:
            o += [logo(x + 61, y + 6, 'claude', 13), t(x + 78, y + 17, f'{top}%', ERR if top >= 90 else MUT, 11, mono=True)]
    return f


def cardA(o, x, y):
    w = 300
    card(o, x, y, w, 256)
    o += [t(x + 16, y + 26, 'Context window', FG, 13, 600), t(x + w - 16, y + 26, f"{CTX['p']}%", FG, 13, 500, anchor='end'),
          bar(x + 16, y + 38, w - 32, CTX['p'], '#b4b4b4'),
          t(x + 16, y + 60, f"{CTX['used']} of {CTX['max']} tokens", MUT, 12), t(x + w - 16, y + 60, f"{CTX['left']} left", DIM, 12, anchor='end')]
    for i, (k, v) in enumerate([('Last reply', '3.1k new · 80k cached'), ('Session', f"{CTX['cost']} at API rates")]):
        o += [t(x + 16, y + 84 + i * 20, k, DIM, 11.5), t(x + 96, y + 84 + i * 20, v, FG, 11.5)]
    o.append(r(x, y + 118, w, 1, LINE))
    o += [logo(x + 16, y + 132, 'claude', 14), t(x + 36, y + 144, 'Claude plan', FG, 13, 600)]
    for i, (lab, p, rs) in enumerate(USE):
        yy = y + 168 + i * 44
        o += [t(x + 16, yy, lab, MUT, 12), t(x + w - 16, yy, f'{p}%', FG, 12, 500, anchor='end'),
              bar(x + 16, yy + 8, w - 32, p, '#b4b4b4'), t(x + 16, yy + 26, f'resets in {rs}', DIM, 11)]


# ── B: one 28px icon button with two stacked mini bars (no text); card = compact table rows ──
def indB(use):
    def f(o, x, y):
        top = max(u[1] for u in use)
        o.append(r(x, y, 28, 26, HOV, 8))
        o += [bar(x + 6, y + 8, 16, CTX['p'], '#c8c8c8', 3), bar(x + 6, y + 15, 16, top, col(top), 3)]
    return f


def cardB(o, x, y):
    w = 320
    card(o, x, y, w, 196)
    o += [t(x + 16, y + 26, 'Usage', FG, 13, 600), t(x + w - 16, y + 26, CTX['model'], DIM, 11, mono=True, anchor='end')]
    rows = [('Context', CTX['p'], f"{CTX['used']} / {CTX['max']}")] + [(l, p, f'resets {rs}') for l, p, rs in USE]
    for i, (lab, p, meta) in enumerate(rows):
        yy = y + 54 + i * 32
        if i == 1:
            o.append(r(x + 16, yy - 18, w - 32, 1, LINE))
        o += [t(x + 16, yy, lab, MUT, 12), bar(x + 84, yy - 6, 90, p, col(p) if i else '#c8c8c8'),
              t(x + 184, yy, f'{p}%', FG, 12, 500, mono=True), t(x + w - 16, yy, meta, DIM, 11, anchor='end')]
    o.append(r(x, y + 150, w, 46, '#191919', 0))
    o += [r(x, y + 150, w, 1, LINE), t(x + 16, y + 178, 'Session', DIM, 11.5), t(x + 72, y + 178, f"{CTX['cost']} · 1.9M cached", MUT, 11.5),
          t(x + w - 16, y + 178, 'Open usage', ACC, 11.5, anchor='end')]


# ── C: concentric gauge (outer = context, inner = plan) + the hotter number; card = two big rings side by side ──
def indC(use, narrow=False):
    def f(o, x, y):
        top = max(u[1] for u in use)
        o.append(r(x, y, 54 if not narrow else 28, 26, HOV, 8))
        o += [arc(x + 14, y + 13, 7, CTX['p'], '#c8c8c8', 1.8), arc(x + 14, y + 13, 3.8, top, col(top) if top >= 90 else ACC, 1.8)]
        if not narrow:
            o.append(t(x + 27, y + 17, f"{CTX['p']}%", MUT, 11, mono=True))
    return f


def cardC(o, x, y):
    w = 320
    card(o, x, y, w, 210)
    for i, (lab, p, c, l1, l2) in enumerate([('Context', CTX['p'], '#c8c8c8', f"{CTX['used']} of {CTX['max']}", f"{CTX['left']} left"),
                                              ('5-hour limit', USE[0][1], ACC, 'Claude plan', f'resets in {USE[0][2]}')]):
        cx = x + 80 + i * 160
        o += [arc(cx, y + 64, 32, p, c, 5), t(cx, y + 70, f'{p}%', FG, 16, 600, anchor='middle'),
              t(cx, y + 122, lab, FG, 12.5, 500, anchor='middle'), t(cx, y + 140, l1, MUT, 11.5, anchor='middle'),
              t(cx, y + 156, l2, DIM, 11, anchor='middle')]
    o.append(r(x + w / 2, y + 24, 1, 136, LINE))
    o += [r(x, y + 172, w, 1, LINE), t(x + 16, y + 196, 'Weekly', DIM, 11.5), bar(x + 70, y + 190, 120, USE[1][1], ACC),
          t(x + 200, y + 196, f'{USE[1][1]}%', MUT, 11.5, mono=True), t(x + w - 16, y + 196, CTX['cost'] + ' session', DIM, 11.5, anchor='end')]


def page(name, title, sub, ind, ind_w, cardf, card_h, narrow_ind, narrow_w, cw=320):
    def draw(o):
        composer(o, 24, 350, 540, ind(USE), ind_w)
        cardf(o, 24 + 540 - 46 - cw, 350 - card_h - 10)
        composer(o, 680, 150, 250, narrow_ind(USE), narrow_w)
        composer(o, 680, 290, 250, narrow_ind(HOT), narrow_w)
    frame(name, title, sub, draw)


page('ctxu-a.svg', 'A · Ring + number chip', 'Both meters in one quiet chip: context ring 42%, then the agent logo + its tightest plan window.',
     indA, 112, cardA, 256, lambda u: indA(u, True), 92, 300)
page('ctxu-b.svg', 'B · Twin mini bars', 'One 28px button, two stacked bars (top context, bottom plan). Numbers live in the card.',
     indB, 28, cardB, 196, indB, 28)
page('ctxu-c.svg', 'C · Concentric gauge', 'Outer ring context, inner ring plan usage (accent, red near the limit) + context %.',
     indC, 54, cardC, 210, lambda u: indC(u, True), 28)
