# Round 3: style E (segmented cells) with richer detail cards. Run: python mockups/gen_ctxusage3.py -> ctxu-e1..e3.svg
import os
from gen_orchestrator import t, r, logo, SB, SURF, HOV, LINE, FG, MUT, DIM, ACC, ERR, OUT
from gen_ctxusage import USE, TRACK, composer, card
from gen_ctxusage2 import cells, indE

GREY, OUTC = '#c8c8c8', '#8f7fd9'
# Real fields only: ctx.used/max/model, ctx.last + ctx.session {input, cacheRead, cacheWrite, output}, session.cost,
# usage.plan, usage.email, windows [{label, used, resetsAt, mins}] (pace = elapsed / mins).
WIN = [('5-hour', 61, '17:40', '2h 14m', 55), ('Weekly', 23, 'Mon 09:00', '4d 6h', 39)]


def pace_cells(x, y, p, pace, n, cw, ch, gap):
    k = round(p / 100 * n)
    o = ''.join(r(x + i * (cw + gap), y, cw, ch, (ERR if p >= 90 else ACC) if i < k else TRACK, 1) for i in range(n))
    px = x + pace / 100 * (n * (cw + gap) - gap)
    return o + r(px - .75, y - 3, 1.5, ch + 6, FG, .75)


def mixed_cells(x, y, n, cw, ch, gap, parts):  # parts: [(pct, color)], rest free
    o, i = [], 0
    for p, c in parts:
        for _ in range(max(1, round(p / 100 * n))):
            o.append(r(x + i * (cw + gap), y, cw, ch, c, 1)); i += 1
    o += [r(x + j * (cw + gap), y, cw, ch, TRACK, 1) for j in range(i, n)]
    return ''.join(o)


def blur_email(x, y, anchor='end'):
    return f'<g filter="url(#bl)">{t(x, y, "med@example.com", DIM, 11, anchor=anchor)}</g>'


def plan_head(o, x, y, w):
    o += [logo(x + 16, y, 'claude', 14), t(x + 36, y + 12, 'Claude', FG, 13, 600), r(x + 86, y - 1, 30, 16, HOV, 4), t(x + 101, y + 11, 'Max', MUT, 10.5, 500, anchor='middle'),
          blur_email(x + w - 16, y + 12)]


def win_rows(o, x, y, w, gap=44):
    for i, (lab, p, at, left, pace) in enumerate(WIN):
        yy = y + i * gap
        ahead = p > pace + 3
        o += [t(x + 16, yy, lab, FG, 12, 500), t(x + w - 16, yy, f'{p}%', FG, 12, 500, anchor='end'),
              pace_cells(x + 16, yy + 8, p, pace, 24, (w - 32 - 23 * 2) / 24, 8, 2),
              t(x + 16, yy + 32, f'Resets {at} · in {left}', DIM, 11),
              t(x + w - 16, yy + 32, 'Ahead of pace' if ahead else 'Under pace', MUT if ahead else DIM, 11, anchor='end')]


# ── E1: stacked sections; a Last reply / Session table ──
def cardE1(o, x, y):
    w = 340
    card(o, x, y, w, 436)
    o += [t(x + 16, y + 26, 'Context window', FG, 13, 600), t(x + w - 16, y + 26, '84k of 200k', MUT, 12, anchor='end'),
          cells(x + 16, y + 38, 42, 24, (w - 32 - 46) / 24, 8, 2, GREY),
          t(x + 16, y + 64, '42% used · 116k left', MUT, 11.5), t(x + w - 16, y + 64, 'claude-opus-4-5', DIM, 11, mono=True, anchor='end')]
    ty = y + 92
    o += [t(x + 200, ty, 'Last reply', DIM, 11, anchor='end'), t(x + w - 16, ty, 'Session', DIM, 11, anchor='end')]
    for i, (k, a, b) in enumerate([('Input', '1.2k', '41k'), ('Cache write', '1.9k', '220k'), ('Cache read', '80k', '1.9M'), ('Output', '1.2k', '18k'), ('Cost', '$0.06', '$1.84')]):
        yy = ty + 22 + i * 20
        if i == 4:
            o.append(r(x + 16, yy - 14, w - 32, 1, LINE))
            yy += 4
        o += [t(x + 16, yy, k, MUT, 12), t(x + 200, yy, a, FG, 12, mono=True, anchor='end'), t(x + w - 16, yy, b, FG, 12, mono=True, anchor='end')]
    o.append(r(x, y + 232, w, 1, LINE))
    plan_head(o, x, y + 246, w)
    win_rows(o, x, y + 290, w, 54)
    o += [r(x, y + 400, w, 36, SB), r(x, y + 400, w, 1, LINE), t(x + 16, y + 422, 'Updated 1 min ago', DIM, 11), t(x + w - 16, y + 422, 'Open usage', MUT, 11.5, 500, anchor='end')]


