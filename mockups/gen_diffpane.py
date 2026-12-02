# Diff pane file list restyled like the Files tab: 3 options. Run: python mockups/gen_diffpane.py
import os, sys
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from gen_explorer import *  # noqa: F401,F403 (tokens + t/r/ico/fico helpers)

ADD, DEL = '#7fb069', '#d16969'  # stand-ins for --ui-success / --ui-error
FILES = [('mockups', 'explorer-a.svg', 'A', 60, 0), ('mockups', 'explorer-b.svg', 'A', 58, 0), ('mockups', 'explorer-c.svg', 'A', 49, 0),
         ('mockups', 'gen_explorer.py', 'A', 41, 0), ('', 'app.js', 'M', 62, 1), ('electron', 'main.js', 'M', 31, 0),
         ('electron', 'preload.js', 'M', 2, 0), ('scripts', 'build-icons.js', 'M', 1, 1), ('', 'workspace.css', 'M', 14, 0)]


def frame2(body, label):
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W+PX}" height="{H+44}" viewBox="0 0 {W+PX} {H+44}">',
         r(0, 0, W + PX, H + 44, '#0e0e0e'), t(12, 26, label, MUT, 12, 500)]
    y0 = 44
    o += [r(0, y0, PX, H, BG), t(12, y0 + 30, 'chat', DIM, 11), r(PX, y0, 1, H, LINE)]
    x = PX + 1
    o += [r(x, y0, W, 34, SB), r(x, y0 + 33, W, 1, LINE), r(x + 4, y0, 150, 34, BG)]
    o += [ico(x + 13, y0 + 10, 'file', FG), t(x + 32, y0 + 21, '9 changed files', FG, 12, 500), ico(x + 134, y0 + 10, 'x', DIM)]
    o.append(body(x, y0 + 34))
    o.append('</svg>')
    return ''.join(o)


def head(o, x, y):  # like the Files header: title + quiet totals + collapse
    o += [t(x + 14, y + 25, 'Changes', FG, 13, 500), t(x + 80, y + 25, '+318', ADD, 11, 500, True), t(x + 116, y + 25, '−2', DEL, 11, 500, True),
          t(x + 140, y + 25, '9 files', DIM, 11), ico(x + W - 34, y + 13, 'collapse', MUT), r(x, y + 40, W, 1, LINE)]


def counts(o, x, y, a, d):
    o.append(t(x + W - 16, y, f'−{d}', DEL if d else DIM, 11, 500, True, 'end'))
    o.append(t(x + W - 44, y, f'+{a}', ADD, 11, 500, True, 'end'))


def optA(x, y):  # flat rows: chevron, file icon, name, dim folder, counts
    o = [r(x, y, W, H - 34, BG)]
    head(o, x, y)
    yy = y + 46
    for i, (d, n, s, a, dl) in enumerate(FILES):
        if i == 4:
            o.append(r(x + 6, yy, W - 12, 28, HOV, 6))
        o += [ico(x + 12, yy + 7, 'chev-r', DIM), fico(x + 30, yy + 7, n), t(x + 52, yy + 19, n, FG, 13),
              t(x + 58 + len(n) * 7.3, yy + 19, d, DIM, 11, mono=True)]
        counts(o, x, yy + 19, a, dl)
        yy += 28
    # one expanded file under its row
    return ''.join(o)


def optB(x, y):  # tree by folder, exactly the Files tab rows
    o = [r(x, y, W, H - 34, BG)]
    head(o, x, y)
    yy = y + 46
    groups = {}
    for f in FILES:
        groups.setdefault(f[0], []).append(f)
    for d in ['electron', 'mockups', 'scripts', '']:
        if d:
            o += [ico(x + 12, yy + 7, 'chev-d', DIM), ico(x + 28, yy + 7, 'folder-open', MUT), t(x + 48, yy + 19, d, FG, 13)]
            yy += 28
        for _, n, s, a, dl in groups[d]:
            ind = 16 if d else 0
            if n == 'main.js':
                o.append(r(x + 6, yy, W - 12, 28, HOV, 6))
            if d:
                o.append(r(x + 19, yy, 1, 28, LINE))
            o += [fico(x + 28 + ind, yy + 7, n), t(x + 48 + ind, yy + 19, n, FG, 13)]
            counts(o, x, yy + 19, a, dl)
            yy += 28
    return ''.join(o)


def optC(x, y):  # flat rows with git letter, one file expanded inline showing its hunk
    o = [r(x, y, W, H - 34, BG)]
    head(o, x, y)
    yy = y + 46
    for i, (d, n, s, a, dl) in enumerate(FILES[:6]):
        open_ = i == 5
        if open_:
            o.append(r(x + 6, yy, W - 12, 28, HOV, 6))
        o += [ico(x + 12, yy + 7, 'chev-d' if open_ else 'chev-r', DIM), fico(x + 30, yy + 7, n), t(x + 52, yy + 19, n, FG, 13),
              t(x + 58 + len(n) * 7.3, yy + 19, d, DIM, 11, mono=True),
              t(x + W - 16, yy + 19, s, YEL if s == 'M' else GRN, 11, 500, True, 'end'), t(x + W - 34, yy + 19, f'+{a} −{dl}', DIM, 11, mono=True, anchor='end')]
        yy += 28
        if open_:
            o.append(r(x, yy, W, 1, LINE))
            for j, (k, txt) in enumerate([(' ', "ipcMain.handle('fs:path-kind', …"), ('+', '// A folder’s entries for the Files tab'),
                                           ('+', "ipcMain.handle('fs:list-dir', async (_e, dir) => {"), ('+', '  if (typeof dir !== \'string\') return null;'),
                                           (' ', "ipcMain.handle('shell:show-in-folder', …")]):
                if k == '+':
                    o.append(r(x, yy, W, 20, '#1a2418'))
                o += [t(x + 30, yy + 14, str(566 + j), DIM, 11, mono=True, anchor='end'), t(x + 40, yy + 14, k + ' ' + txt, FG if k == '+' else MUT, 11.5, mono=True)]
                yy += 20
            o.append(r(x, yy, W, 1, LINE))
            yy += 4
    return ''.join(o)


for k, f, l in [('a', optA, 'A · Flat rows: name, dim folder, +/− on the right'),
                ('b', optB, 'B · Tree by folder, same rows as Files'),
                ('c', optC, 'C · Flat rows + git letter, file expands inline')]:
    with open(os.path.join(OUT, f'diffpane-{k}.svg'), 'w', encoding='utf-8') as fh:
        fh.write(frame2(f, l))
