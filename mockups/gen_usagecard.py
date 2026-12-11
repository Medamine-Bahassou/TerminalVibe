# Composer usage card (plan windows), round 4: five structures, each shown normal + near the limit.
# Run: python3 mockups/gen_usagecard.py -> mockups/usage-a..e.svg
# Real fields only: plan.name/plan/bin, windows [{label, used, resetsAt, mins}], _usageAt. Pace, "% at reset" and
# "runs out at" are derived from used vs. the window's elapsed share (no history, so no sparkline).
import os
from gen_orchestrator import t, r, logo, ico, SB, SURF, HOV, LINE, FG, MUT, DIM, ACC, OK, ERR, WARN, OUT

TRACK, EDGE2 = '#2c2c2c', '#262626'
# label, used %, elapsed %, resets at, left, forecast (kind, text)
NORMAL = [('Session', 17, 53, '14:29', '2h 20m', ('ok', 'Lasts until reset · ends near 32%')),
          ('Weekly', 60, 74, 'ven. 7:59', '1d 19h', ('ok', 'Lasts until reset · ends near 81%'))]
HOT = [('Session', 92, 84, '14:29', '48m', ('bad', 'Runs out ~14:03, 26m before reset')),
       ('Weekly', 71, 74, 'ven. 7:59', '1d 19h', ('ok', 'On pace · ends near 95%'))]


def heat(p):
    return ERR if p >= 90 else WARN if p >= 70 else ACC


def pace_word(p, e):
    return 'Ahead of pace' if p > e + 5 else 'Under pace' if p < e - 5 else 'On pace'


def refresh(x, y, c=MUT):  # lucide refresh-cw scaled 24 -> 14px
    return (f'<g transform="translate({x} {y}) scale(.5833)" fill="none" stroke="{c}" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">'
            '<path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8"/><path d="M21 3v5h-5"/>'
            '<path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16"/><path d="M8 16H3v5"/></g>')


def card(o, x, y, w, h, foot=0):
    """Popover shell: --ui-surface, 10px corners, deep shadow; optional --ui-sidebar footer strip."""
    o.append(f'<rect x="{x}" y="{y+8}" width="{w}" height="{h}" rx="10" fill="#000" opacity=".45" filter="url(#sh)"/>')
    o.append(r(x, y, w, h, SURF, 10, EDGE2))
    if foot:
        fy = y + h - foot
        o.append(f'<path d="M{x+.5} {fy}H{x+w-.5}V{y+h-10}a9.5 9.5 0 0 1 -9.5 9.5H{x+10}a9.5 9.5 0 0 1 -9.5 -9.5Z" fill="{SB}"/>')
        o.append(r(x, fy, w, 1, LINE))


def head(o, x, y, w, right=''):
    o += [logo(x + 16, y + 17, 'claude', 14), t(x + 38, y + 29, 'Claude Code', FG, 13, 600),
          r(x + 124, y + 17, 28, 16, HOV, 4), t(x + 138, y + 29, 'Pro', MUT, 11, 500, anchor='middle')]
    if right:
        o.append(right)


def foot_std(o, x, y, w, link=False):  # refresh · updated · Open usage
    o += [refresh(x + 12, y + 11), t(x + 34, y + 22, 'Updated 1 min ago', DIM, 11)]
    if link:
        o += [t(x + w - 32, y + 22, 'Open usage', MUT, 12, 500, anchor='end'), ico(x + w - 28, y + 11, 'ext', MUT)]
    else:
        o += [r(x + w - 96, y + 6, 86, 24, 'none', 6, '#3a3a3a'), t(x + w - 53, y + 22, 'Open usage', FG, 12, 500, anchor='middle')]


def bar(x, y, w, p, c, h=6, track=TRACK):
    return r(x, y, w, h, track, h / 2) + (r(x, y, max(h, w * p / 100), h, c, h / 2) if p else '')


