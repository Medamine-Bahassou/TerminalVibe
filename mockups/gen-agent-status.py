#!/usr/bin/env python3
"""Mockups for the in-browser agent status (working area chrome while the
agent drives the embedded browser). Three structurally different options:
A plain top-left text, B bottom status strip, C corner brackets + centered inline cluster.
Tokens: app dark (#141414 bg, #1c1c1c surface, #242424 line, #2b2b2b edge,
#e6e6e6 fg, #8a8a8a muted, #5b9cf5 accent); page canvas near-white like a real site.
"""
import os

OUT = os.path.dirname(os.path.abspath(__file__))
BG, SURFACE, LINE, EDGE = "#141414", "#1c1c1c", "#242424", "#2b2b2b"
FG, MUTED, DIM, ACCENT = "#e6e6e6", "#8a8a8a", "#666666", "#5b9cf5"
PAGE = "#f4f5f6"
FONT = "font-family=\"Geist,'Segoe UI',system-ui,sans-serif\""

def esc(s):
    return s.replace("&", "&amp;").replace("<", "&lt;")

def rect(x, y, w, h, fill, rx=0, stroke="none", sw=1, opacity=None):
    o = f' opacity="{opacity}"' if opacity is not None else ""
    return (f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" '
            f'stroke="{stroke}" stroke-width="{sw}"{o}/>')

def txt(x, y, s, size=12, fill=FG, weight=400, anchor="start", shadow=False, mono=False):
    fam = "font-family=\"'Geist Mono',ui-monospace,monospace\"" if mono else FONT
    halo = ' style="paint-order:stroke" stroke="#141414" stroke-width="3.5"' if shadow else ""
    return (f'<text x="{x}" y="{y}" {fam} font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}" text-anchor="{anchor}"{halo}>{esc(s)}</text>')

def lock_icon(x, y, color=ACCENT, s=13):
    # simple padlock: shackle arc + body
    return (f'<path d="M {x+2.5} {y+6} v {-2.5} a {s/2-1.5} {s/2-1.5} 0 0 1 {s-5} 0 v 2.5" fill="none" stroke="{color}" stroke-width="1.8"/>'
            f'<rect x="{x}" y="{y+5.5}" width="{s}" height="{s-4}" rx="2" fill="{color}"/>')

def agent_cursor(x, y):
    # accent triangle (rotated like the real cursor) + Click label chip
    tri = (f'<path d="M {x} {y} L {x-7} {y+17} L {x-1.5} {y+13.5} L {x+2.5} {y+19} L {x+5} {y+17.5} L {x+1} {y+12} L {x+7} {y+12} Z" '
           f'fill="{ACCENT}" stroke="{ACCENT}" stroke-width="2.4" stroke-linejoin="round"/>')
    chip_w = 44
    chip = rect(x + 14, y + 16, chip_w, 19, ACCENT, rx=6) + txt(x + 14 + chip_w/2, y + 30, "Click", 11, "#0d1017", 500, "middle")
    trail = (f'<path d="M {x-150} {y-92} C {x-95} {y-70} {x-70} {y-38} {x-12} {y-8}" fill="none" '
             f'stroke="{ACCENT}" stroke-width="2.2" stroke-linecap="round" opacity="0.85"/>'
             f'<path d="M {x-150} {y-92} C {x-95} {y-70} {x-70} {y-38} {x-12} {y-8}" fill="none" '
             f'stroke="{ACCENT}" stroke-width="6" stroke-linecap="round" opacity="0.18"/>')
    return trail + tri + chip

def user_cursor(x, y):
    return (f'<path d="M {x} {y} L {x} {y+18} L {x+4.5} {y+14} L {x+7} {y+19.5} L {x+9.5} {y+18.4} L {x+6.8} {y+13} L {x+12} {y+13} Z" '
            f'fill="#ffffff" stroke="#222222" stroke-width="1.4" stroke-linejoin="round"/>')