# ── E2: wide, two columns: context (cells colored by what fills it) | plan ──
def cardE2(o, x, y):
    w, half = 560, 280
    card(o, x, y, w, 250)
    o += [t(x + 16, y + 26, 'Context window', FG, 13, 600), t(x + half - 16, y + 26, '84k / 200k', MUT, 12, anchor='end'),
          mixed_cells(x + 16, y + 38, 24, (half - 32 - 46) / 24, 8, 2, [(40, GREY), (2, ACC), (1, OUTC)])]
    for i, (c, k, v) in enumerate([(GREY, 'Cached', '80k'), (ACC, 'New', '3.1k'), (OUTC, 'Output', '1.2k'), (TRACK, 'Free', '116k')]):
        yy = y + 74 + i * 20
        o += [r(x + 16, yy - 8, 8, 8, c, 2), t(x + 30, yy, k, MUT, 12), t(x + half - 16, yy, v, FG, 12, mono=True, anchor='end')]
    o += [r(x + 16, y + 150, half - 32, 1, LINE), t(x + 16, y + 172, 'Session', MUT, 12), t(x + half - 16, y + 172, '2.2M tokens · $1.84', FG, 12, anchor='end'),
          t(x + 16, y + 192, 'Model', MUT, 12), t(x + half - 16, y + 192, 'claude-opus-4-5', FG, 11.5, mono=True, anchor='end')]
    o.append(r(x + half, y + 16, 1, 190, LINE))
    plan_head(o, x + half, y + 14, half)
    win_rows(o, x + half, y + 62, half, 52)
    o += [r(x, y + 214, w, 36, SB), r(x, y + 214, w, 1, LINE), t(x + 16, y + 236, 'Updated 1 min ago', DIM, 11), t(x + w - 16, y + 236, 'Open usage', MUT, 11.5, 500, anchor='end')]


# ── E3: dense one-line list (fits a 250px panel): every row = label · cells · value ──
def cardE3(o, x, y):
    w = 300
    card(o, x, y, w, 348)
    o += [t(x + 16, y + 24, 'Context', FG, 12.5, 600), t(x + w - 16, y + 24, '42% · 84k / 200k', MUT, 11.5, anchor='end'),
          mixed_cells(x + 16, y + 34, 20, (w - 32 - 38) / 20, 6, 2, [(40, GREY), (2, ACC), (1, OUTC)]),
          t(x + 16, y + 58, '80k cached · 3.1k new · 1.2k out · 116k free', DIM, 11)]
    o.append(r(x + 16, y + 72, w - 32, 1, LINE))
    for i, (k, v) in enumerate([('Session', '2.2M tokens'), ('Cost', '$1.84 at API rates'), ('Model', 'claude-opus-4-5')]):
        yy = y + 92 + i * 20
        o += [t(x + 16, yy, k, DIM, 11.5), t(x + w - 16, yy, v, FG, 11.5, mono=i == 2, anchor='end')]
    o.append(r(x + 16, y + 146, w - 32, 1, LINE))
    plan_head(o, x, y + 158, w)
    win_rows(o, x, y + 198, w, 54)
    o += [r(x, y + 312, w, 36, SB), r(x, y + 312, w, 1, LINE), t(x + 16, y + 334, 'Updated 1 min ago', DIM, 11), t(x + w - 16, y + 334, 'Open usage', MUT, 11.5, 500, anchor='end')]


def page(name, title, sub, cardf, cw, ch):
    W, H = 900, 640
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
         '<defs><filter id="sh" x="-20%" y="-20%" width="140%" height="160%"><feGaussianBlur stdDeviation="10"/></filter>'
         '<filter id="bl"><feGaussianBlur stdDeviation="2.2"/></filter></defs>',
         r(0, 0, W, H, '#0e0e0e'), t(24, 30, title, FG, 14, 600), t(24, 50, sub, MUT, 12)]
    cx, cy = 300, 520
    composer(o, cx, cy, 560, indE(USE), 58)
    cardf(o, min(cx + 560 - 46 - cw + 40, W - cw - 16), cy - ch - 10)
    o.append('</svg>')
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(''.join(o))


page('ctxu-e1.svg', 'E1 · Stacked + token table', 'Context cells, then Last reply vs Session per token kind with cost, then the plan with pace marks.', cardE1, 340, 436)
page('ctxu-e2.svg', 'E2 · Two columns', 'Wide card: context cells colored by what fills them | plan windows. Each column stays short.', cardE2, 560, 250)
page('ctxu-e3.svg', 'E3 · Dense list', 'Narrow (fits a 250-300px panel): context breakdown in one line, session facts, plan with pace.', cardE3, 300, 348)
