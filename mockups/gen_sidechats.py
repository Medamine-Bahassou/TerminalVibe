# Side chats folded under their thread card in the threads sidebar (instead of a separate "Side chats" shelf).
# Run: python mockups/gen_sidechats.py -> mockups/sides-a.svg, sides-b.svg, sides-c.svg
import os
from gen_orchestrator import t, r, ico, logo, state, SB, HOV, LINE, EDGE, FG, MUT, DIM, ACC, OUT

CW = 250  # sidebar width
SIDES = [('Why refresh runs twice', 'claude', '3m', False), ('Can we drop jose?', 'codex', '', True)]
WORK = [('run', 'Pricing card toggle', 'codex', '2m'), ('ask', 'Stripe price IDs', 'claude', '1m'),
        ('done', 'Checkout tests', 'opencode', '4m')]


def dots(x, y, c=DIM):  # ph-chat-circle-dots
    sw = f'fill="none" stroke="{c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
    return (f'<path d="M{x+2.2} {y+10.2}A6 6 0 1 1 {x+4} {y+12}L{x+1.5} {y+12.6}z" {sw}/>'
            + ''.join(f'<circle cx="{x+cx}" cy="{y+7}" r=".8" fill="{c}"/>' for cx in (4.5, 7, 9.5)))


def card(o, x, y, title, time, branch, sel, chips=''):
    if sel:
        o.append(r(x, y, CW - 16, 50, HOV, 10))
    o += [t(x + 10, y + 20, title, FG, 13, 500), t(x + CW - 26, y + 20, time, DIM, 11, anchor='end'),
          ico(x + 10, y + 28, 'branch', DIM), t(x + 28, y + 39, branch, DIM, 11, mono=True),
          logo(x + CW - 40, y + 29, 'claude', 12), chips]
    return y + 54


def side_row(o, x, y, s, hov=False):
    title, lg, tm, run = s
    if hov:
        o.append(r(x + 18, y, CW - 34, 30, HOV, 6))
    o += [ico(x + 24, y + 8, 'spin', ACC) if run else dots(x + 24, y + 8), t(x + 46, y + 20, title, FG if run else MUT, 12.5),
          logo(x + CW - 64, y + 9, lg, 12)]
    if tm:
        o.append(t(x + CW - 26, y + 20, tm, DIM, 11, anchor='end'))
    return y + 30


def work_row(o, x, y, w):
    st, title, lg, tm = w
    o += [state(x + 24, y + 8, st), t(x + 46, y + 20, title, FG if st in ('run', 'ask') else MUT, 12.5),
          logo(x + CW - 64, y + 9, lg, 12), t(x + CW - 26, y + 20, tm, DIM, 11, anchor='end')]
    return y + 30


def guide(o, x, top, y):
    o.append(r(x + 13, top, 1, y - top - 4, LINE))


def chip(x, y, kind, n, on=False):  # meta-row count chip; on = expanded
    bg = r(x - 4, y - 3, 30, 18, HOV if not on else '#2c2c2c', 6) if on else ''
    c = FG if on else DIM
    ic = dots(x, y - 1, c) if kind == 'side' else ico(x, y - 1, 'workflow', c)
    return bg + ic + t(x + 17, y + 10, n, c, 11)


def frame(name, panels):
    W = 24 + len(panels) * (CW + 24)
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="420" viewBox="0 0 {W} 420">', r(0, 0, W, 420, '#0e0e0e')]
    for i, (label, draw) in enumerate(panels):
        x = 24 + i * (CW + 24)
        o += [t(x, 24, label, MUT, 12, 500), r(x, 36, CW, 370, SB, 8), ico(x + 14, 50, 'chev-d', DIM), t(x + 34, 61, 'Threads', MUT, 12, 500)]
        draw(o, x + 8, 76)
    o.append('</svg>')
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(''.join(o))


def rest(o, x, y, chips=''):
    return card(o, x, y + 4, 'Fix flaky checkout test', '1d', 'main', False, chips)


