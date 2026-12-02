# Round 2: 4 more context/usage indicator styles. Run: python mockups/gen_ctxusage2.py -> mockups/ctxu-d..g.svg
import math
from gen_orchestrator import t, r, logo, SB, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC, ERR
from gen_ctxusage import CTX, USE, HOT, TRACK, arc, bar, col, composer, card, frame

GREY = '#b4b4b4'


def page(name, title, sub, ind, ind_w, cardf, card_h, narrow_ind, narrow_w, cw=320, extra=None):
    def draw(o):
        composer(o, 24, 350, 540, ind(USE), ind_w)
        if extra:
            extra(o, 24, 350, 540, USE)
        if cardf:
            cardf(o, 24 + 540 - 46 - cw, 350 - card_h - 10)
        composer(o, 680, 150, 250, narrow_ind(HOT if False else USE), narrow_w)
        composer(o, 680, 290, 250, narrow_ind(HOT), narrow_w)
        if extra:
            extra(o, 680, 150, 250, USE, True)
            extra(o, 680, 290, 250, HOT, True)
    frame(name, title, sub, draw)


# ── D: text meter. Mono "84k / 200k" over a 2px line; plan as "5h 61%" ──
def indD(use, narrow=False):
    def f(o, x, y):
        top = max(use, key=lambda u: u[1])
        if not narrow:
            o += [t(x + 8, y + 15, f"{CTX['used']} / {CTX['max']}", MUT, 11, mono=True), bar(x + 8, y + 20, 70, CTX['p'], GREY, 2)]
            o += [t(x + 92, y + 15, f"5h {top[1]}%", ERR if top[1] >= 90 else MUT, 11, mono=True), bar(x + 92, y + 20, 44, top[1], col(top[1]), 2)]
        else:
            o += [t(x + 4, y + 15, f"{CTX['p']}%", MUT, 11, mono=True), bar(x + 4, y + 20, 26, CTX['p'], GREY, 2),
                  t(x + 40, y + 15, f"{top[1]}%", ERR if top[1] >= 90 else MUT, 11, mono=True), bar(x + 40, y + 20, 26, top[1], col(top[1]), 2)]
    return f


def cardD(o, x, y):
    w = 320
    card(o, x, y, w, 170)
    rows = [('Context', f"{CTX['used']} / {CTX['max']}", CTX['p'], GREY), ('5-hour', 'resets 2h 14m', USE[0][1], ACC), ('Weekly', 'resets 4d 6h', USE[1][1], ACC)]
    for i, (k, meta, p, c) in enumerate(rows):
        yy = y + 30 + i * 40
        o += [t(x + 16, yy, k, FG, 12.5, 500), t(x + 90, yy, meta, DIM, 11.5, mono=True), t(x + w - 16, yy, f'{p}%', FG, 12.5, 500, mono=True, anchor='end'),
              bar(x + 16, yy + 9, w - 32, p, c, 2)]
    o += [r(x, y + 146, w, 1, LINE), t(x + 16, y + 162, f"Session {CTX['cost']} · {CTX['model']}", DIM, 11, mono=True)]


# ── E: segmented cells. 10 cells per meter, like a level meter; card = labelled cell rows ──
def cells(x, y, p, n, cw, ch, gap, c):
    k = round(p / 100 * n)
    return ''.join(r(x + i * (cw + gap), y, cw, ch, c if i < k else TRACK, 1) for i in range(n))


def indE(use, narrow=False):
    def f(o, x, y):
        top = max(u[1] for u in use)
        n = 5 if narrow else 8
        w = n * 4 + (n - 1) * 1.5 + 12
        o.append(r(x, y, w, 26, HOV, 8))
        o += [cells(x + 6, y + 7, CTX['p'], n, 4, 5, 1.5, GREY), cells(x + 6, y + 14, top, n, 4, 5, 1.5, col(top) if top >= 90 else ACC)]
    return f


def cardE(o, x, y):
    w = 320
    card(o, x, y, w, 186)
    o += [t(x + 16, y + 26, 'Context', FG, 13, 600), t(x + w - 16, y + 26, f"{CTX['used']} of {CTX['max']}", MUT, 12, mono=True, anchor='end'),
          cells(x + 16, y + 38, CTX['p'], 20, 12.6, 8, 2, GREY), t(x + 16, y + 64, f"{CTX['p']}% used · {CTX['left']} left", DIM, 11.5)]
    o += [r(x + 16, y + 80, w - 32, 1, LINE), logo(x + 16, y + 92, 'claude', 14), t(x + 36, y + 104, 'Claude plan', FG, 13, 600)]
    for i, (lab, p, rs) in enumerate(USE):
        yy = y + 132 + i * 26
        o += [t(x + 16, yy, lab, MUT, 12), cells(x + 72, yy - 8, p, 20, 6, 8, 2, ACC), t(x + 240, yy, f'{p}%', FG, 12, 500, mono=True),
              t(x + w - 16, yy, rs, DIM, 11, anchor='end')]


# ── F: composer top-edge bubble (like the side-chats bubble), details open as the side-chats tray ──
def indF(use, narrow=False):
    return lambda o, x, y: None


