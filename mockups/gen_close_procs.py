# Close-tab confirmation: identifying running processes (3 structural options).
import math
import os

BG = '#141414'
CANVAS = '#0c0c0c'
SURF = '#1c1c1c'
HOVER = '#222222'
LINE = '#242424'
EDGE = '#2e2e2e'       # color-mix(in srgb, #141414 86%, #e6e6e6)
BORDER = '#303030'
FG = '#e6e6e6'
MUTED = '#8a8a8a'
DIM = '#666666'
ERR = '#f07882'
ERR_BG = '#261c1d'     # 8% error over bg
ERR_EDGE = '#6c3c40'   # 40% error over bg
ERR_BG_H = '#362123'   # 16% error over bg
CLAUDE = '#d97757'

UI = 'Geist, Inter, Segoe UI, sans-serif'
MONO = 'Geist Mono, Consolas, monospace'

OUT = os.path.dirname(os.path.abspath(__file__))
MW = 420
PAD = 24
GAP = 24
W = PAD * 2 + MW * 2 + GAP


def esc(s):
    return str(s).replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;').replace('"', '&quot;')


def t(x, y, s, size=13, fill=FG, w=400, mono=False, anchor='start'):
    fam = MONO if mono else UI
    return f'<text x="{x}" y="{y}" font-family="{fam}" font-size="{size}" font-weight="{w}" fill="{fill}" text-anchor="{anchor}">{esc(s)}</text>'


def r(x, y, w, h, fill='none', rx=0, stroke=None, sw=1):
    st = f' stroke="{stroke}" stroke-width="{sw}"' if stroke else ''
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{fill}"{st}/>'


def warn_icon(cx, cy):
    return (
        f'<circle cx="{cx}" cy="{cy}" r="7.2" fill="none" stroke="{ERR}" stroke-width="1.5"/>'
        f'<line x1="{cx}" y1="{cy-3.2}" x2="{cx}" y2="{cy+0.6}" stroke="{ERR}" stroke-width="1.5" stroke-linecap="round"/>'
        f'<circle cx="{cx}" cy="{cy+3.3}" r="0.9" fill="{ERR}"/>'
    )


def proc_icon(kind, cx, cy, size=14):
    s = size / 14.0
    if kind == 'claude':
        rays = []
        for deg in range(0, 360, 36):
            a = math.radians(deg)
            x2 = cx + math.cos(a) * 5.6 * s
            y2 = cy + math.sin(a) * 5.6 * s
            rays.append(f'<line x1="{cx:.1f}" y1="{cy:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" stroke="{CLAUDE}" stroke-width="{1.5*s:.1f}" stroke-linecap="round"/>')
        return ''.join(rays) + f'<circle cx="{cx}" cy="{cy}" r="{1.6*s:.1f}" fill="{CLAUDE}"/>'
    if kind == 'vite':
        return (
            f'<path d="M{cx+0.8*s:.1f} {cy-5.8*s:.1f} L{cx-4.2*s:.1f} {cy+0.8*s:.1f} H{cx-0.3*s:.1f} '
            f'L{cx-1.2*s:.1f} {cy+5.8*s:.1f} L{cx+4.2*s:.1f} {cy-0.8*s:.1f} H{cx+0.3*s:.1f} Z" '
            f'fill="none" stroke="{MUTED}" stroke-width="1.35" stroke-linejoin="round"/>'
        )
    if kind == 'term':
        x, y = cx - 6 * s, cy - 5 * s
        return (
            f'<rect x="{x:.1f}" y="{y:.1f}" width="{12*s:.1f}" height="{10*s:.1f}" rx="2" fill="none" stroke="{MUTED}" stroke-width="1.3"/>'
            f'<path d="M{x+2.6*s:.1f} {y+3.2*s:.1f} l2.2 1.8 l-2.2 1.8 M{x+6.2*s:.1f} {y+6.8*s:.1f} h3" '
            f'fill="none" stroke="{MUTED}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"/>'
        )
    return f'<circle cx="{cx}" cy="{cy}" r="{5*s:.1f}" fill="none" stroke="{MUTED}" stroke-width="1.3"/>'


def stop_square(cx, cy, color=MUTED, hovered=False):
    out = ''
    if hovered:
        out += r(cx - 11, cy - 11, 22, 22, ERR_BG_H, 6, ERR_EDGE, 1)
    # Filled 2px-rounded square (per ui-style.md: Stop icons are a filled square)
    out += r(cx - 4.5, cy - 4.5, 9, 9, color, 2)
    return out