def scene(variant):
    W, H = 760, 470
    p = []
    p.append(f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H}" viewBox="0 0 {W} {H}">')
    p.append(rect(0, 0, W, H, BG, rx=12))
    # panel head: tab + address bar (like .cfp-web-bar)
    p.append(rect(14, 12, 196, 30, SURFACE, rx=8, stroke=LINE))
    p.append(f'<circle cx="34" cy="27" r="6" fill="none" stroke="{MUTED}" stroke-width="1.6"/><path d="M 34 23 v 8 M 30 27 h 8" stroke="{MUTED}" stroke-width="1.6"/>')
    p.append(txt(48, 31, "Excalidraw — House", 12, FG, 500))
    p.append(rect(222, 12, 380, 30, BG, rx=8, stroke=EDGE))
    p.append(txt(236, 31, "excalidraw.com", 12, MUTED, 400, mono=True))
    for i, gx in enumerate((626, 656, 686)):
        p.append(rect(gx, 19, 16, 16, "none", rx=4, stroke=DIM))
    p.append(txt(726, 32, "···", 14, MUTED, 400, "middle"))
    # page canvas
    PX, PY, PW, PH = 14, 56, 732, 356
    p.append(rect(PX, PY, PW, PH, PAGE, rx=10, stroke=LINE))
    # fake site content: left toolbar, house sketch, text lines, button under agent cursor
    p.append(rect(PX+12, PY+90, 34, 150, "#ffffff", rx=8, stroke="#d9dde1"))
    for i in range(5):
        p.append(rect(PX+21, PY+102+i*27, 16, 16, "#e3e7eb", rx=4))
    house = f"M {PX+250} {PY+210} L {PX+250} {PY+120} L {PX+330} {PY+66} L {PX+410} {PY+120} L {PX+410} {PY+210} Z"
    p.append(f'<path d="{house}" fill="none" stroke="#4a5058" stroke-width="2.5" stroke-linejoin="round"/>')
    p.append(rect(PX+300, PY+140, 44, 44, "none", rx=3, stroke="#4a5058", sw=2))
    p.append(rect(PX+356, PY+150, 30, 60, "none", rx=3, stroke="#4a5058", sw=2))
    for i, wdt in enumerate((150, 190, 120)):
        p.append(rect(PX+470, PY+96+i*26, wdt, 10, "#dde2e7", rx=5))
    p.append(rect(PX+470, PY+196, 96, 30, "#37404a", rx=8))
    p.append(txt(PX+518, PY+216, "Save", 12, "#ffffff", 500, "middle"))
    p.append(agent_cursor(PX+478, PY+176))
    p.append(user_cursor(PX+560, PY+250))

    if variant == "A":
        # plain text top-left + plain text button top-right, no containers
        p.append(lock_icon(PX+14, PY+11, ACCENT))
        p.append(txt(PX+34, PY+23, "Agent is using this browser", 12.5, FG, 500, shadow=True))
        p.append(txt(PX+PW-14, PY+23, "Take control", 12.5, ACCENT, 500, "end", shadow=True))
        p.append(txt(PX+PW-14, PY+40, "clicking pauses the agent", 11, MUTED, 400, "end", shadow=True))
    elif variant == "B":
        # bottom status strip inside the working area
        SY = PY + PH - 36
        p.append(rect(PX, SY, PW, 36, SURFACE))
        p.append(f'<path d="M {PX} {SY} H {PX+PW}" stroke="{LINE}" stroke-width="1"/>')
        p.append(lock_icon(PX+14, SY+11, ACCENT))
        p.append(txt(PX+34, SY+23, "Agent is using this browser", 12, FG, 500))
        p.append(txt(PX+196, SY+23, "·  you can still click and type here", 12, MUTED))
        p.append(rect(PX+PW-128, SY+6, 114, 24, BG, rx=10, stroke=EDGE))
        p.append(txt(PX+PW-71, SY+22, "Take control", 12, FG, 500, "middle"))
    else:  # C corner brackets + centered inline cluster
        L, IN = 22, 10
        corners = [
            (PX+IN, PY+IN, 1, 1), (PX+PW-IN, PY+IN, -1, 1),
            (PX+IN, PY+PH-IN, 1, -1), (PX+PW-IN, PY+PH-IN, -1, -1),
        ]
        for cx, cy, sx, sy in corners:
            p.append(f'<path d="M {cx} {cy+sy*L} V {cy} H {cx+sx*L}" fill="none" stroke="{ACCENT}" stroke-width="2" stroke-linecap="round"/>')
        cx = PX + PW/2
        p.append(lock_icon(cx-158, PY+11, ACCENT))
        p.append(txt(cx-142, PY+23, "Agent is using this browser", 12.5, FG, 500, shadow=True))
        p.append(txt(cx+118, PY+23, "·", 12.5, MUTED, 400, "middle", shadow=True))
        p.append(txt(cx+130, PY+23, "Take control", 12.5, ACCENT, 500, shadow=True))

    # footer
    names = {
        "A": ("A — Plain text, top-left", "Quietest. Text + text button only; takeover swaps the text and button label."),
        "B": ("B — Bottom status strip", "Always-visible bar; reserves the bottom edge, buttons stay put while scrolling."),
        "C": ("C — Corner brackets + centered text", "Frames the whole working area; centered status, no bar taking space."),
    }
    name, sub = names[variant]
    p.append(f'<path d="M 14 428 H {W-14}" stroke="{LINE}" stroke-width="1"/>')
    p.append(txt(14, 448, name, 13, FG, 600))
    p.append(txt(14, 466, sub, 11.5, MUTED))
    p.append("</svg>")
    return "\n".join(p)

for v, fn in (("A", "agent-status-a.svg"), ("B", "agent-status-b.svg"), ("C", "agent-status-c.svg")):
    with open(os.path.join(OUT, fn), "w") as f:
        f.write(scene(v))
    print("wrote", fn)