# ── A · Calm bars: the current card, cells → one smooth bar, a quiet pace tick, link footer ──
def cardA(o, x, y, wins):
    w, h = 280, 212
    card(o, x, y, w, h, 36)
    head(o, x, y, w)
    for i, (lab, p, e, at, left, _) in enumerate(wins):
        yy = y + 64 + i * 58
        c = heat(p)
        o += [t(x + 16, yy, lab, FG, 12.5, 500), t(x + w - 16, yy, f'{p}%', c if p >= 70 else FG, 12.5, 500, anchor='end'),
              bar(x + 16, yy + 9, w - 32, p, c), r(x + 16 + (w - 32) * e / 100 - 1, yy + 5, 2, 14, MUT, 1),
              t(x + 16, yy + 34, f'Resets {at} · in {left}', DIM, 11), t(x + w - 16, yy + 34, pace_word(p, e), MUT if p > e + 5 else DIM, 11, anchor='end')]
    foot_std(o, x, y + h - 36, w, link=True)
    return h


# ── B · Two rings: glanceable tiles side by side, pace tick on the ring ──
def ring(cx, cy, R, p, e, c, sw=5):
    import math
    L = 2 * math.pi * R
    a = math.radians(e / 100 * 360 - 90)
    tx, ty = cx + math.cos(a) * R, cy + math.sin(a) * R
    return (f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="none" stroke="{TRACK}" stroke-width="{sw}"/>'
            f'<circle cx="{cx}" cy="{cy}" r="{R}" fill="none" stroke="{c}" stroke-width="{sw}" stroke-linecap="round" '
            f'stroke-dasharray="{L*p/100:.1f} {L:.1f}" transform="rotate(-90 {cx} {cy})"/>'
            f'<circle cx="{tx:.1f}" cy="{ty:.1f}" r="2.2" fill="{FG}" stroke="{SURF}" stroke-width="1.5"/>')


def cardB(o, x, y, wins):
    w, h = 280, 236
    card(o, x, y, w, h, 36)
    head(o, x, y, w)
    half = (w - 32) / 2
    o.append(r(x + w / 2, y + 60, 1, 120, LINE))
    for i, (lab, p, e, at, left, _) in enumerate(wins):
        cx = x + 16 + half * i + half / 2
        c = heat(p)
        o += [ring(cx, y + 94, 28, p, e, c), t(cx, y + 99, f'{p}%', c if p >= 70 else FG, 14, 600, anchor='middle'),
              t(cx, y + 144, lab, FG, 12.5, 500, anchor='middle'), t(cx, y + 162, f'Resets in {left}', MUT, 11, anchor='middle'),
              t(cx, y + 178, at, DIM, 11, anchor='middle')]
    foot_std(o, x, y + h - 36, w)
    return h


# ── C · Forecast: usage bar over a thin time bar, then where this window ends up ──
def cardC(o, x, y, wins):
    w, h = 300, 220
    card(o, x, y, w, h, 36)
    head(o, x, y, w)
    for i, (lab, p, e, at, left, (kind, fc)) in enumerate(wins):
        yy = y + 66 + i * 68
        c = heat(p)
        o += [t(x + 16, yy, lab, FG, 12.5, 500), t(x + w - 16, yy, f'{p}%', c if p >= 70 else FG, 12.5, 500, anchor='end'),
              t(x + w - 50, yy, f'{left} left ·', DIM, 11, anchor='end'),
              bar(x + 16, yy + 9, w - 32, p, c), bar(x + 16, yy + 18, w - 32, e, '#5a5a5a', 2, '#242424'),
              ico(x + 16, yy + 28, 'check' if kind == 'ok' else 'warn', OK if kind == 'ok' else ERR),
              t(x + 36, yy + 39, fc, MUT if kind == 'ok' else FG, 11.5)]
    foot_std(o, x, y + h - 36, w, link=True)
    return h


