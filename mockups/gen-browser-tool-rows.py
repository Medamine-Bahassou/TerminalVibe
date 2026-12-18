#!/usr/bin/env python3
"""Mockups for BROWSER-USE tool rows only (inside the chat working feed).
Context rows (Worked for / Thought / group summary) stay as today; only the
per-tool browser_act / browser_navigate rows change:
A globe tile row, B primitive action line (mono verb + coords/host),
C panel-linked row (accent edge + pane/host at right).
Tokens: bg #141414, surface #1c1c1c, hover #222, line #242424, edge #2b2b2b,
fg #e6e6e6, muted #8a8a8a, dim #666, accent #5b9cf5."""
import os

OUT = os.path.dirname(os.path.abspath(__file__))
BG, SURFACE, HOVER, LINE, EDGE = "#141414", "#1c1c1c", "#222222", "#242424", "#2b2b2b"
FG, MUTED, DIM, ACCENT = "#e6e6e6", "#8a8a8a", "#666666", "#5b9cf5"
FONT = "font-family=\"Geist,'Segoe UI',system-ui,sans-serif\""
MONO = "font-family=\"'Geist Mono',ui-monospace,monospace\""

def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;")

def rect(x, y, w, h, fill, rx=0, stroke="none", sw=1):
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" '
            f'stroke="{stroke}" stroke-width="{sw}"/>')

def txt(x, y, s, size=12.5, fill=MUTED, weight=400, anchor="start", mono=False):
    fam = MONO if mono else FONT
    return (f'<text x="{x}" y="{y}" {fam} font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}" text-anchor="{anchor}">{esc(s)}</text>')

def globe(x, y, color, s=15):
    return (f'<circle cx="{x+s/2}" cy="{y+s/2}" r="{s/2-1}" fill="none" stroke="{color}" stroke-width="1.5"/>'
            f'<path d="M {x+1.5} {y+s/2} H {x+s-1.5} M {x+s/2} {y+1} a {s*0.28} {s/2-1} 0 0 1 0 {s-2} a {s*0.28} {s/2-1} 0 0 1 0 {- (s-2)}" fill="none" stroke="{color}" stroke-width="1.3"/>')

def wrench(x, y, color=MUTED, s=14):
    return (f'<path d="M {x+s*0.78} {y+s*0.12} a {s*0.34} {s*0.34} 0 0 0 {-s*0.4} {s*0.34} L {x+s*0.18} {y+s*0.78} '
            f'a {s*0.16} {s*0.16} 0 0 0 {s*0.24} {s*0.24} L {x+s*0.72} {y+s*0.42} a {s*0.4} {s*0.4} 0 0 0 {s*0.34} {-s*0.4} '
            f'L {x+s*0.62} {y+s*0.3} l {s*0.18} {-s*0.18} Z" fill="none" stroke="{color}" stroke-width="1.5" stroke-linejoin="round"/>')

def brain(x, y, color=MUTED, s=15):
    return (f'<path d="M {x+s*0.5} {y+1} c {-s*0.28} {-s*0.1} {-s*0.48} {s*0.12} {-s*0.42} {s*0.38} '
            f'c {-s*0.3} {s*0.2} {-s*0.22} {s*0.55} {s*0.08} {s*0.72} c {s*0.08} {s*0.22} {s*0.3} {s*0.28} {s*0.42} {s*0.16} '
            f'c {s*0.3} {-s*0.06} {s*0.3} {-s*0.34} {s*0.1} {-s*0.5} c {s*0.24} {-s*0.16} {s*0.18} {-s*0.48} {-s*0.08} {-s*0.62} '
            f'c {-s*0.14} {-s*0.1} {-s*0.3} {-s*0.06} {-s*0.5} {s*0.02} Z" fill="none" stroke="{color}" stroke-width="1.5" stroke-linejoin="round"/>'
            f'<path d="M {x+s*0.5} {y+s*0.22} v {s*0.55}" stroke="{color}" stroke-width="1.4"/>')

def caret_r(x, y, color=DIM):
    return f'<path d="M {x} {y} l 5 4 l -5 4" fill="none" stroke="{color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'

def check(x, y, color=MUTED):
    return f'<path d="M {x} {y+4} l 3.5 3.5 L {x+8} {y}" fill="none" stroke="{color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'

def cursor_click(x, y, color=ACCENT, s=15):
    # arrow pointer with click rays (top-right)
    return (f'<path d="M {x+2} {y+2} L {x+2} {y+12} L {x+5.5} {y+9.5} L {x+7.5} {y+14} L {x+9.5} {y+13} L {x+7.5} {y+8.8} L {x+12} {y+8.8} Z" '
            f'fill="none" stroke="{color}" stroke-width="1.5" stroke-linejoin="round"/>'
            f'<path d="M {x+11} {y+1} l 1.8 2.6 M {x+13.5} {y+5.5} h -3" stroke="{color}" stroke-width="1.4" stroke-linecap="round"/>')

