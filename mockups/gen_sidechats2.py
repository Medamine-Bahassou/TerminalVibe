# Round 2 (user liked A): the children show only after clicking a button inside the thread card.
# Run: python mockups/gen_sidechats2.py -> mockups/sides-d.svg … sides-g.svg
from gen_sidechats import t, r, ico, logo, dots, card, side_row, work_row, guide, frame, rest, SIDES, WORK, CW, FG, DIM, EDGE, HOV, LINE

ON = '#2e2e2e'  # a pressed control on the selected card (--ui-hover mixed a step brighter)


def tree(o, x, y, rows=('w', 's')):
    top = y
    if 'w' in rows:
        for w in WORK:
            y = work_row(o, x, y, w)
    if 's' in rows:
        for i, s in enumerate(SIDES):
            y = side_row(o, x, y, s, i == 0 and rows == ('w', 's'))
    guide(o, x, top, y)
    return y


# D: one merged button (tree icon + total + caret), bordered like a small control.
def merged(x, y, n, on=False, bright=True):
    w = 46
    c = FG if on else DIM
    return (r(x + .5, y + .5, w - 1, 19, ON if on else 'none', 6, EDGE) + ico(x + 5, y + 3, 'workflow', c)
            + t(x + 23, y + 14, n, c, 11) + ico(x + 30, y + 3, 'chev-u' if on else 'chev-d', c))


def d_closed(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, merged(x + 156, y + 27, '5'))
    rest(o, x, y, merged(x + 156, y + 31, '1'))


def d_open(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, merged(x + 156, y + 27, '5', True))
    y = tree(o, x, y)
    rest(o, x, y + 4, merged(x + 156, y + 35, '1'))


# E: quiet counts plus a caret icon button at the row's end (the only thing that opens it).
def caret(x, y, on=False):
    return (r(x, y, 20, 20, ON, 6) if on else '') + ico(x + 3, y + 3, 'chev-u' if on else 'chev-d', FG if on else DIM)


def counts(x, y, w, s):
    out = ''
    if w:
        out += ico(x, y, 'workflow', DIM) + t(x + 17, y + 11, w, DIM, 11)
        x += 30
    return out + dots(x, y, DIM) + t(x + 17, y + 11, s, DIM, 11)


def e_card(o, x, y, title, time, branch, sel, w, s, on):
    if sel:
        o.append(r(x, y, CW - 16, 50, HOV, 10))
    o += [t(x + 10, y + 20, title, FG, 13, 500), t(x + CW - 26, y + 20, time, DIM, 11, anchor='end'),
          ico(x + 10, y + 28, 'branch', DIM), t(x + 28, y + 39, branch, DIM, 11, mono=True),
          counts(x + (118 if w else 148), y + 28, w, s), logo(x + 184, y + 29, 'claude', 12), caret(x + CW - 42, y + 25, on)]
    return y + 54


def e_closed(o, x, y):
    y = e_card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, '3', '2', False)
    e_card(o, x, y + 4, 'Fix flaky checkout test', '1d', 'main', False, '', '1', False)


def e_open(o, x, y):
    y = e_card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, '3', '2', True)
    y = tree(o, x, y)
    e_card(o, x, y + 4, 'Fix flaky checkout test', '1d', 'main', False, '', '1', False)


# F: A's two chips as buttons; each opens only its own kind.
def chipb(x, y, kind, n, on=False):
    c = FG if on else DIM
    ic = dots(x + 4, y + 2, c) if kind == 'side' else ico(x + 4, y + 2, 'workflow', c)
    return r(x, y - 1, 32, 20, ON if on else 'none', 6) + ic + t(x + 21, y + 13, n, c, 11)


def f_closed(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, chipb(x + 132, y + 27, 'work', '3') + chipb(x + 166, y + 27, 'side', '2'))
    rest(o, x, y, chipb(x + 166, y + 31, 'side', '1'))


def f_open(o, x, y):
    y = card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', True, chipb(x + 132, y + 27, 'work', '3') + chipb(x + 166, y + 27, 'side', '2', True))
    y = tree(o, x, y, ('s',))
    rest(o, x, y + 4, chipb(x + 166, y + 35, 'side', '1'))


# G: D's merged button, but the list opens inside the card (the card grows; a hairline splits it).
def g_open(o, x, y):
    h = 54 + 5 * 30 + 6
    o.append(r(x, y, CW - 16, h, HOV, 10))
    card(o, x, y, 'Ship yearly billing', 'now', 'feat/billing', False, merged(x + 156, y + 27, '5', True))
    o.append(r(x + 10, y + 52, CW - 36, 1, '#2f2f2f'))
    yy = y + 56
    for w in WORK:
        yy = work_row(o, x - 12, yy, w)
    for s in SIDES:
        yy = side_row(o, x - 12, yy, s)
    rest(o, x, y + h + 2, merged(x + 156, y + h + 2 + 31, '1'))


frame('sides-d.svg', [('Collapsed', d_closed), ('Open', d_open)])
frame('sides-e.svg', [('Collapsed', e_closed), ('Open', e_open)])
frame('sides-f.svg', [('Collapsed', f_closed), ('Side chats chip clicked', f_open)])
frame('sides-g.svg', [('Collapsed', d_closed), ('Open, inside the card', g_open)])
