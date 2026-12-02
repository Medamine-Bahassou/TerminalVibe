import os
D = os.path.dirname(os.path.abspath(__file__))
BG, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC, OK, ERR = '#141414', '#1c1c1c', '#232323', '#242424', '#2b2b2b', '#e6e6e6', '#8a8a8a', '#666', '#5b9cf5', '#4ec9a0', '#e5534b'
UI, MONO = 'Segoe UI,sans-serif', 'Consolas,monospace'
W, H = 760, 330
TASKS = [('Run each test file with a 60s timeout', '1m 04s', 'PASS scripts/test-pty-flow.js'),
         ('Start the dev server on :5173', '12s', 'VITE v5.2  ready in 412 ms')]

def t(x, y, s, fill=FG, size=13, weight=400, font=UI, anchor='start'):
    return f'<text x="{x}" y="{y}" fill="{fill}" font-size="{size}" font-weight="{weight}" font-family="{font}" text-anchor="{anchor}">{s}</text>'
def r(x, y, w, h, fill='none', stroke='none', rx=0):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}"/>'
def term(x, y, c=MUT):  # lucide terminal glyph
    return f'<polyline points="{x},{y-8} {x+4},{y-4} {x},{y}" fill="none" stroke="{c}" stroke-width="1.5"/><line x1="{x+6}" y1="{y}" x2="{x+12}" y2="{y}" stroke="{c}" stroke-width="1.5"/>'
def spin(cx, cy, c=MUT):  # ring spinner
    return f'<circle cx="{cx}" cy="{cy}" r="6" fill="none" stroke="{EDGE}" stroke-width="1.5"/><path d="M{cx} {cy-6} a6 6 0 0 1 6 6" fill="none" stroke="{c}" stroke-width="1.5"/>'
def stop_icon(cx, cy, c=MUT):
    return f'<circle cx="{cx}" cy="{cy}" r="7" fill="none" stroke="{c}" stroke-width="1.5"/>' + r(cx-2.5, cy-2.5, 5, 5, c)
def doc_icon(cx, cy, c=MUT):
    return r(cx-5, cy-7, 10, 14, 'none', c, 2) + f'<line x1="{cx-2.5}" y1="{cy-2}" x2="{cx+2.5}" y2="{cy-2}" stroke="{c}"/><line x1="{cx-2.5}" y1="{cy+2}" x2="{cx+2.5}" y2="{cy+2}" stroke="{c}"/>'

def chat(title):
    s = r(0, 0, W, H, BG) + t(24, 28, title, DIM, 11.5)
    s += t(40, 64, "I started the test run in the background and the dev server. I'll pick up", FG, 13)
    s += t(40, 84, 'the results as soon as the tests finish.', FG, 13)
    s += t(40, 108, 'Worked for 18s', DIM, 11.5)
    return s

def composer(y):
    s = r(24, y, W - 48, 84, SURF, EDGE, 12)
    s += t(40, y + 28, 'Ask for follow-up changes', DIM, 13)
    s += t(40, y + 68, 'Claude · Opus 5.5', MUT, 12) + r(W - 72, y + 50, 28, 28, ACC, rx=14)
    return s

def opt_a():  # T3-style rows, always open
    s = chat('A · Open rows (current build)')
    y0 = 236 - 32 * len(TASKS)
    s += f'<path d="M36 {y0} H{W-36} a0 0 0 0 1 0 0 V236 H36 Z" fill="{HOV}"/>' + r(36, y0, W - 72, 32 * len(TASKS) + 10, HOV, rx=10)
    for i, (d, el, _) in enumerate(TASKS):
        y = y0 + 21 + 32 * i
        s += term(50, y - 1) + t(70, y, 'Running', MUT, 12) + t(122, y, '·', DIM, 12) + t(134, y, d, MUT, 12)
        s += t(W - 170, y, el, DIM, 11.5, font=MONO, anchor='end') + t(W - 156, y, 'Details', FG, 12, 500) + t(W - 104, y, 'Stop', FG, 12, 500)
    return s + composer(236)

def opt_b():  # bubble on the composer edge, opens the side-chats tray
    s = chat('B · Bubble → tray (like Running processes)')
    s += r(40, 214, 92, 26, HOV, EDGE, 13) + spin(56, 227) + t(70, 231, '2', FG, 12, 500) + t(84, 231, '1m 04s', DIM, 11, font=MONO)
    s += f'<polyline points="118,229 122,225 126,229" fill="none" stroke="{MUT}" stroke-width="1.5"/>'
    s += composer(236)
    s += t(W - 40, 222, 'opened ↓', DIM, 11, anchor='end')
    # opened tray preview at the right
    return s

def opt_b_open():
    s = chat('B · opened')
    y0 = 236 - 30 - 32 * len(TASKS)
    s += r(36, y0, W - 72, 40 + 32 * len(TASKS), HOV, rx=10)
    s += spin(56, y0 + 15) + t(70, y0 + 19, 'Background tasks', FG, 12, 500) + t(W - 52, y0 + 19, '⌄', MUT, 13, anchor='end')
    for i, (d, el, _) in enumerate(TASKS):
        y = y0 + 50 + 32 * i
        s += r(44, y - 20, W - 88, 30, BG if i == 0 else 'none', rx=6)
        s += term(54, y - 1) + t(74, y, d, FG, 12.5) + t(W - 112, y, el, DIM, 11.5, font=MONO, anchor='end')
        s += doc_icon(W - 92, y - 4) + stop_icon(W - 64, y - 4, ERR if i == 0 else MUT)
    return s + composer(236)

def opt_c():  # attached header inside the composer box, with the latest output line
    s = chat('C · Composer header with live output')
    h = 44 * len(TASKS)
    y = 236 - h
    s += f'<path d="M24 {y+12} a12 12 0 0 1 12 -12 H{W-36} a12 12 0 0 1 12 12 V{236+84-12} a12 12 0 0 1 -12 12 H36 a12 12 0 0 1 -12 -12 Z" fill="{SURF}" stroke="{EDGE}"/>'
    for i, (d, el, out) in enumerate(TASKS):
        yy = y + 18 + 44 * i
        s += spin(44, yy - 4) + t(60, yy, d, FG, 12.5, 500) + t(W - 120, yy, el, DIM, 11.5, font=MONO, anchor='end')
        s += t(60, yy + 17, out, DIM, 11, font=MONO)
        s += doc_icon(W - 96, yy - 4) + stop_icon(W - 66, yy - 4)
    s += f'<line x1="24" y1="236" x2="{W-24}" y2="236" stroke="{LINE}"/>'
    s += t(40, 264, 'Ask for follow-up changes', DIM, 13) + t(40, 304, 'Claude · Opus 5.5', MUT, 12) + r(W - 72, 286, 28, 28, ACC, rx=14)
    return s

for name, fn in [('bgtasks-a', opt_a), ('bgtasks-b', opt_b), ('bgtasks-b-open', opt_b_open), ('bgtasks-c', opt_c)]:
    open(os.path.join(D, name + '.svg'), 'w').write(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">{fn()}</svg>')
print('ok')