def modal_shell(x, y, body_h, body_svg, title='Close tab?', ok_label='Close tab'):
    foot_h = 44
    h = body_h + foot_h
    cid = f'clip_{x}_{y}'
    out = f'<defs><clipPath id="{cid}"><rect x="{x}" y="{y}" width="{MW}" height="{h}" rx="12"/></clipPath></defs>'
    out += r(x, y + 6, MW, h, '#000000', 12)
    out += f'<g clip-path="url(#{cid})">'
    out += r(x, y, MW, h, BG)
    out += warn_icon(x + 26, y + 28)
    out += t(x + 42, y + 33, title, 14, FG, 600)
    out += f'<g transform="translate({x},{y})">{body_svg}</g>'
    fy = y + body_h
    out += r(x, fy, MW, foot_h, SURF)
    out += f'<line x1="{x}" y1="{fy}" x2="{x+MW}" y2="{fy}" stroke="{LINE}"/>'
    ok_w = 84
    cancel_w = 64
    ok_x = x + MW - 12 - ok_w
    cancel_x = ok_x - 8 - cancel_w
    by = fy + 10
    out += r(cancel_x, by, cancel_w, 24, 'none', 6, BORDER)
    out += t(cancel_x + cancel_w / 2, by + 16.5, 'Cancel', 13, FG, 500, anchor='middle')
    out += r(ok_x, by, ok_w, 24, ERR_BG, 6, ERR_EDGE)
    out += t(ok_x + ok_w / 2, by + 16.5, ok_label, 13, ERR, 500, anchor='middle')
    out += '</g>'
    out += r(x + 0.5, y + 0.5, MW - 1, h - 1, 'none', 12, EDGE)
    return out, h


def chip(x, y, kind, label, extra=None):
    lw = len(label) * 6.7
    ew = (len(extra) * 6.5 + 8) if extra else 0
    w = int(24 + lw + ew + 8)
    out = r(x, y - 14.5, w, 20, HOVER, 5, LINE)
    out += proc_icon(kind, x + 11, y - 4.5, 11.5)
    out += f'<text x="{x+21}" y="{y}" font-family="{UI}" font-size="12" font-weight="500" fill="{FG}">{esc(label)}'
    if extra:
        out += f'<tspan dx="6" font-family="{MONO}" font-size="11" font-weight="400" fill="{DIM}">{esc(extra)}</tspan>'
    out += '</text>'
    return out, w


def save_svg(filename, caption, left_label, left_svg, left_h, right_label, right_svg, right_h):
    top = 56
    h = top + max(left_h, right_h) + PAD
    svg = f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{h}" viewBox="0 0 {W} {h}">'
    svg += r(0, 0, W, h, CANVAS)
    svg += t(PAD, 24, caption, 12.5, MUTED, 500)
    svg += t(PAD, 46, left_label, 11.5, DIM, 400)
    svg += t(PAD + MW + GAP, 46, right_label, 11.5, DIM, 400)
    svg += left_svg + right_svg
    svg += '</svg>'
    with open(os.path.join(OUT, filename), 'w', encoding='utf-8') as f:
        f.write(svg)


# ─────────────────────────────────────────────────────────────────────────────
# OPTION A: Inline process chips (compact, minimal chrome)
# ─────────────────────────────────────────────────────────────────────────────
def build_a():
    # Left: single process
    b1 = (
        f'<text x="18" y="61" font-family="{UI}" font-size="13" fill="{MUTED}">'
        f'<tspan font-weight="500" fill="{FG}">create a PR and merge it</tspan> is running:</text>'
    )
    c1, w1 = chip(18, 86, 'claude', 'Claude Code')
    b1 += c1
    b1 += t(18, 112, 'Closing it will terminate the process.', 13, MUTED)
    left, lh = modal_shell(PAD, 56, 130, b1)

    # Right: multiple processes
    b2 = (
        f'<text x="18" y="61" font-family="{UI}" font-size="13" fill="{MUTED}">'
        f'<tspan font-weight="500" fill="{FG}">create a PR and merge it</tspan> is running 3 processes:</text>'
    )
    x = 18
    c_a, wa = chip(x, 86, 'claude', 'Claude Code'); x += wa + 6
    c_b, wb = chip(x, 86, 'vite', 'vite', ':5173'); x += wb + 6
    c_c, wc = chip(x, 86, 'term', 'vitest')
    b2 += c_a + c_b + c_c
    b2 += t(18, 112, 'Closing it will terminate them.', 13, MUTED)
    right, rh = modal_shell(PAD + MW + GAP, 56, 130, b2)

    save_svg(
        'closeproc-a.svg',
        'A · Inline process chips — compact chip row inside the prompt (full command & PID in tooltip)',
        '1 running process', left, lh,
        '3 running processes', right, rh,
    )


