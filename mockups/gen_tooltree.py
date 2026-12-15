# The calls under "Used N tools" drawn as a tree instead of flush-left rows.
# Run: python3 mockups/gen_tooltree.py -> mockups/tooltree-a.svg, tooltree-b.svg, tooltree-c.svg
import os
from gen_orchestrator import t, r, ico, OUT

BG, FG, MUT, DIM, LINE, ERR = '#0c0c0c', '#e6e6e6', '#b4b4b4', '#858585', '#3a3a3a', '#f7768e'
W, X, ROW = 760, 24, 26
CALLS = [('Bash', 'git status --short', ''), ('PowerShell', 'npm test -- --grep "tool list"', 'open'),
         ('PowerShell', 'sed -n 5440,5480p workspace.css', 'err'), ('Read', 'workspace.css', '')]
OUTPUT = ['$ npm test -- --grep "tool list"', '12 passing (840ms)']


def line(d):
    return f'<path d="{d}" fill="none" stroke="{LINE}" stroke-width="1"/>'


def hammer(x, y):
    return f'<path d="M{x+8} {y+6}l-6 6a1 1 0 0 1-1.4-1.4l6-6M{x+4.5} {y+2.2}c2-1.6 4.5-1.2 6 .3l2.6 2.8-2.3 2.3-4-4z" fill="none" stroke="{FG}" stroke-width="1.3" stroke-linejoin="round"/>'


def prompt(x, y, name):
    d = f'M{x+2} {y+3.5}l3.5 3.5L{x+2} {y+10.5}M{x+7} {y+11}h5.5' if name != 'Read' else f'M{x+3} {y+1.5}h5l3 3v8H{x+3}zM{x+8} {y+1.5}v3h3'
    return f'<path d="{d}" fill="none" stroke="{DIM}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'


def draw(name, style):
    indent = {'a': 20, 'b': 24, 'c': 0}[style]
    o, y, mids = [], 20, []
    o += [hammer(X, y + 7), t(X + 22, y + 18, 'Ran 3 commands and used 1 tool', FG, 12.5), ico(W - X - 14, y + 7, 'chev-d', MUT)]
    y += 30
    top = y
    ix = X + indent
    for tool, cmd, st in CALLS:
        mids.append(y + 12)
        w = len(tool) * 6.7
        o += [prompt(ix, y + 5, tool), t(ix + 22, y + 16, tool, MUT, 12, 500), t(ix + 22 + w + 8, y + 16, cmd, DIM, 11.5, mono=True),
              ico(W - X - 14, y + 5, 'chev-d' if st == 'open' else 'chev-r', DIM)]
        if st == 'err':
            o.append(ico(W - X - 36, y + 5, 'warn', ERR))
        y += ROW
        if st == 'open':
            for i, s in enumerate(OUTPUT):
                o.append(t(ix + 34, y + 16 + i * 18, s, FG if i else MUT, 11.5, mono=True))
            y += 50
    gx = X + 7.5
    if style == 'a':      # one hairline under the hammer, rows indented beside it
        o.append(line(f'M{gx} {top}V{y-4}'))
    elif style == 'b':    # trunk + a rounded elbow into every call, ending at the last one
        o.append(line(f'M{gx} {top-2}V{mids[-1]-6}'))
        o += [line(f'M{gx} {m-6}q0 6 6 6h6') for m in mids]
    else:                 # no indent: the line joins the icons, so text keeps the header's column
        stops = [20 + 14] + mids
        o += [line(f'M{gx} {a+11}V{b-10}') for a, b in zip(stops, stops[1:]) if b - a > 22]
    H = y + 14
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">' + r(0, 0, W, H, BG) + ''.join(o) + '</svg>'
    with open(os.path.join(OUT, name), 'w', encoding='utf-8') as fh:
        fh.write(svg)


for s in 'abc':
    draw(f'tooltree-{s}.svg', s)
