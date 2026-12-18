#!/usr/bin/env python3
"""Mockups for the chat working/activity feed: 'Worked for' turn header,
Thought rows, interim narration, and tool-call summary rows.
Same real content in all three; three different structures:
A timeline rail, B grouped surface card, C quiet sentence lines.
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

def brain(x, y, color=MUTED, s=15):
    # simple brain-ish glyph: rounded blob with center groove + lobes
    return (f'<path d="M {x+s*0.5} {y+1} c {-s*0.28} {-s*0.1} {-s*0.48} {s*0.12} {-s*0.42} {s*0.38} '
            f'c {-s*0.3} {s*0.2} {-s*0.22} {s*0.55} {s*0.08} {s*0.72} c {s*0.08} {s*0.22} {s*0.3} {s*0.28} {s*0.42} {s*0.16} '
            f'c {s*0.3} {-s*0.06} {s*0.3} {-s*0.34} {s*0.1} {-s*0.5} c {s*0.24} {-s*0.16} {s*0.18} {-s*0.48} {-s*0.08} {-s*0.62} '
            f'c {-s*0.14} {-s*0.1} {-s*0.3} {-s*0.06} {-s*0.5} {s*0.02} Z" fill="none" stroke="{color}" stroke-width="1.5" stroke-linejoin="round"/>'
            f'<path d="M {x+s*0.5} {y+s*0.22} v {s*0.55}" stroke="{color}" stroke-width="1.4"/>')

def wrench(x, y, color=MUTED, s=14):
    return (f'<path d="M {x+s*0.78} {y+s*0.12} a {s*0.34} {s*0.34} 0 0 0 {-s*0.4} {s*0.34} L {x+s*0.18} {y+s*0.78} '
            f'a {s*0.16} {s*0.16} 0 0 0 {s*0.24} {s*0.24} L {x+s*0.72} {y+s*0.42} a {s*0.4} {s*0.4} 0 0 0 {s*0.34} {-s*0.4} '
            f'L {x+s*0.62} {y+s*0.3} l {s*0.18} {-s*0.18} Z" fill="none" stroke="{color}" stroke-width="1.5" stroke-linejoin="round"/>')

def caret_r(x, y, color=DIM):
    return f'<path d="M {x} {y} l 5 4 l -5 4" fill="none" stroke="{color}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/>'

def check(x, y, color=MUTED):
    return f'<path d="M {x} {y+4} l 3.5 3.5 L {x+8} {y}" fill="none" stroke="{color}" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"/>'

THOUGHT1 = "Reviewing CLAUDE design system and UI style rules to frame new agent lock/status design examples for the working area…"
THOUGHT2 = "Generating three structurally distinct UI layout options for agent status and take-control affordance."
NARRATION = "Loading the design rules and existing mockup generators, then drawing 3 structurally different options for the in-browser agent status."
THOUGHT3 = "Evaluating OpenUI block syntax versus a2ui for SVG mockups and image source handling in TerminalVibe."

def header(p, title):
    p.append(rect(0, 0, 760, 470, BG, rx=12))
    p.append(txt(20, 36, "Worked for 39s", 12.5, MUTED, 400))
    p.append(f'<path d="M 118 30 l 4 4 l -4 4" fill="none" stroke="{DIM}" stroke-width="1.5" stroke-linecap="round"/>')
    p.append(f'<path d="M 20 46 H 740" stroke="{LINE}" stroke-width="1"/>')

def footer(p, name, sub):
    p.append(f'<path d="M 20 432 H 740" stroke="{LINE}" stroke-width="1"/>')
    p.append(txt(20, 452, name, 13, FG, 600))
    p.append(txt(20, 468, sub, 11.5, MUTED))

def scene_a():
    """Timeline rail: vertical hairline through icon nodes, text column aligned."""
    p = [f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="470" viewBox="0 0 760 470">']
    header(p, "Worked for 39s")
    rail_x, top = 34, 66
    rows = [
        ("brain", "Thought", THOUGHT1, "dim"),
        ("brain", "Thought", THOUGHT2, "dim"),
        ("text", None, "Loading the design rules and existing mockup generators, then drawing 3 structurally different options for the in-browser agent status.", "fg"),
        ("wrench", "Used 2 tools", None, "muted"),
        ("brain", "Thought", THOUGHT3, "dim"),
    ]
    ys = []
    y = top
    for kind, label, body, tone in rows:
        ys.append(y)
        if kind == "text":
            y += 52
        elif kind == "wrench":
            y += 38
        else:
            y += 38
    # rail line (behind nodes, from first to last icon center)
    p.append(f'<path d="M {rail_x} {top+8} V {ys[-1]+8}" stroke="{LINE}" stroke-width="1.5"/>')
    y = top
    for (kind, label, body, tone), yy in zip(rows, ys):
        cy = yy + 8
        if kind == "brain":
            p.append(rect(rail_x-11, cy-11, 22, 22, BG, rx=11, stroke=EDGE))
            p.append(brain(rail_x-7, cy-7, MUTED))
            p.append(txt(66, cy+4, "Thought", 12.5, FG, 500))
            p.append(txt(128, cy+4, body, 12.5, DIM))
            p.append(caret_r(724, cy-4))
        elif kind == "wrench":
            p.append(rect(rail_x-11, cy-11, 22, 22, BG, rx=11, stroke=EDGE))
            p.append(wrench(rail_x-7, cy-7, MUTED))
            p.append(txt(66, cy+4, "Used 2 tools", 12.5, FG, 500))
            p.append(check(700, cy-4, MUTED))
            p.append(caret_r(724, cy-4))
        else:
            p.append(txt(66, cy+4, body[:118], 13, FG, 400))
            p.append(txt(66, cy+22, body[118:], 13, FG, 400))
    footer(p, "A — Timeline rail", "Steps hang on one rail; icons, labels and text align in fixed columns. Narration sits in the text column, not bold.")
    p.append("</svg>")
    return "\n".join(p)

def scene_b():
    """Grouped card: whole turn in one surface card, hairline-divided rows,
    tool group shows its two calls as mini-rows (data already exists)."""
    p = [f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="470" viewBox="0 0 760 470">']
    p.append(rect(0, 0, 760, 470, BG, rx=12))
    cx, cy, cw = 20, 18, 720
    p.append(rect(cx, cy, cw, 392, SURFACE, rx=12, stroke=LINE))
    # card header
    p.append(txt(cx+16, cy+26, "Working", 12.5, FG, 500))
    p.append(txt(cx+76, cy+26, "39s", 12, DIM, 400, mono=True))
    p.append(f'<path d="M {cx+cw-16} {cy+16} l -8 7 l 8 7" fill="none" stroke="{DIM}" stroke-width="1.5" stroke-linecap="round" transform="rotate(90 {cx+cw-12} {cy+23})"/>')
    y = cy + 38
    p.append(f'<path d="M {cx+12} {y} H {cx+cw-12}" stroke="{LINE}" stroke-width="1"/>')
    def row(icon, label, body, yy, h=34):
        if icon == "brain":
            p.append(brain(cx+16, yy+9, MUTED))
        else:
            p.append(wrench(cx+16, yy+10, MUTED))
        p.append(txt(cx+42, yy+22, label, 12.5, FG, 500))
        if body:
            p.append(txt(cx+42, yy+22, "", 12.5, DIM))
        p.append(caret_r(cx+cw-24, yy+12))
        return yy + h
    # thought rows: label inline then peek dim on same baseline (truncated)
    p.append(brain(cx+16, y+10, MUTED))
    p.append(txt(cx+42, y+23, "Thought", 12.5, MUTED, 500))
    p.append(txt(cx+104, y+23, THOUGHT1, 12.5, DIM))
    y += 34
    p.append(brain(cx+16, y+10, MUTED))
    p.append(txt(cx+42, y+23, "Thought", 12.5, MUTED, 500))
    p.append(txt(cx+104, y+23, THOUGHT2[:74] + "…", 12.5, DIM))
    y += 34
    p.append(f'<path d="M {cx+12} {y} H {cx+cw-12}" stroke="{LINE}" stroke-width="1"/>')
    y += 8
    p.append(txt(cx+16, y+16, NARRATION[:112], 13, FG))
    p.append(txt(cx+16, y+36, NARRATION[112:], 13, FG))
    y += 52
    p.append(f'<path d="M {cx+12} {y} H {cx+cw-12}" stroke="{LINE}" stroke-width="1"/>')
    y += 10
    p.append(wrench(cx+16, y+2, MUTED))
    p.append(txt(cx+42, y+15, "Used 2 tools", 12.5, MUTED, 500))
    p.append(check(cx+cw-52, y+6, MUTED))
    p.append(caret_r(cx+cw-24, y+4))
    y += 30
    # expanded mini tool rows (existing per-tool data)
    for name, summ in (("read", "app.js · design system"), ("grep", "thr-thought rows")):
        p.append(rect(cx+42, y, cw-84, 27, BG, rx=8, stroke=LINE))
        p.append(wrench(cx+54, y+7, DIM, 12))
        p.append(txt(cx+74, y+18, name, 11.5, FG, 500, mono=True))
        p.append(txt(cx+122, y+18, summ, 11.5, DIM))
        p.append(check(cx+cw-72, y+9, MUTED))
        y += 33
    y += 4
    p.append(f'<path d="M {cx+12} {y} H {cx+cw-12}" stroke="{LINE}" stroke-width="1"/>')
    y += 10
    p.append(brain(cx+16, y+2, MUTED))
    p.append(txt(cx+42, y+15, "Thought", 12.5, MUTED, 500))
    p.append(txt(cx+104, y+15, THOUGHT3[:78] + "…", 12.5, DIM))
    footer(p, "B — Grouped turn card", "One surface card per turn; tools expand in place to their calls. Strongest grouping, most visual weight.")
    p.append("</svg>")
    return "\n".join(p)

def scene_c():
    """Quiet sentence lines: minimal evolution of today — no rail, no card.
    Icons stay small in the gutter, narration is regular text (not bold),
    generous spacing, chevrons inline at the peek end."""
    p = [f'<svg xmlns="http://www.w3.org/2000/svg" width="760" height="470" viewBox="0 0 760 470">']
    header(p, "Worked for 39s")
    x = 20
    y = 74
    for body in (THOUGHT1, THOUGHT2):
        p.append(brain(x, y, DIM))
        p.append(txt(x+24, y+12, "Thought", 12.5, MUTED, 500))
        p.append(txt(x+86, y+12, body, 12.5, DIM))
        p.append(caret_r(724, y+4))
        y += 36
    p.append(txt(x, y+14, NARRATION[:122], 13, FG))
    p.append(txt(x, y+34, NARRATION[122:], 13, FG))
    y += 58
    p.append(wrench(x+1, y, DIM))
    p.append(txt(x+24, y+12, "Used 2 tools", 12.5, MUTED, 500))
    p.append(caret_r(724, y+4))
    y += 36
    p.append(brain(x, y, DIM))
    p.append(txt(x+24, y+12, "Thought", 12.5, MUTED, 500))
    p.append(txt(x+86, y+12, THOUGHT3, 12.5, DIM))
    p.append(caret_r(724, y+4))
    footer(p, "C — Quiet sentence lines", "Closest to today: fewer rules, narration as normal text, steps read as sentences. Least structure, least code change.")
    p.append("</svg>")
    return "\n".join(p)

for v, fn, gen in (("A", "toolcall-a.svg", scene_a), ("B", "toolcall-b.svg", scene_b), ("C", "toolcall-c.svg", scene_c)):
    with open(os.path.join(OUT, fn), "w") as f:
        f.write(gen())
    print("wrote", fn)