def bubble(o, x, y, w, use, narrow=False):
    top = max(use, key=lambda u: u[1])
    bw = 112 if not narrow else 86
    bx, by = x + w - bw - 14, y - 12
    o.append(r(bx, by, bw, 22, SB, 11, EDGE))
    o += [arc(bx + 13, by + 11, 4.5, CTX['p'], GREY, 1.8), t(bx + 22, by + 15, f"{CTX['p']}%", MUT, 11, mono=True)]
    if narrow:
        o += [arc(bx + 54, by + 11, 4.5, top[1], col(top[1]) if top[1] >= 90 else ACC, 1.8), t(bx + 63, by + 15, f"{top[1]}", ERR if top[1] >= 90 else MUT, 11, mono=True)]
    else:
        o += [logo(bx + 52, by + 4, 'claude', 13), t(bx + 69, by + 15, f"{top[1]}%", MUT, 11, mono=True), t(bx + 100, by + 15, '', DIM, 11)]


def trayF(o, x, y, w, use, narrow=False):
    if narrow:
        return bubble(o, x, y, w, use, True)
    # open tray: sits on the composer's top edge, full composer width
    ty, th = y - 128, 128 + 12
    o.append(r(x + 8, ty, w - 16, th, SURF, 10, EDGE))
    o += [t(x + 22, ty + 22, 'Usage', MUT, 12, 500), f'<path d="M{x+64} {ty+14}l4 4 4-4" stroke="{DIM}" stroke-width="1.3" fill="none"/>']
    rows = [('Context', f"{CTX['used']} of {CTX['max']} · {CTX['left']} left", CTX['p'], GREY), ('5-hour', 'resets in 2h 14m', use[0][1], ACC), ('Weekly', 'resets in 4d 6h', use[1][1], ACC)]
    for i, (k, meta, p, c) in enumerate(rows):
        yy = ty + 36 + i * 28
        if i == 1:
            o.append(r(x + 20, yy, w - 40, 26, HOV, 6))
        o += [t(x + 28, yy + 17, k, FG, 12.5), t(x + 100, yy + 17, meta, DIM, 11.5), bar(x + w - 180, yy + 11, 110, p, c),
              t(x + w - 30, yy + 17, f'{p}%', FG, 12, 500, mono=True, anchor='end')]
    composer(o, x, y, w, lambda *a: None, 0)


# ── G: filled pie + breakdown of what fills the context (cached / new / output / free) as one stacked bar ──
def pie(cx, cy, R, p, c):
    a = 2 * math.pi * p / 100
    ex, ey = cx + R * math.sin(a), cy - R * math.cos(a)
    return (f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="none" stroke="#3a3a3a" stroke-width="1.2"/>'
            f'<path d="M{cx} {cy}L{cx} {cy-R}A{R} {R} 0 {1 if p > 50 else 0} 1 {ex:.2f} {ey:.2f}z" fill="{c}"/>')


def indG(use, narrow=False):
    def f(o, x, y):
        top = max(u[1] for u in use)
        o += [pie(x + 14, y + 13, 6.5, CTX['p'], GREY), pie(x + 36, y + 13, 6.5, top, col(top) if top >= 90 else ACC)]
    return f


def cardG(o, x, y):
    w = 320
    card(o, x, y, w, 214)
    o += [t(x + 16, y + 26, 'Context', FG, 13, 600), t(x + w - 16, y + 26, f"{CTX['used']} of {CTX['max']} · {CTX['p']}%", MUT, 12, anchor='end')]
    parts = [(38.5, '#c8c8c8', 'Cached', '77k'), (2, ACC, 'New', '3.1k'), (1.5, '#8f7fd9', 'Output', '1.2k')]
    bx, bw = x + 16, w - 32
    o.append(r(bx, y + 38, bw, 8, TRACK, 4))
    cx = bx
    for p, c, *_ in parts:
        o.append(r(cx, y + 38, bw * p / 100, 8, c, 0)); cx += bw * p / 100
    for i, (p, c, k, v) in enumerate(parts + [(0, TRACK, 'Free', CTX['left'])]):
        lx = bx + i * 74
        o += [r(lx, y + 60, 8, 8, c, 2), t(lx + 13, y + 68, k, MUT, 11.5), t(lx + 13, y + 84, v, FG, 11.5, mono=True)]
    o += [r(x, y + 100, w, 1, LINE), logo(x + 16, y + 112, 'claude', 14), t(x + 36, y + 124, 'Claude plan', FG, 13, 600)]
    for i, (lab, p, rs) in enumerate(USE):
        cxp = x + 32 + i * 150
        o += [pie(cxp, y + 160, 14, p, ACC), t(cxp + 24, y + 156, f'{lab} · {p}%', FG, 12, 500), t(cxp + 24, y + 172, f'resets {rs}', DIM, 11)]
    o += [t(x + 16, y + 204, f"Session {CTX['cost']} at API rates", DIM, 11)]


page('ctxu-d.svg', 'D · Text meter', 'Numbers first: mono "84k / 200k" and "5h 61%", each over a 2px line. No ring.',
     indD, 140, cardD, 170, lambda u: indD(u, True), 70)
page('ctxu-e.svg', 'E · Segmented cells', 'Two rows of small cells (context grey, plan accent) in one button; card uses the same cells.',
     indE, 58, cardE, 186, lambda u: indE(u, True), 42)
page('ctxu-f.svg', 'F · Composer-edge bubble + tray', 'A bubble on the composer\'s top edge (like side chats); it opens the side-chats tray with all meters.',
     indF, 0, None, 0, lambda u: indF(u, True), 0, extra=trayF)
page('ctxu-g.svg', 'G · Pies + context breakdown', 'Two small filled pies; the card splits the context into cached / new / output / free.',
     indG, 44, cardG, 214, lambda u: indG(u, True), 44)
