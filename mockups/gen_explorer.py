# File explorer in the chat's right panel: 3 options. Run: python mockups/gen_explorer.py
import os
OUT = os.path.dirname(os.path.abspath(__file__))
BG, SB, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC = '#141414', '#181818', '#1c1c1c', '#222222', '#242424', '#2b2b2b', '#e6e6e6', '#8a8a8a', '#666666', '#5b9cf5'
YEL, GRN = '#d7ba7d', '#7fb069'
W, H, PX = 420, 560, 70  # panel width/height, chat sliver on the left


def t(x, y, s, c=FG, sz=13, w=400, mono=False, anchor='start'):
    f = "Geist Mono,Consolas,monospace" if mono else "Geist,Segoe UI,sans-serif"
    s = s.replace('&', '&amp;').replace('<', '&lt;')
    return f'<text x="{x}" y="{y}" fill="{c}" font-size="{sz}" font-weight="{w}" font-family="{f}" text-anchor="{anchor}">{s}</text>'


def r(x, y, w, h, f, rx=0, st=None):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{f}"' + (f' stroke="{st}"' if st else '') + '/>'


def ico(x, y, kind, c=MUT):  # lucide-ish 14px glyphs, top-left at (x,y)
    p = {
        'folder': f'M{x+1} {y+3}h4l1.5 1.5H{x+13}v8H{x+1}z',
        'folder-open': f'M{x+1} {y+12.5}V{y+3}h4l1.5 1.5H{x+12}v2M{x+1} {y+12.5}l2-6h11l-2 6z',
        'file': f'M{x+3} {y+1}h5l3 3v9H{x+3}z',
        'chev-r': f'M{x+5} {y+3}l4 4-4 4',
        'chev-d': f'M{x+3} {y+5}l4 4 4-4',
        'x': f'M{x+3.5} {y+3.5}l7 7M{x+10.5} {y+3.5}l-7 7',
        'chat': f'M{x+2} {y+2}h10v8H{x+6}l-3 3v-3H{x+2}z',
        'refresh': f'M{x+12} {y+7}a5 5 0 1 1-1.5-3.6M{x+12} {y+1.5}v3h-3',
        'collapse': f'M{x+3} {y+5}l4-3 4 3M{x+3} {y+9}l4 3 4-3',
        'up': f'M{x+7} {y+12}V{y+3}M{x+3} {y+7}l4-4 4 4',
        'plus': f'M{x+7} {y+2}v10M{x+2} {y+7}h10',
    }
    if kind == 'search':
        return f'<circle cx="{x+6}" cy="{y+6}" r="4.2" fill="none" stroke="{c}" stroke-width="1.3"/><path d="M{x+9.2} {y+9.2}l3.3 3.3" stroke="{c}" stroke-width="1.3"/>'
    return f'<path d="{p[kind]}" fill="none" stroke="{c}" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/>'


EXT = {'js': '#e5c07b', 'css': '#61afef', 'json': '#98c379', 'html': '#e06c75'}  # stand-ins for theme ANSI tokens


def fico(x, y, name):
    return ico(x, y, 'file', EXT.get(name.rsplit('.', 1)[-1], MUT))


def frame(body, label):
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W+PX}" height="{H+44}" viewBox="0 0 {W+PX} {H+44}">',
         r(0, 0, W + PX, H + 44, '#0e0e0e'), t(12, 26, label, MUT, 12, 500)]
    y0 = 44
    o += [r(0, y0, PX, H, BG), t(12, y0 + 30, 'chat', DIM, 11), r(PX, y0, 1, H, LINE)]
    x = PX + 1
    o += [r(x, y0, W, 34, SB), r(x, y0 + 33, W, 1, LINE)]
    tx = x + 4
    for ic, nm, act in [('chat', 'Side chat', False), ('folder', 'Files', True), ('file', 'app.js', False)]:
        tw = 30 + len(nm) * 7 + 22
        if act:
            o += [r(tx, y0, tw, 34, BG)]
        o += [ico(tx + 9, y0 + 10, ic, FG if act else MUT), t(tx + 28, y0 + 21, nm, FG if act else MUT, 12, 500 if act else 400),
              ico(tx + tw - 20, y0 + 10, 'x', DIM)]
        tx += tw
    o += [ico(tx + 6, y0 + 10, 'plus', MUT)]
    o.append(body(x, y0 + 34))
    o.append('</svg>')
    return ''.join(o)


TREE = [(0, 'd', '.claude', ''), (0, 'D', 'electron', ''), (1, 'f', 'main.js', 'M'), (1, 'f', 'preload.js', 'M'), (1, 'f', 'proc.js', ''),
        (1, 'f', 'pty-flow.js', ''), (0, 'd', 'fonts', ''), (0, 'd', 'scripts', ''), (0, 'f', 'app.js', 'M'), (0, 'f', 'index.html', ''),
        (0, 'f', 'package.json', ''), (0, 'f', 'server.js', ''), (0, 'f', 'style.css', ''), (0, 'f', 'threads.js', 'A'),
        (0, 'f', 'workspace.css', 'M'), (0, 'f', 'CLAUDE.md', '')]


