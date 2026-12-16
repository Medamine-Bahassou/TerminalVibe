#!/usr/bin/env python3
"""Mockups for the New provider dialog restyle: 3 structural options, app dark tokens.
Hardcoded providers that already exist in the ACP Registry (claude, codex, antigravity, opencode,
cursor, copilot, amp, qwen) are removed from the built-in list and shown once, under ACP Registry.
Only Aider and ZCode have no registry equivalent, so they stay hardcoded."""
import html

BG = "#141414"; SURFACE = "#1c1c1c"; HOVER = "#222222"; LINE = "#242424"; EDGE = "#2b2b2b"
FG = "#e6e6e6"; MUTED = "#8a8a8a"; DIM = "#666666"; ACCENT = "#5b9cf5"; ERR = "#e0605a"
SANS = "Geist, 'Segoe UI', sans-serif"; MONO = "'Geist Mono', monospace"

def esc(s): return html.escape(s, quote=True)

def t(x, y, s, size=13, fill=FG, weight=400, anchor="start", family=SANS, opacity=1):
    return (f'<text x="{x}" y="{y}" font-family="{family}" font-size="{size}" font-weight="{weight}" '
            f'fill="{fill}" text-anchor="{anchor}" opacity="{opacity}">{esc(s)}</text>')

def r(x, y, w, h, fill="none", stroke="none", rx=0, sw=1):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}" stroke="{stroke}" stroke-width="{sw}"/>'

def line(x1, y1, x2, y2, stroke=LINE):
    return f'<line x1="{x1}" y1="{y1}" x2="{x2}" y2="{y2}" stroke="{stroke}" stroke-width="1"/>'

def logo(x, y, color, label=""):
    """Bare 16px logo stand-in (the build uses the real transparent PNGs)."""
    s = f'<rect x="{x}" y="{y}" width="16" height="16" rx="4" fill="{color}"/>'
    if label: s += t(x + 8, y + 12, label, 9, "#141414", 600, "middle")
    return s

def robot(x, y):
    return (f'<rect x="{x+1}" y="{y+3}" width="14" height="11" rx="3" fill="none" stroke="{MUTED}" stroke-width="1.4"/>'
            f'<circle cx="{x+5.5}" cy="{y+8.5}" r="1.3" fill="{MUTED}"/><circle cx="{x+10.5}" cy="{y+8.5}" r="1.3" fill="{MUTED}"/>'
            f'<line x1="{x+8}" y1="{y+3}" x2="{x+8}" y2="{y}" stroke="{MUTED}" stroke-width="1.4"/>')

def warn(x, y):
    return (f'<circle cx="{x+5}" cy="{y+5}" r="5" fill="none" stroke="{ERR}" stroke-width="1.3"/>'
            f'<line x1="{x+5}" y1="{y+2.6}" x2="{x+5}" y2="{y+5.4}" stroke="{ERR}" stroke-width="1.3"/>'
            f'<circle cx="{x+5}" cy="{y+7.4}" r="0.9" fill="{ERR}"/>')

def search_icon(x, y):
    return (f'<circle cx="{x+6}" cy="{y+6}" r="5" fill="none" stroke="{MUTED}" stroke-width="1.6"/>'
            f'<line x1="{x+10}" y1="{y+10}" x2="{x+14}" y2="{y+14}" stroke="{MUTED}" stroke-width="1.6"/>')

def close_icon(x, y):
    return (f'<line x1="{x}" y1="{y}" x2="{x+12}" y2="{y+12}" stroke="{MUTED}" stroke-width="1.6"/>'
            f'<line x1="{x+12}" y1="{y}" x2="{x}" y2="{y+12}" stroke="{MUTED}" stroke-width="1.6"/>')

def button(x, y, label, w=76, h=28):
    if label == "Built-in":  # already in the app as a provider: quiet, disabled look
        return r(x, y, w, h, "none", LINE, 10) + t(x + w/2, y + h/2 + 4.5, label, 13, DIM, 500, "middle")
    return r(x, y, w, h, "none", EDGE, 10) + t(x + w/2, y + h/2 + 4.5, label, 13, FG, 500, "middle")

def kbd(x, y, label, w=None):
    w = w or (len(label) * 7 + 12)
    return r(x, y, w, 20, HOVER, "none", 5) + t(x + w/2, y + 14, label, 11, MUTED, 400, "middle", MONO)