# ── D · Dense rows: one line per window, no footer strip; Open usage is a menu row ──
def cardD(o, x, y, wins):
    w, h = 300, 166
    card(o, x, y, w, h)
    head(o, x, y, w, t(x + w - 38, y + 29, '1m ago', DIM, 11, anchor='end') + refresh(x + w - 30, y + 18))
    o.append(r(x + 12, y + 46, w - 24, 1, LINE))
    for i, (lab, p, e, at, left, _) in enumerate(wins):
        yy = y + 54 + i * 32
        c = heat(p)
        bx, bw = x + 78, w - 78 - 112
        o += [t(x + 16, yy + 20, lab, FG, 12.5, 500), bar(bx, yy + 13, bw, p, c, 5), r(bx + bw * e / 100 - .75, yy + 10, 1.5, 11, MUT, .75),
              t(x + w - 74, yy + 20, f'{p}%', c if p >= 70 else FG, 12.5, 500, anchor='end'),
              t(x + w - 16, yy + 20, left, DIM, 11, anchor='end')]
    o.append(r(x + 12, y + 122, w - 24, 1, LINE))
    o += [ico(x + 16, y + 136, 'ext', MUT), t(x + 38, y + 147, 'Open usage', FG, 12.5)]
    return h


# ── E · Headline: the window closest to its limit is the hero (what's left), the other is one quiet row ──
def cardE(o, x, y, wins):
    w, h = 280, 222
    card(o, x, y, w, h, 36)
    head(o, x, y, w)
    hero = max(wins, key=lambda u: u[1] / max(u[2], 1))
    rest = [u for u in wins if u is not hero]
    lab, p, e, at, left, (kind, fc) = hero
    c = heat(p)
    o += [t(x + 16, y + 66, lab, MUT, 12), t(x + 16, y + 94, f'{100 - p}%', c if p >= 70 else FG, 24, 600),
          t(x + 16 + 15 * len(str(100 - p)) + 26, y + 94, 'left', MUT, 13),
          t(x + w - 16, y + 80, f'Resets in {left}', FG if kind == 'bad' else MUT, 12, anchor='end'),
          t(x + w - 16, y + 95, at, DIM, 11, anchor='end'),
          bar(x + 16, y + 106, w - 32, p, c), r(x + 16 + (w - 32) * e / 100 - 1, y + 102, 2, 14, MUT, 1)]
    o += [ico(x + 16, y + 122, 'warn' if kind == 'bad' else 'check', ERR if kind == 'bad' else OK), t(x + 36, y + 133, fc, FG if kind == 'bad' else MUT, 11.5)]
    o.append(r(x + 16, y + 146, w - 32, 1, LINE))
    for j, (l2, p2, e2, at2, left2, _) in enumerate(rest):
        yy = y + 164 + j * 24
        c2 = heat(p2)
        o += [t(x + 16, yy + 4, l2, MUT, 12), bar(x + 76, yy - 1, w - 76 - 108, p2, c2, 4),
              t(x + w - 70, yy + 4, f'{p2}%', c2 if p2 >= 70 else FG, 12, 500, anchor='end'), t(x + w - 16, yy + 4, left2, DIM, 11, anchor='end')]
    foot_std(o, x, y + h - 36, w, link=True)
    return h


def page(name, title, sub, cardf, cw):
    W, H = 2 * cw + 3 * 32, 340
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">',
         '<defs><filter id="sh" x="-30%" y="-30%" width="160%" height="170%"><feGaussianBlur stdDeviation="12"/></filter></defs>',
         r(0, 0, W, H, '#141414'), t(32, 32, title, FG, 14, 600), t(32, 52, sub, MUT, 12)]
    for i, (cap, wins) in enumerate([('Normal', NORMAL), ('Near the limit', HOT)]):
        cx = 32 + i * (cw + 32)
        o.append(t(cx, 86, cap, DIM, 11))
        cardf(o, cx, 98, wins)
    o.append('</svg>')
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(''.join(o))


page('usage-a.svg', 'A · Calm bars', 'Today\'s card, quieter: one smooth bar per window, a gray pace tick, Open usage as a link.', cardA, 280)
page('usage-b.svg', 'B · Rings', 'Two ring tiles side by side; the dot on each ring is where an even pace would be now.', cardB, 280)
page('usage-c.svg', 'C · Forecast', 'Usage bar over a thin time bar, then where the window ends at this pace (check / warning icon).', cardC, 300)
page('usage-d.svg', 'D · Dense rows', 'One line per window (label · bar · % · time left); Open usage is a menu row. Shortest card.', cardD, 300)
page('usage-e.svg', 'E · Headline', 'The window closest to its limit is the hero, shown as what is left; the other window is one quiet row.', cardE, 280)