# ─────────────────────────────────────────────────────────────────────────────
# OPTION B: Flat hairline process rows (scannable, no nested box)
# ─────────────────────────────────────────────────────────────────────────────
def flat_row(y, kind, name, detail, meta, detail_mono=False, last=False):
    out = proc_icon(kind, 26, y + 16, 13.5)
    dfam = MONO if detail_mono else UI
    dsize = 11.5 if detail_mono else 12
    out += (
        f'<text x="40" y="{y+20}" font-family="{UI}" font-size="13" font-weight="500" fill="{FG}">{esc(name)}'
        + (f'<tspan dx="8" font-family="{dfam}" font-size="{dsize}" font-weight="400" fill="{MUTED}">{esc(detail)}</tspan>' if detail else '')
        + '</text>'
    )
    out += t(MW - 18, y + 20, meta, 11.5, DIM, 400, mono=True, anchor='end')
    if not last:
        out += f'<line x1="18" y1="{y+32}" x2="{MW-18}" y2="{y+32}" stroke="{LINE}"/>'
    return out


def build_b():
    lead = (
        f'<text x="18" y="60" font-family="{UI}" font-size="13" fill="{MUTED}">'
        f'Closing <tspan font-weight="500" fill="{FG}">create a PR and merge it</tspan> will terminate:</text>'
    )
    b1 = (
        lead
        + f'<line x1="18" y1="74" x2="{MW-18}" y2="74" stroke="{LINE}"/>'
        + flat_row(75, 'claude', 'Claude Code', 'Working · Opus 4.6', 'PID 14820', last=True)
    )
    left, lh = modal_shell(PAD, 56, 122, b1)

    b2 = (
        lead
        + f'<line x1="18" y1="74" x2="{MW-18}" y2="74" stroke="{LINE}"/>'
        + flat_row(75, 'claude', 'Claude Code', 'Working', 'PID 14820')
        + flat_row(108, 'vite', 'vite', 'npm run dev', ':5173', detail_mono=True)
        + flat_row(141, 'term', 'vitest', 'Bottom terminal', 'PID 15312', last=True)
    )
    right, rh = modal_shell(PAD + MW + GAP, 56, 188, b2)

    save_svg(
        'closeproc-b.svg',
        'B · Flat hairline process list — name, command or source, and port/PID at a glance',
        '1 running process', left, lh,
        '3 running processes', right, rh,
    )


# ─────────────────────────────────────────────────────────────────────────────
# OPTION C: Two-line detail rows + per-process Stop action (filled square)
# ─────────────────────────────────────────────────────────────────────────────
def detail_row(y, kind, name, source, cmd, meta, hovered=False, last=False):
    out = ''
    if hovered:
        out += r(8, y + 2, MW - 16, 44, HOVER, 6)
    out += proc_icon(kind, 26, y + 17, 13.5)
    out += (
        f'<text x="42" y="{y+20}" font-family="{UI}" font-size="13" font-weight="500" fill="{FG}">{esc(name)}'
        + (f'<tspan dx="8" font-family="{UI}" font-size="12" font-weight="400" fill="{MUTED}">{esc(source)}</tspan>' if source else '')
        + '</text>'
    )
    out += t(42, y + 37, cmd, 11.5, DIM, 400, mono=True)
    out += t(MW - 46, y + 20, meta, 11.5, DIM, 400, mono=True, anchor='end')
    out += stop_square(MW - 26, y + 24, ERR if hovered else MUTED, hovered=hovered)
    if not last:
        out += f'<line x1="18" y1="{y+48}" x2="{MW-18}" y2="{y+48}" stroke="{LINE}"/>'
    return out


def build_c():
    b1 = (
        f'<text x="18" y="60" font-family="{UI}" font-size="13" fill="{MUTED}">'
        f'<tspan font-weight="500" fill="{FG}">create a PR and merge it</tspan> has a running process.</text>'
        + f'<line x1="0" y1="74" x2="{MW}" y2="74" stroke="{LINE}"/>'
        + detail_row(78, 'claude', 'Claude Code', 'Working · Opus 4.6', 'claude -p --output-format stream-json', 'PID 14820', last=True)
    )
    left, lh = modal_shell(PAD, 56, 134, b1)

    b2 = (
        f'<text x="18" y="60" font-family="{UI}" font-size="13" fill="{MUTED}">'
        f'<tspan font-weight="500" fill="{FG}">create a PR and merge it</tspan> has 3 running processes.</text>'
        + f'<line x1="0" y1="74" x2="{MW}" y2="74" stroke="{LINE}"/>'
        + detail_row(78, 'claude', 'Claude Code', 'Working', 'claude -p --output-format stream-json', 'PID 14820')
        + detail_row(126, 'vite', 'vite', 'Server · :5173', 'npm run dev -- --port 5173', 'PID 15104', hovered=True)
        + detail_row(174, 'term', 'vitest', 'Bottom terminal', 'vitest --watch', 'PID 15312', last=True)
    )
    right, rh = modal_shell(PAD + MW + GAP, 56, 230, b2)

    save_svg(
        'closeproc-c.svg',
        'C · Detailed rows with per-process Stop — full command line + stop individual processes',
        '1 running process', left, lh,
        '3 running processes (2nd row hovered)', right, rh,
    )


if __name__ == '__main__':
    build_a()
    build_b()
    build_c()
    print('generated closeproc-{a,b,c}.svg')
