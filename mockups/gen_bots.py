# Bots grid (4x4) at the top of the threads sidebar: 8-bit cute terminal bots.
import os
BG, SURF, HOVER, LINE, EDGE = '#141414', '#1c1c1c', '#222', '#242424', '#2b2b2b'
FG, MUTED, DIM, ACC, OK = '#e6e6e6', '#8a8a8a', '#666', '#5b9cf5', '#4fc38a'
OUT = os.path.dirname(os.path.abspath(__file__))
W = 280

def t(x, y, s, size=13, fill=FG, w=400, mono=False, anchor='start'):
    fam = 'Geist Mono, monospace' if mono else 'Geist, Inter, Segoe UI, sans-serif'
    s = s.replace('&', '&amp;').replace('<', '&lt;')
    return f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" font-weight="{w}" fill="{fill}" text-anchor="{anchor}">{s}</text>'

def r(x, y, w, h, fill, rx=0, stroke=None, sw=1):
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ''
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}"{st}/>'

# 12x12 sprites. b body, d body shade, s screen, e eye/face, a antenna/accent, k dark detail
SHAPES = {
 'crt': [".....a......", ".....b......", ".bbbbbbbbbb.", ".bssssssssbd", ".bssssssssbd", ".bssssssssbd",
         ".bssssssssbd", ".bssssssssbd", ".bbbbbbbbbbd", "..ddddddddd.", "....bbbb....", "...dddddd..."],
 'term': ["............", "bbbbbbbbbbbb", "baakaakaakkb", "bbbbbbbbbbbb", "bssssssssssb", "bssssssssssb",
          "bssssssssssb", "bssssssssssb", "bssssssssssb", "bbbbbbbbbbbb", ".dddddddddd.", "............"],
 'head': ["...a....a...", "...b....b...", "..bbbbbbbb..", ".bbbbbbbbbb.", "abssssssssba", "abssssssssba",
          "abssssssssba", "abssssssssba", ".bbbbbbbbbb.", "..bdddddddb.", "..b.b..b.b..", "..d.d..d.d.."],
 'pocket': ["..bbbbbbbb..", ".bbbbbbbbbb.", ".bssssssssb.", ".bssssssssb.", ".bssssssssb.", ".bssssssssb.",
            ".bssssssssb.", ".bbbbbbbbbb.", ".bkbbbbbaab.", ".kkkbbbbaab.", ".bkbbbbbbbb.", "..dddddddd.."],
}
# faces drawn into the screen area: list of (col,row) offsets inside rows 4..7 / cols 2..9
FACES = {
 'happy':  [(3,4),(8,4),(2,5),(4,5),(7,5),(9,5),(4,7),(5,7),(6,7),(7,7)],      # ^ ^ + smile
 'dots':   [(3,5),(8,5),(3,4),(8,4),(5,7),(6,7)],                                # tall eyes
 'prompt': [(2,4),(3,5),(2,6),(5,7),(6,7),(7,7)],                                 # >_
 'sleepy': [(2,5),(3,5),(4,5),(7,5),(8,5),(9,5),(5,7),(6,7)],                     # - -
 'wink':   [(3,4),(3,5),(7,5),(8,5),(9,5),(4,7),(5,7),(6,7),(7,7)],
 'heart':  [(2,4),(4,4),(2,5),(3,5),(4,5),(3,6),(7,4),(9,4),(7,5),(8,5),(9,5),(8,6)],
 'o':      [(3,4),(3,5),(8,4),(8,5),(5,6),(6,6),(5,7),(6,7)],
 'dizzy':  [(2,4),(4,4),(3,5),(2,6),(4,6),(7,4),(9,4),(8,5),(7,6),(9,6)],
}
# quiet pastel bodies (theme ANSI-ish), each bot a different one
COLORS = ['#7aa7f0', '#6cc79a', '#e3b866', '#e58fb3', '#a993f2', '#62c4d3', '#ef8a74', '#b9bec6']
BOTS = [  # (name, shape, face, color index)
 ('Reviewer','crt','happy',0), ('Tester','term','prompt',1), ('Deployer','head','dots',2), ('Scout','pocket','wink',3),
 ('Fixer','head','o',4), ('Docs','crt','sleepy',5), ('Linter','term','dots',6), ('Pixel','pocket','heart',3),
 ('Janitor','term','sleepy',7), ('Builder','head','happy',1), ('Watcher','crt','o',2), ('Refactor','pocket','prompt',0),
 ('Triage','crt','dizzy',6), ('Release','term','happy',4), ('Bench','head','wink',5), ('Scribe','pocket','dots',7),
]