# Only these hardcoded providers have no ACP Registry equivalent.
BUILTINS = [("Aider", "#2fbf71", "Ai"), ("ZCode", "#e6e6e6", "Z")]
# Registry rows: the fourth field is the row action — "Built-in" when the app already has the
# built-in driver for that agent (its one remaining listing), "Add" when it's registry-only.
REGISTRY = [("Amp", "ACP wrapper for Amp — the frontier coding agent", "amp-acp · v0.13.0 · binary", "Built-in"),
            ("Google Antigravity", "Google's AI coding agent", "antigravity-acp · binary", "Built-in"),
            ("Kilo", "The open source coding agent", "kilo · v7.8.32 · binary · npx", "Add"),
            ("OpenCode", "ACP server for OpenCode", "opencode · binary", "Built-in"),
            ("Cursor", "Cursor's coding agent", "cursor · binary · npx", "Built-in")]

REGISTRY_WIDE = REGISTRY + [
    ("Claude Agent", "Anthropic's Claude agent over ACP", "claude-acp · binary · npx", "Built-in"),
    ("Codex", "OpenAI's coding agent over ACP", "codex-acp · binary · npx", "Built-in"),
    ("GitHub Copilot", "GitHub's coding agent over ACP", "github-copilot-cli · binary", "Built-in"),
    ("Qwen Code", "Alibaba's coding agent over ACP", "qwen-code · binary · npx", "Built-in")]

def shell(w, h, title="New provider"):
    """Prompt-modal shell: --bg, line-strength edge, 19px corners; header = title + close."""
    return (r(0, 0, w, h, "#0a0a0a", "none", 0)
            + r(8, 8, w - 16, h - 16, BG, EDGE, 19)
            + t(28, 42, title, 15, FG, 600)
            + close_icon(w - 42, 28))

def footer(w, h, left, right=""):
    y = h - 48
    return (r(8, y, w - 16, 40, SURFACE, "none", 0) + line(8, y, w - 8, y)
            + left + (t(w - 28, y + 25, right, 12, DIM, 400, "end") if right else ""))

def option_a():
    """A — Palette: one borderless search filters everything; uniform rows; footer hints."""
    w, h = 456, 640
    s = shell(w, h)
    y = 64
    s += search_icon(28, y + 4) + t(52, y + 20, "Search providers and the ACP Registry…", 13, DIM)
    s += line(28, y + 34, w - 28, y + 34)
    y += 52
    s += t(28, y + 4, "TerminalVibe providers", 12, MUTED, 500) + t(w - 28, y + 4, "no registry entry", 11, DIM, 400, "end", MONO)
    y += 18
    for i, (name, color, lab) in enumerate(BUILTINS):
        ry = y + i * 46
        s += logo(28, ry + 12, color, lab) + t(54, ry + 22, name, 13, FG, 500)
        s += warn(54, ry + 28) + t(68, ry + 38, "Not installed", 12, MUTED)
        s += button(w - 28 - 76, ry + 9, "Activate")
        if i < len(BUILTINS) - 1: s += line(28, ry + 46, w - 28, ry + 46)
    y += len(BUILTINS) * 46 + 14
    s += t(28, y + 4, "ACP Registry", 12, MUTED, 500) + t(w - 28, y + 4, "46 agents", 11, DIM, 400, "end", MONO)
    y += 18
    for i, (name, desc, meta, action) in enumerate(REGISTRY):
        ry = y + i * 52
        s += robot(28, ry + 4) + t(54, ry + 16, name, 13, FG, 500)
        s += t(w - 28 - 84, ry + 16, meta.split("·")[0].strip(), 11, DIM, 400, "end", MONO)
        s += t(54, ry + 33, desc, 12, MUTED)
        s += button(w - 28 - 76, ry + 12, action)
        if i < len(REGISTRY) - 1: s += line(28, ry + 52, w - 28, ry + 52)
    y += len(REGISTRY) * 52 + 8
    s += t(28, y + 14, "Local ACP command…", 13, MUTED, 500)
    s += t(w - 28, y + 14, "path + args", 11, DIM, 400, "end", MONO)
    hints = kbd(28, h - 48 + 10, "↑↓") + kbd(28 + 44, h - 48 + 10, "↵") + t(28 + 44 + 30, h - 48 + 24, "Add", 12, MUTED) + kbd(28 + 44 + 30 + 38, h - 48 + 10, "esc", 36) + t(28 + 44 + 30 + 66 + 24, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints)
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