def tree_rows(o, x, y, rows, sel, guides=True):
    for d, k, n, s in rows:
        if n == sel:
            o.append(r(x + 6, y, W - 12, 28, HOV, 6))
        ix = x + 12 + d * 16
        if guides and d:
            o.append(r(x + 19, y, 1, 28, LINE))
        if k in 'dD':
            o += [ico(ix, y + 7, 'chev-d' if k == 'D' else 'chev-r', DIM), ico(ix + 16, y + 7, 'folder-open' if k == 'D' else 'folder', MUT),
                  t(ix + 36, y + 19, n, FG, 13)]
        else:
            o += [fico(ix + 16, y + 7, n), t(ix + 36, y + 19, n, FG, 13)]
        if s:
            o.append(t(x + W - 16, y + 19, s, YEL if s == 'M' else GRN, 11, 500, True, 'end'))
        y += 28
    return y


def optA(x, y):  # classic tree, quiet header: root name + mono path + icon actions
    o = [r(x, y, W, H - 34, BG), t(x + 14, y + 25, 'TerminalVibe', FG, 13, 500), t(x + 108, y + 25, '~/.test/TerminalVibe', DIM, 11, mono=True)]
    for i, k in enumerate(['search', 'collapse', 'refresh']):
        o.append(ico(x + W - 86 + i * 26, y + 13, k, MUT))
    o.append(r(x, y + 40, W, 1, LINE))
    tree_rows(o, x, y + 46, TREE, 'app.js')
    return ''.join(o)


def optB(x, y):  # one folder at a time: filter box, breadcrumb, palette rows with sizes, keycap footer
    o = [r(x, y, W, H - 34, BG), r(x + 10.5, y + 10.5, W - 21, 32, '#181818', 10, EDGE), ico(x + 22, y + 19, 'search', DIM),
         t(x + 44, y + 31, 'Filter files', DIM, 13), t(x + W - 24, y + 30, 'Ctrl P', DIM, 10.5, mono=True, anchor='end'),
         ico(x + 14, y + 56, 'up', MUT), t(x + 36, y + 68, 'TerminalVibe', MUT, 12), t(x + 120, y + 68, '/', DIM, 12), t(x + 132, y + 68, 'electron', FG, 12, 500),
         r(x, y + 82, W, 1, LINE)]
    rows = [('d', 'icons', '6 items', ''), ('f', 'main.js', '148 KB', 'M'), ('f', 'preload.js', '9.2 KB', 'M'), ('f', 'proc.js', '4.1 KB', ''),
            ('f', 'pty-flow.js', '3.0 KB', ''), ('f', 'providers.js', '22 KB', ''), ('f', 'ssh.js', '11 KB', ''), ('f', 'updater.js', '6.4 KB', '')]
    yy = y + 90
    for i, (k, n, m, s) in enumerate(rows):
        if i == 1:
            o.append(r(x + 6, yy, W - 12, 32, HOV, 6))
        o.append(ico(x + 16, yy + 9, 'folder', MUT) if k == 'd' else fico(x + 16, yy + 9, n))
        o.append(t(x + 40, yy + 21, n, FG, 13, 500 if k == 'd' else 400))
        if s:
            o.append(t(x + 46 + len(n) * 7.3, yy + 21, s, YEL, 11, 500, True))
        o.append(t(x + W - 16, yy + 21, m, DIM, 11, mono=True, anchor='end'))
        yy += 32
    fy = y + H - 34 - 30
    o += [r(x, fy, W, 30, SURF), r(x, fy, W, 1, LINE), t(x + 14, fy + 19, '↵ open    ⌫ up    ⇧↵ cd in terminal', DIM, 10.5, mono=True)]
    return ''.join(o)


def optC(x, y):  # palette-style "Go to file" input, Changed section first, then the tree
    o = [r(x, y, W, H - 34, BG), ico(x + 14, y + 13, 'search', DIM), t(x + 38, y + 25, 'Go to file…', DIM, 13), r(x, y + 40, W, 1, LINE)]
    yy = y + 50
    o += [t(x + 14, yy + 13, 'Changed', MUT, 12, 500), t(x + W - 16, yy + 13, '4', DIM, 11, anchor='end')]
    yy += 24
    for n, p, s in [('app.js', '', 'M'), ('main.js', 'electron', 'M'), ('preload.js', 'electron', 'M'), ('threads.js', '', 'A')]:
        o += [fico(x + 16, yy + 7, n), t(x + 40, yy + 19, n, FG, 13), t(x + 48 + len(n) * 7.3, yy + 19, p, DIM, 11, mono=True),
              t(x + W - 16, yy + 19, s, YEL if s == 'M' else GRN, 11, 500, True, 'end')]
        yy += 28
    yy += 8
    o.append(r(x + 14, yy, W - 28, 1, LINE))
    yy += 10
    o.append(t(x + 14, yy + 13, 'All files', MUT, 12, 500))
    yy += 24
    tree_rows(o, x, yy, [(d, k, n, '') for d, k, n, _ in TREE[:9]], 'preload.js')
    return ''.join(o)


for k, f, l in [('a', optA, 'A · Tree: root header, git status letters on the right'),
                ('b', optB, 'B · One folder at a time: filter, breadcrumb, sizes'),
                ('c', optC, 'C · Changed files first, then the tree')]:
    with open(os.path.join(OUT, f'explorer-{k}.svg'), 'w', encoding='utf-8') as fh:
        fh.write(frame(f, l))