def shade(hexc, f):
    c = [int(hexc[i:i+2], 16) for i in (1, 3, 5)]
    return '#' + ''.join(f'{max(0,min(255,int(v*f))):02x}' for v in c)

def sprite(x, y, shape, face, body, px=3, screen='#0d1117', eye=None, mono=False):
    eye = eye or body
    pal = {'b': body, 'd': shade(body, .62), 's': screen, 'a': shade(body, 1.25), 'k': shade(body, .45)}
    if mono:
        pal = {'b': '#9a9a9a', 'd': '#5e5e5e', 's': screen, 'a': '#c4c4c4', 'k': '#4a4a4a'}
    out = []
    for ry, row in enumerate(SHAPES[shape]):
        for cx, ch in enumerate(row):
            if ch in pal:
                out.append(f'<rect x="{x+cx*px}" y="{y+ry*px}" width="{px}" height="{px}" fill="{pal[ch]}"/>')
    rows = [i for i, row in enumerate(SHAPES[shape]) if 's' in row]
    top = rows[0] - 4 + (1 if len(rows) >= 5 else 0)
    for (cx, ry) in FACES[face]:
        out.append(f'<rect x="{x+cx*px}" y="{y+(ry+top)*px}" width="{px}" height="{px}" fill="{eye}"/>')
    return ''.join(out)

def spinner(cx, cy, c=ACC):
    return (f'<circle cx="{cx}" cy="{cy}" r="5" fill="none" stroke="{EDGE}" stroke-width="1.5"/>'
            f'<path d="M{cx} {cy-5} a5 5 0 0 1 5 5" fill="none" stroke="{c}" stroke-width="1.5" stroke-linecap="round"/>')

def check(cx, cy, c=OK):
    return (f'<circle cx="{cx}" cy="{cy}" r="5.5" fill="none" stroke="{c}" stroke-width="1.4"/>'
            f'<path d="M{cx-2.4} {cy} l1.7 1.7 l3.2 -3.4" fill="none" stroke="{c}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/>')

def section(y, label, count):
    return (t(12, y, label, 13, MUTED, 500) + t(W-40, y, str(count), 12, DIM, 400, anchor='end')
            + f'<path d="M{W-24} {y-6} l3.5 3.5 l3.5 -3.5" fill="none" stroke="{DIM}" stroke-width="1.4" stroke-linecap="round"/>')

def rest(y):  # the existing sidebar below the grid (from the user's screenshot)
    o = r(12, y, 206, 38, BG, 10, EDGE)
    o += f'<circle cx="31" cy="{y+18}" r="5.5" fill="none" stroke="{MUTED}" stroke-width="1.4"/><path d="M35 {y+22} l3.5 3.5" stroke="{MUTED}" stroke-width="1.4" stroke-linecap="round"/>'
    o += t(46, y+24, 'Search', 13.5, MUTED)
    o += ''.join(f'<path d="M{226+d} {y+13+i*6} h{14-i*4}" stroke="{MUTED}" stroke-width="1.4" stroke-linecap="round"/>' for i, d in enumerate((0, 2, 4)))
    o += f'<rect x="252" y="{y+11}" width="15" height="15" rx="3" fill="none" stroke="{MUTED}" stroke-width="1.4"/>'
    y += 62
    o += section(y, 'Drafts', 1)
    o += r(8, y+14, W-16, 62, '#1d1a14', 10) + t(26, y+38, 'TerminalVibe', 13, MUTED) + t(18, y+62, 'create a new branch', 14, FG, 500)
    y += 104
    o += section(y, 'Threads', 10)
    o += r(8, y+14, W-16, 84, SURF, 10) + t(26, y+38, 'TerminalVibe', 13, MUTED) + t(W-20, y+38, 'now', 12, DIM, anchor='end')
    o += t(18, y+62, '$medesign i am planing to add…', 14, FG, 500) + t(36, y+86, 'master-upgrade', 12, MUTED, mono=True)
    return o