def option_b():
    """B — Tabs: Providers / ACP Registry / Local command; search lives in the registry tab."""
    w, h = 556, 640
    s = shell(w, h)
    tabs = ["Providers · 2", "ACP Registry · 46", "Local command"]
    tx = 28
    for i, label in enumerate(tabs):
        tw = len(label) * 7 + 28
        active = i == 1
        s += r(tx, 58, tw, 30, HOVER if active else SURFACE, "none", 10)
        s += t(tx + tw/2, 78, label, 12.5, FG if active else MUTED, 500, "middle")
        tx += tw + 8
    y = 110
    s += search_icon(28, y + 4) + t(52, y + 20, "Search the ACP Registry…", 13, DIM)
    s += line(28, y + 34, w - 28, y + 34)
    y += 50
    for i, (name, desc, meta, action) in enumerate(REGISTRY):
        ry = y + i * 68
        s += robot(28, ry + 6) + t(54, ry + 20, name, 13, FG, 500)
        s += t(54, ry + 38, desc, 12, MUTED)
        s += t(54, ry + 56, meta, 11, DIM, 400, "start", MONO)
        s += button(w - 28 - 76, ry + 20, action)
        if i < len(REGISTRY) - 1: s += line(28, ry + 68, w - 28, ry + 68)
    hints = kbd(28, h - 48 + 10, "esc", 36) + t(28 + 48, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints, "binary · npx · uvx")
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