# A: count chips in the card's meta row are the toggle. The tree mixes workers and side chats.
def a_closed(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, chip(x + 136, y + 30, 'work', '3') + chip(x + 170, y + 30, 'side', '2'))
    rest(o, x, y, chip(x + 170, y + 34, 'side', '1'))


def a_open(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, chip(x + 136, y + 30, 'work', '3', True) + chip(x + 170, y + 30, 'side', '2', True))
    top = y
    for w in WORK:
        y = work_row(o, x, y, w)
    for i, s in enumerate(SIDES):
        y = side_row(o, x, y, s, i == 0)
    guide(o, x, top, y)
    rest(o, x, y + 4, chip(x + 170, y + 38, 'side', '1'))


# B: a quiet summary row under the card is the disclosure; open, it heads the tree.
def summary(o, x, y, text, open_, icons):
    o += [ico(x + 22, y + 8, 'chev-d' if open_ else 'chev-r', DIM), t(x + 42, y + 20, text, DIM if open_ else MUT, 12)]
    for i, k in enumerate(icons):
        xx = x + CW - 40 - i * 18
        o.append(state(xx, y + 8, k) if k in ('run', 'ask', 'done') else dots(xx, y + 8))
    return y + 28


def b_closed(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True)
    top = y
    y = summary(o, x, y, '3 workers · 2 side chats', False, ['ask', 'run'])
    guide(o, x, top, y + 4)
    y = rest(o, x, y + 2)
    top = y
    y = summary(o, x, y, '1 side chat', False, [])
    guide(o, x, top, y + 4)


def b_open(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True)
    top = y
    y = summary(o, x, y, '3 workers · 2 side chats', True, [])
    for w in WORK:
        y = work_row(o, x, y, w)
    for i, s in enumerate(SIDES):
        y = side_row(o, x, y, s, i == 0)
    guide(o, x, top, y)
    y = rest(o, x, y + 2)
    top = y
    y = summary(o, x, y, '1 side chat', False, [])
    guide(o, x, top, y + 4)


# C: two sub-groups under the card, each with its own fold (like the composer's side-chats tray header).
def group(o, x, y, kind, label, n, open_, rows):
    o += [ico(x + 22, y + 7, 'chev-d' if open_ else 'chev-r', DIM),
          dots(x + 40, y + 7) if kind == 'side' else ico(x + 40, y + 7, 'workflow', DIM),
          t(x + 60, y + 19, label, MUT, 12, 500), t(x + CW - 26, y + 19, n, DIM, 11, anchor='end')]
    y += 28
    if open_:
        for row in rows:
            y = row(o, y)
    return y


def c_closed(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True)
    top = y
    y = group(o, x, y, 'work', 'Workers', '3', True, [lambda o, y, w=w: work_row(o, x, y, w) for w in WORK])
    y = group(o, x, y, 'side', 'Side chats', '2', False, [])
    guide(o, x, top, y)
    y = rest(o, x, y + 2)
    top = y
    y = group(o, x, y, 'side', 'Side chats', '1', False, [])
    guide(o, x, top, y)


def c_open(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True)
    top = y
    y = group(o, x, y, 'work', 'Workers', '3', False, [])
    y = group(o, x, y, 'side', 'Side chats', '2', True, [lambda o, y, s=s, i=i: side_row(o, x, y, s, i == 0) for i, s in enumerate(SIDES)])
    guide(o, x, top, y)
    y = rest(o, x, y + 2)
    top = y
    y = group(o, x, y, 'side', 'Side chats', '1', False, [])
    guide(o, x, top, y)


frame('sides-a.svg', [('Collapsed', a_closed), ('Open (chip clicked)', a_open)])
frame('sides-b.svg', [('Collapsed', b_closed), ('Open', b_open)])
frame('sides-c.svg', [('Workers open, side chats folded', c_closed), ('Side chats open', c_open)])