def frame(name, caption, top_h, body):
    H = top_h + 300
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W*2}" height="{H*2}" viewBox="0 0 {W} {H}">'
    svg += r(0, 0, W, H, BG) + body + rest(top_h) + '</svg>'
    open(os.path.join(OUT, name), 'w', encoding='utf-8').write(svg)

COLS, GAP, PAD = 4, 8, 12
TILE = (W - 2*PAD - 3*GAP) / COLS  # 58

# A: colorful tiles. Each bot its own pastel body on a --ui-surface square tile; selected = accent frame;
#    working = spinner ring in the corner, done = check icon.
def opt_a():
    o = section(22, 'Bots', 16)
    y0 = 36
    for i, (n, sh, fa, ci) in enumerate(BOTS):
        x = PAD + (i % 4) * (TILE + GAP); y = y0 + (i // 4) * (TILE + GAP)
        o += r(x, y, TILE, TILE, SURF, 10, ACC if i == 0 else None, 1.5)
        o += sprite(x + (TILE-36)/2, y + (TILE-36)/2, sh, fa, COLORS[ci], eye=shade(COLORS[ci], 1.3))
        if i in (1, 6): o += spinner(x + TILE - 9, y + 9)
        if i == 9: o += check(x + TILE - 9, y + 9)
    frame('bots-a.svg', 'A', y0 + 4*TILE + 3*GAP + 18, o)

# B: quiet monochrome. Gray bodies, only the screen face lights up in the bot's color. No tile fill at rest
#    (hover tile on one), a short name under each.
def opt_b():
    o = section(22, 'Bots', 16)
    y0, th = 34, 70
    for i, (n, sh, fa, ci) in enumerate(BOTS):
        x = PAD + (i % 4) * (TILE + GAP); y = y0 + (i // 4) * (th + 4)
        if i == 5: o += r(x, y, TILE, th, HOVER, 10)
        if i == 0: o += r(x, y, TILE, th, '#1b2433', 10)
        o += sprite(x + (TILE-36)/2, y + 8, sh, fa, COLORS[ci], screen='#0b0e13', eye=COLORS[ci], mono=True)
        o += t(x + TILE/2, y + th - 9, n, 11, FG if i in (0, 5) else MUTED, 500 if i == 0 else 400, anchor='middle')
        if i in (1, 6): o += spinner(x + TILE - 8, y + 8)
    frame('bots-b.svg', 'B', y0 + 4*(th+4) + 12, o)

# C: one panel, keypad style. A single rounded card split by hairlines into 16 cells; bots are full color but
#    smaller (px=2.5); state lives in the screen: idle screens dim, working screen tinted accent, done tinted green.
def opt_c():
    o = section(22, 'Bots', 16)
    y0, cell = 34, (W - 2*PAD) / 4
    o += r(PAD, y0, W - 2*PAD, cell*4, SURF, 12, EDGE)
    for k in (1, 2, 3):
        o += f'<line x1="{PAD+k*cell}" y1="{y0}" x2="{PAD+k*cell}" y2="{y0+cell*4}" stroke="{LINE}"/>'
        o += f'<line x1="{PAD}" y1="{y0+k*cell}" x2="{W-PAD}" y2="{y0+k*cell}" stroke="{LINE}"/>'
    for i, (n, sh, fa, ci) in enumerate(BOTS):
        x = PAD + (i % 4) * cell; y = y0 + (i // 4) * cell
        if i == 0: o += r(x+3, y+3, cell-6, cell-6, HOVER, 8)
        scr = '#16243a' if i in (1, 6) else '#123222' if i == 9 else '#0d1117'
        eye = ACC if i in (1, 6) else OK if i == 9 else shade(COLORS[ci], 1.2)
        o += sprite(x + (cell-30)/2, y + (cell-30)/2, sh, fa, COLORS[ci], px=2.5, screen=scr, eye=eye)
    frame('bots-c.svg', 'C', y0 + cell*4 + 18, o)

if __name__ == '__main__':
    opt_a(); opt_b(); opt_c()