def option_c():
    """C — Wide: compact built-in rows, registry agents as two-column cards."""
    w, h = 616, 640
    s = shell(w, h)
    y = 66
    s += search_icon(28, y) + t(52, y + 17, "Search providers and the ACP Registry…", 13, DIM)
    s += line(28, y + 29, w - 28, y + 29)
    y += 44
    s += t(28, y + 4, "TerminalVibe providers", 12, MUTED, 500) + t(w - 28, y + 4, "no registry entry", 11, DIM, 400, "end", MONO)
    y += 16
    for i, (name, color, lab) in enumerate(BUILTINS):
        ry = y + i * 36
        s += logo(28, ry + 4, color, lab) + t(52, ry + 17, name, 13, FG, 500)
        s += warn(52 + len(name) * 7.4 + 12, ry + 4) + t(52 + len(name) * 7.4 + 26, ry + 17, "Not installed", 12, MUTED)
        s += button(w - 28 - 76, ry + 4, "Activate", 76, 28)
        if i < len(BUILTINS) - 1: s += line(28, ry + 36, w - 28, ry + 36)
    y += len(BUILTINS) * 36 + 16
    s += t(28, y + 4, "ACP Registry", 12, MUTED, 500) + t(w - 28, y + 4, "46 agents", 11, DIM, 400, "end", MONO)
    y += 18
    cw, ch, gap = 272, 108, 16
    for i, (name, desc, meta, action) in enumerate(REGISTRY[:4]):
        cx = 28 + (i % 2) * (cw + gap); cy = y + (i // 2) * (ch + 12)
        s += r(cx, cy, cw, ch, SURFACE, LINE, 16)
        s += robot(cx + 16, cy + 14) + t(cx + 42, cy + 28, name, 13, FG, 500)
        s += t(cx + 16, cy + 50, desc, 12, MUTED)
        s += t(cx + 16, cy + 68, meta, 11, DIM, 400, "start", MONO)
        s += button(cx + cw - 16 - 76, cy + ch - 36, action, 76, 26)
    hints = kbd(28, h - 48 + 10, "esc", 36) + t(28 + 48, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints)
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

def option_d():
    """D — Wide split detail: compact list left (selected row lit), sticky detail pane right."""
    w, h = 736, 640
    s = shell(w, h)
    y = 64
    s += search_icon(28, y + 4) + t(52, y + 20, "Search providers and the ACP Registry…", 13, DIM)
    s += line(28, y + 34, w - 28, y + 34)
    lx, lw = 28, 352
    y += 48
    s += t(lx, y + 4, "TerminalVibe providers", 12, MUTED, 500)
    y += 16
    for name, color, lab in BUILTINS:
        ry = y
        s += logo(lx, ry + 6, color, lab) + t(lx + 26, ry + 18, name, 13, FG, 500)
        s += warn(lx + 26, ry + 24) + t(lx + 40, ry + 34, "Not installed", 12, MUTED)
        y += 44
        s += line(lx, y, lx + lw, y)
    y += 12
    s += t(lx, y + 4, "ACP Registry", 12, MUTED, 500) + t(lx + lw, y + 4, "46", 11, DIM, 400, "end", MONO)
    y += 16
    rows = [(robot, "Kilo", "kilo", True), (robot, "Amp", "amp-acp", False), (robot, "OpenCode", "opencode", False),
            (robot, "Claude Agent", "claude-acp", False), (robot, "Codex", "codex-acp", False), (robot, "Cursor", "cursor", False)]
    for icon, name, rid, sel in rows:
        if sel: s += r(lx - 8, y, lw + 16, 40, HOVER, "none", 10)
        s += icon(lx, y + 12) + t(lx + 26, y + 25, name, 13, FG, 500)
        s += t(lx + lw, y + 25, rid, 11, DIM, 400, "end", MONO)
        y += 40
    # Detail pane for the selected row.
    dx = 412
    s += line(dx - 16, 128, dx - 16, h - 64)
    s += robot(dx, 136)
    s += t(dx + 30, 152, "Kilo", 15, FG, 600)
    s += t(dx, 178, "The open source coding agent", 12.5, MUTED)
    s += t(dx, 196, "with a full ACP server built in.", 12.5, MUTED)
    my = 228
    for label, value in [("ID", "kilo"), ("Version", "v7.8.32"), ("Distributions", "binary · npx"), ("Source", "ACP Registry")]:
        s += t(dx, my + 14, label, 11.5, DIM) + t(dx + 292, my + 14, value, 12, FG, 400, "end", MONO)
        my += 30
        s += line(dx, my, dx + 292, my)
        my += 8
    s += r(dx, my + 6, 292, 32, ACCENT, ACCENT, 10) + t(dx + 146, my + 27, "Add Kilo", 13, "#0d1017", 500, "middle")
    s += t(dx, my + 60, "Downloads the binary for this platform", 11.5, DIM)
    s += t(dx, my + 76, "and prepares it before the first chat.", 11.5, DIM)
    hints = kbd(28, h - 48 + 10, "↑↓") + kbd(28 + 44, h - 48 + 10, "↵") + t(28 + 74, h - 48 + 24, "Add selected", 12, MUTED) + kbd(28 + 74 + 86, h - 48 + 10, "esc", 36) + t(28 + 74 + 86 + 48, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints)
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

def option_e():
    """E — Wide table: one rhythm for every row, facts in columns, actions right-aligned."""
    w, h = 776, 640
    s = shell(w, h)
    y = 64
    s += search_icon(28, y + 4) + t(52, y + 20, "Search providers and the ACP Registry…", 13, DIM)
    s += line(28, y + 34, w - 28, y + 34)
    y += 50
    cx_name, cx_desc, cx_id, cx_ver = 28, 248, 528, 636
    for x, label, mono in [(cx_name, "Provider", False), (cx_desc, "Description", False), (cx_id, "ID", True), (cx_ver, "Version", True)]:
        s += t(x, y + 10, label, 11.5, DIM, 400, "start", MONO if mono else SANS)
    s += t(w - 28, y + 10, "Action", 11.5, DIM, 400, "end")
    y += 16
    s += line(28, y, w - 28, y)
    y += 14
    s += t(28, y + 6, "TerminalVibe providers", 12, MUTED, 500)
    s += t(28, y + 24, "No ACP Registry entry", 11.5, DIM)
    y += 36
    builtin_rows = [(name, color, lab, desc, bid) for (name, color, lab), desc, bid in
                    zip(BUILTINS, ["Open-source pair programmer", "Z.ai's coding agent"], ["aider", "zcode"])]
    for name, color, lab, desc, bid in builtin_rows:
        s += logo(28, y + 6, color, lab) + t(52, y + 24, name, 13, FG, 500)
        s += t(cx_desc, y + 24, desc, 12.5, MUTED)
        s += t(cx_id, y + 24, bid, 12, DIM, 400, "start", MONO)
        s += t(cx_ver, y + 24, "—", 12, DIM)
        s += button(w - 28 - 80, y + 2, "Activate", 80, 28)
        y += 44
        s += line(28, y, w - 28, y)
    y += 14
    s += t(28, y + 6, "ACP Registry", 12, MUTED, 500)
    s += t(28, y + 24, "46 agents · dynamic index", 11.5, DIM)
    y += 36
    for name, desc, meta, action in REGISTRY_WIDE[:6]:
        rid, _, ver = meta.partition("·")[0].strip(), None, meta.split("·")[1].strip() if "·" in meta else "—"
        s += robot(28, y + 6) + t(52, y + 24, name, 13, FG, 500)
        s += t(cx_desc, y + 24, desc[:48], 12.5, MUTED)
        s += t(cx_id, y + 24, rid, 12, DIM, 400, "start", MONO)
        s += t(cx_ver, y + 24, ver, 12, DIM, 400, "start", MONO)
        s += button(w - 28 - 80, y + 2, action, 80, 28)
        y += 44
        if y < h - 64: s += line(28, y, w - 28, y)
    hints = kbd(28, h - 48 + 10, "esc", 36) + t(28 + 48, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints, "2 providers · 46 registry agents")
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

def option_f():
    """F — Wide grid: filter chips over a 3-column card grid of registry agents."""
    w, h = 736, 640
    s = shell(w, h)
    y = 64
    s += search_icon(28, y + 4) + t(52, y + 20, "Search the ACP Registry…", 13, DIM)
    s += line(28, y + 34, w - 28, y + 34)
    y += 46
    chips = [("All", True), ("Binary", False), ("npx", False), ("uvx", False), ("Built-in", False)]
    cx = 28
    for label, active in chips:
        cw = len(label) * 7 + 24
        s += r(cx, y, cw, 26, HOVER if active else SURFACE, "none", 10)
        s += t(cx + cw/2, y + 17, label, 12, FG if active else MUTED, 500, "middle")
        cx += cw + 8
    s += t(w - 28, y + 17, "46 agents", 11.5, DIM, 400, "end", MONO)
    y += 42
    cards = [("Kilo", "The open source coding agent", "kilo · v7.8.32", "Add"),
             ("Amp", "ACP wrapper for Amp — the frontier", "amp-acp · v0.13.0", "Built-in"),
             ("OpenCode", "ACP server for OpenCode", "opencode · binary", "Built-in"),
             ("Claude Agent", "Claude over ACP, by Anthropic", "claude-acp · npx", "Built-in"),
             ("Cursor", "Cursor's coding agent", "cursor · binary", "Built-in"),
             ("GitHub Copilot", "GitHub's agent over ACP", "github-copilot-cli", "Built-in")]
    cw, ch, gap = 224, 148, 12
    for i, (name, desc, meta, action) in enumerate(cards):
        x = 28 + (i % 3) * (cw + gap); cy = y + (i // 3) * (ch + 12)
        s += r(x, cy, cw, ch, SURFACE, LINE, 16)
        s += robot(x + 14, cy + 14) + t(x + 40, cy + 28, name, 13, FG, 500)
        words = desc.split()
        lines, cur = [], ""
        for wd in words:
            if len(cur) + len(wd) + 1 > 34 and cur: lines.append(cur); cur = wd
            else: cur = (cur + " " + wd).strip()
        if cur: lines.append(cur)
        for j, ln in enumerate(lines[:2]):
            s += t(x + 14, cy + 54 + j * 17, ln, 12, MUTED)
        s += t(x + 14, cy + ch - 44, meta, 11, DIM, 400, "start", MONO)
        s += button(x + 14, cy + ch - 36, action, 76, 26)
    hints = kbd(28, h - 48 + 10, "esc", 36) + t(28 + 48, h - 48 + 24, "Close", 12, MUTED)
    s += footer(w, h, hints, "Aider · ZCode under TerminalVibe providers")
    return f'<svg xmlns="http://www.w3.org/2000/svg" width="{w}" height="{h}" viewBox="0 0 {w} {h}">{s}</svg>'

if __name__ == "__main__":
    for name, fn in [("prov-add-a-palette", option_a), ("prov-add-b-tabs", option_b), ("prov-add-c-cards", option_c),
                     ("prov-add-d-split", option_d), ("prov-add-e-table", option_e), ("prov-add-f-grid", option_f)]:
        path = f"mockups/{name}.svg"
        open(path, "w").write(fn())
        print("wrote", path)