def context(p):
    """Unchanged context: Worked header, one Thought row, group summary row."""
    p.append(rect(0, 0, 760, 470, BG, rx=12))
    p.append(txt(20, 36, "Worked for 39s", 12.5, MUTED))
    p.append(caret_r(118, 26))
    p.append(f'<path d="M 20 46 H 740" stroke="{LINE}" stroke-width="1"/>')
    p.append(brain(20, 60, MUTED))
    p.append(txt(44, 73, "Thought", 12.5, MUTED, 500))
    p.append(txt(106, 73, "Opening the page to draw the house, then I'll check the result before recoloring it…", 12.5, DIM))
    p.append(caret_r(724, 66))
    # expanded group header (as today)
    p.append(wrench(20, 96, MUTED))
    p.append(txt(44, 109, "Used 3 tools", 12.5, MUTED, 500))
    p.append(caret_r(724, 102))

def normal_row(p, y, name, summ):
    p.append(wrench(44, y+2, DIM, 13))
    p.append(txt(68, y+14, name, 12, MUTED, 400, mono=True))
    p.append(txt(150, y+14, summ, 12, DIM))
    p.append(check(700, y+5))
    p.append(caret_r(724, y+6))

BROWSER_ROWS = [
    ("browser_navigate", "excalidraw.com", "excalidraw.com"),
    ("browser_act", "click 842,195 · drag 300,210→420,300", "right panel"),
]

def footer(p, name, sub):
    p.append(f'<path d="M 20 432 H 740" stroke="{LINE}" stroke-width="1"/>')
    p.append(txt(20, 452, name, 13, FG, 600))
    p.append(txt(20, 468, sub, 11.5, MUTED))

def scene(variant):
    p = [f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="470" viewBox="0 0 760 470">']
    context(p)
    y = 128
    if variant == "A":
        for name, summ, _host in BROWSER_ROWS:
            p.append(rect(38, y, 696, 32, SURFACE, rx=10))
            p.append(rect(48, y+6, 20, 20, HOVER, rx=6, stroke=LINE))
            p.append(globe(50.5, y+8.5, ACCENT, 15))
            p.append(txt(78, y+20, name, 12, FG, 500, mono=True))
            p.append(txt(232, y+20, summ, 12, DIM))
            p.append(check(700, y+11))
            p.append(caret_r(724, y+12))
            y += 40
        normal_row(p, y+4, "read", "app.js · tool rows")
        p.append(txt(20, y+52, "Only the browser rows change — tinted icon tile, name in fg. Everything else is untouched.", 11.5, DIM))
        footer(p, "A — Globe tile browser row", "Browser calls get a tinted globe tile + fg name. CSS + existing icon data only.")
    elif variant == "B":
        for name, summ, _host in BROWSER_ROWS:
            p.append(cursor_click(44, y+4, ACCENT))
            p.append(txt(70, y+16, summ.split(" · ")[0], 12, FG, 500, mono=True))
            rest = " · ".join(summ.split(" · ")[1:])
            if rest:
                p.append(txt(70 + len(summ.split(" · ")[0]) * 7.3, y+16, "· " + rest, 12, DIM, 400, mono=True))
            p.append(txt(724, y+16, name, 11, DIM, 400, "end", mono=True))
            p.append(check(700, y+24))
            y += 38
        normal_row(p, y+2, "read", "app.js · tool rows")
        p.append(txt(20, y+50, "The row reads like the action itself: verb + coordinates/host in mono, tool name quiet at right.", 11.5, DIM))
        footer(p, "B — Primitive action line", "Verb-first mono summary (click 842,195). Needs summary enrichment from call args.")
    else:
        for name, summ, host in BROWSER_ROWS:
            p.append(rect(38, y, 696, 32, "none", rx=10))
            p.append(f'<path d="M 42 {y+5} V {y+27}" stroke="{ACCENT}" stroke-width="2.5" stroke-linecap="round"/>')
            p.append(globe(50, y+8, ACCENT, 15))
            p.append(txt(74, y+20, name, 12, FG, 500, mono=True))
            p.append(txt(196, y+20, summ, 12, DIM))
            p.append(txt(724, y+20, host, 11.5, MUTED, 400, "end", mono=True))
            p.append(check(700, y+11))
            y += 40
        normal_row(p, y+4, "read", "app.js · tool rows")
        p.append(txt(20, y+52, "Accent edge marks rows that acted in the browser surface; host/pane at right in mono.", 11.5, DIM))
        footer(p, "C — Panel-linked accent edge", "Left accent bar + pane/host at right. Host needs summary enrichment; edge is CSS.")
    p.append("</svg>")
    return "\n".join(p)

for v, fn in (("A", "browsertool-a.svg"), ("B", "browsertool-b.svg"), ("C", "browsertool-c.svg")):
    with open(os.path.join(OUT, fn), "w") as f:
        f.write(scene(v))
    print("wrote", fn)
