# Orchestrator (T3 Code / Antigravity style): 3 ways to watch workers + the Settings page.
# Run: python mockups/gen_orchestrator.py  -> mockups/orch-a.svg, orch-b.svg, orch-c.svg, orch-settings.svg
import os, base64
OUT = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(OUT)
BG, SB, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC = '#141414', '#181818', '#1c1c1c', '#232323', '#242424', '#2b2b2b', '#e6e6e6', '#8a8a8a', '#666666', '#5b9cf5'
ACT = '#1a2230'  # --ui-active stand-in (accent 14% over bg)
OK, ERR, WARN = '#4fc6a0', '#f07882', '#e5b54a'  # --ui-success / --ui-error / --ui-warning
UI, MONO = 'Geist,Segoe UI,sans-serif', 'Geist Mono,Consolas,monospace'
W, H = 1180, 700


def t(x, y, s, c=FG, sz=13, w=400, mono=False, anchor='start'):
    s = str(s).replace('&', '&amp;').replace('<', '&lt;')
    return f'<text x="{x}" y="{y}" fill="{c}" font-size="{sz}" font-weight="{w}" font-family="{MONO if mono else UI}" text-anchor="{anchor}">{s}</text>'


def r(x, y, w, h, f, rx=0, st=None):
    return f'<rect x="{x}" y="{y}" width="{w}" height="{h}" rx="{rx}" fill="{f}"' + (f' stroke="{st}"' if st else '') + '/>'


_logos = {}


def logo(x, y, name, s=14):
    if name not in _logos:
        with open(os.path.join(ROOT, 'icons', 'harness', name + '.png'), 'rb') as fh:
            _logos[name] = base64.b64encode(fh.read()).decode()
    inv = ' style="filter:invert(.9)"' if name in ('codex', 'opencode') else ''  # dark marks, shown light in the app
    return f'<image x="{x}" y="{y}" width="{s}" height="{s}"{inv} href="data:image/png;base64,{_logos[name]}"/>'


def ico(x, y, kind, c=MUT):  # lucide-ish 14px glyphs, top-left at (x, y)
    sw = f'fill="none" stroke="{c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round"'
    if kind == 'spin':
        return f'<circle cx="{x+7}" cy="{y+7}" r="5.5" {sw.replace(c, EDGE)}/><path d="M{x+7} {y+1.5}a5.5 5.5 0 0 1 5.5 5.5" {sw}/>'
    if kind == 'check':
        return f'<circle cx="{x+7}" cy="{y+7}" r="6" {sw}/><path d="M{x+4.5} {y+7.2}l1.8 1.8 3.4-3.6" {sw}/>'
    if kind == 'warn':
        return f'<circle cx="{x+7}" cy="{y+7}" r="6" {sw}/><path d="M{x+7} {y+4}v3.5M{x+7} {y+9.8}v.2" {sw}/>'
    if kind == 'hand':  # needs you: circle-help
        return f'<circle cx="{x+7}" cy="{y+7}" r="6" {sw}/><path d="M{x+5.3} {y+5.4}a1.8 1.8 0 1 1 2.5 1.7c-.6.3-.8.7-.8 1.3M{x+7} {y+10}v.2" {sw}/>'
    if kind == 'search':
        return f'<circle cx="{x+6}" cy="{y+6}" r="4.2" {sw}/><path d="M{x+9.2} {y+9.2}l3.3 3.3" {sw}/>'
    if kind == 'branch':
        return f'<circle cx="{x+4}" cy="{y+11}" r="1.6" {sw}/><circle cx="{x+10}" cy="{y+4}" r="1.6" {sw}/><path d="M{x+4} {y+2}v7.4M{x+10} {y+5.6}c0 3-6 2-6 3.8" {sw}/>'
    if kind == 'workflow':  # orchestrator: one box feeding two
        return f'<rect x="{x+4.5}" y="{y+1.5}" width="5" height="4" rx="1" {sw}/><rect x="{x+1}" y="{y+9}" width="5" height="4" rx="1" {sw}/><rect x="{x+8}" y="{y+9}" width="5" height="4" rx="1" {sw}/><path d="M{x+7} {y+5.5}v1.7M{x+3.5} {y+9}V{y+7.2}h7V{y+9}" {sw}/>'
    if kind == 'toggle-on':
        return r(x, y, 32, 18, ACC, 9) + f'<circle cx="{x+23}" cy="{y+9}" r="6.5" fill="#fff"/>'
    if kind == 'toggle-off':
        return r(x, y, 32, 18, HOV, 9, EDGE) + f'<circle cx="{x+9}" cy="{y+9}" r="6.5" fill="{MUT}"/>'
    p = {'chev-r': f'M{x+5} {y+3}l4 4-4 4', 'chev-d': f'M{x+3} {y+5}l4 4 4-4', 'chev-u': f'M{x+3} {y+9}l4-4 4 4',
         'x': f'M{x+3.5} {y+3.5}l7 7M{x+10.5} {y+3.5}l-7 7', 'plus': f'M{x+7} {y+2}v10M{x+2} {y+7}h10',
         'stop': f'M{x+3} {y+3}h8v8H{x+3}z', 'folder': f'M{x+1} {y+3}h4l1.5 1.5H{x+13}v8H{x+1}z',
         'ext': f'M{x+8} {y+2}h4v4M{x+12} {y+2}l-6 6M{x+10} {y+8}v4H{x+2}V{y+4}h4',
         'term': f'M{x+1.5} {y+2.5}h11v9h-11zM{x+4} {y+5.5}l2 1.5-2 1.5M{x+7.5} {y+9}h2.5',
         'chat': f'M{x+2} {y+2}h10v8H{x+6}l-3 3v-3H{x+2}z', 'panel': f'M{x+1.5} {y+2.5}h11v9h-11zM{x+8.5} {y+2.5}v9',
         'gear': f'M{x+7} {y+4.5}a2.5 2.5 0 1 0 0 5a2.5 2.5 0 1 0 0-5M{x+7} {y+1}v2M{x+7} {y+11}v2M{x+1} {y+7}h2M{x+11} {y+7}h2'}
    return f'<path d="{p[kind]}" {sw}/>'


STATE = {'run': ('spin', ACC), 'ask': ('hand', WARN), 'done': ('check', OK), 'fail': ('warn', ERR)}


def state(x, y, s):
    k, c = STATE[s]
    return ico(x, y, k, c)


# Shared fake data: an orchestrator thread and its four workers
ORCH = ('Ship yearly billing', 'claude', 'Claude Code · Opus', 'feat/billing')
WORKERS = [
    ('run', 'Pricing card toggle', 'codex', 'Codex', 'tv/pricing-toggle', 'Edit src/components/PricingCard.tsx', '2:14', '+48 −6'),
    ('ask', 'Stripe price IDs', 'claude', 'Claude Code · Sonnet', 'tv/stripe-prices', 'Allow Bash?  npm i stripe@latest', '1:02', '+12 −2'),
    ('done', 'Checkout tests', 'opencode', 'OpenCode', 'tv/checkout-tests', '12 tests added, all pass', '4:40', '+210 −0'),
    ('fail', 'Billing FAQ page', 'agy', 'Antigravity', 'tv/billing-docs', 'Stopped: weekly quota reached', '0:51', ''),
]


def diff(x, y, s, anchor='end'):
    if not s:
        return ''
    a, d = s.split(' ')
    if anchor == 'end':
        return t(x - len(d) * 6.6 - 6, y, a, OK, 11, mono=True, anchor='end') + t(x, y, d, ERR, 11, mono=True, anchor='end')
    return t(x, y, a, OK, 11, mono=True) + t(x + len(a) * 6.6 + 6, y, d, ERR, 11, mono=True)


def btn(x, y, w, label, kind='sec', h=24):
    if kind == 'pri':
        return r(x, y, w, h, ACC, 10) + t(x + w / 2, y + h / 2 + 4.5, label, '#0d1017', 12.5, 500, anchor='middle')
    return r(x + .5, y + .5, w - 1, h - 1, 'none', 10, EDGE) + t(x + w / 2, y + h / 2 + 4.5, label, FG, 12.5, 500, anchor='middle')


# ---------- app chrome ----------
def thread_card(o, x, y, w, title, time, branch, logos, sel=False, extra=''):
    if sel:
        o.append(r(x, y, w, 46, HOV, 6))
    o += [t(x + 10, y + 19, title, FG, 13), t(x + w - 10, y + 19, time, DIM, 11, anchor='end'),
          ico(x + 10, y + 26, 'branch', DIM), t(x + 28, y + 37, branch, DIM, 11, mono=True)]
    for i, lg in enumerate(logos):
        o.append(logo(x + w - 24 - i * 18, y + 27, lg, 12))
    if extra:
        o.append(extra)
    return y + 50


def sidebar(o, y0, threads):
    o += [r(0, y0, 250, H - 36, SB), r(250, y0, 1, H - 36, LINE)]
    y = y0 + 12
    o += [t(16, y + 14, 'Workspaces', MUT, 12, 500), ico(214, y + 3, 'plus', MUT)]
    y += 34
    for name, n, procs, act in [('Main', 1, [], False), ('acme-web', 6, [('term', 'npm run dev')], True)]:
        if act:
            o.append(r(8, y - 4, 234, 30 + 18 * len(procs), ACT, 6))
        o += [t(18, y + 15, name, FG, 13, 500), t(228, y + 15, n, DIM, 11, anchor='end')]
        for i, (k, p) in enumerate(procs):
            o += [ico(18, y + 24 + i * 18, k, DIM), t(36, y + 35 + i * 18, p, MUT, 12)]
        y += 38 + 18 * len(procs)
    threads(o, 8, y0 + 230)


def chrome(label, tabs, main, threads):
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W}" height="{H+40}" viewBox="0 0 {W} {H+40}">',
         r(0, 0, W, H + 40, '#0e0e0e'), t(12, 25, label, MUT, 12, 500)]
    y0 = 40
    o += [r(0, y0, W, 36, SB), r(0, y0 + 35, W, 1, LINE), ico(14, y0 + 11, 'panel', MUT), t(40, y0 + 23, 'TerminalVibe', DIM, 12)]
    for i, k in enumerate(['chat', 'gear']):
        o.append(ico(W - 62 + i * 30, y0 + 11, k, MUT))
    sidebar(o, y0 + 36, threads)
    mx, my = 251, y0 + 36
    o += [r(mx, my, W - mx, 34, SB), r(mx, my + 33, W - mx, 1, LINE)]
    tx = mx
    for nm, ic, act in tabs:
        tw = 44 + len(nm) * 7
        if act:
            o += [r(tx, my, tw, 34, BG), r(tx, my + 32, tw, 2, ACC)]
        o += [ico(tx + 12, my + 10, ic, FG if act else DIM), t(tx + 32, my + 21, nm, FG if act else MUT, 12.5, 500 if act else 400)]
        tx += tw
    o += [ico(tx + 8, my + 10, 'plus', MUT), r(mx, my + 34, W - mx, H - 70, BG)]
    o.append(main(mx, my + 34, W - mx, H - 70))
    o.append('</svg>')
    return ''.join(o)


def history(o, x, y, w, rows_open):
    bw = min(430, w - 60)
    o += [r(x + w - bw, y, bw, 54, SURF, 12),
          t(x + w - bw + 16, y + 22, 'Plan yearly billing and split it across workers.', FG, 13),
          t(x + w - bw + 16, y + 40, 'UI on Codex, docs on Antigravity.', FG, 13)]
    y += 78
    o += [logo(x, y - 11, 'claude'), t(x + 22, y, 'Claude Code', FG, 13, 500), t(x + w, y, '12:24', DIM, 11, anchor='end')]
    y += 28
    o.append(t(x, y, 'I split it into four tasks; each worker has its own worktree and branch.', FG, 13))
    y += 26
    if not rows_open:  # the turn's record, folded: the live view is elsewhere
        o += [ico(x, y - 11, 'workflow', MUT), t(x + 22, y, 'Started 4 workers', MUT, 12.5),
              t(x + 134, y, '· Codex, Claude Code, OpenCode, Antigravity', DIM, 12.5), ico(x + w - 14, y - 11, 'chev-r', DIM)]
        return y + 30
    o.append(t(x, y, 'Started 4 workers', MUT, 12.5))
    y += 12
    for st, title, lg, _, _, step, tm, _ in WORKERS:
        o += [state(x + 4, y + 9, st), logo(x + 26, y + 9, lg), t(x + 48, y + 21, title, FG, 13),
              t(x + 64 + len(title) * 6.8, y + 21, step, DIM, 12), t(x + w, y + 21, tm, DIM, 11, mono=True, anchor='end')]
        y += 32
    return y + 8


def composer(o, x, y, w, tray_top=False):
    rad = 0 if tray_top else 12
    o.append(f'<path d="M{x} {y+rad} a{rad} {rad} 0 0 1 {rad} {-rad} H{x+w-rad} a{rad} {rad} 0 0 1 {rad} {rad} V{y+84} a12 12 0 0 1 -12 12 H{x+12} a12 12 0 0 1 -12 -12 Z" fill="{SB}" stroke="{EDGE}"/>')
    o += [t(x + 16, y + 28, 'Message the orchestrator…', DIM, 13),
          r(x + 10, y + 58, 150, 26, 'none', 8), logo(x + 16, y + 64, 'claude'), t(x + 36, y + 76, 'Opus · High', MUT, 12.5),
          ico(x + 112, y + 64, 'chev-d', DIM),
          r(x + 140, y + 58, 112, 26, HOV, 8), ico(x + 148, y + 64, 'workflow', FG), t(x + 168, y + 76, 'Orchestrator', FG, 12.5, 500)]
    o += [r(x + w - 38, y + 58, 28, 28, ACC, 14), ico(x + w - 31, y + 65, 'chev-u', '#0d1017')]
    o += [ico(x + 4, y + 106, 'folder', DIM), t(x + 22, y + 117, '~/code/acme-web', DIM, 11.5, mono=True),
          ico(x + 140, y + 106, 'branch', DIM), t(x + 158, y + 117, 'feat/billing', DIM, 11.5, mono=True),
          t(x + w, y + 117, 'Accept edits', DIM, 11.5, anchor='end')]


# ---------- A: lineage in the threads sidebar + workers tray on the composer ----------
def threads_tree(o, x, y):
    o += [ico(x + 6, y + 2, 'chev-d', DIM), t(x + 26, y + 13, 'Threads', MUT, 12, 500)]
    y += 26
    y = thread_card(o, x, y, 234, ORCH[0], 'now', ORCH[3], ['claude'], True,
                    ico(x + 160, y + 26, 'workflow', DIM) + t(x + 178, y + 37, '4', DIM, 11))
    top = y
    for st, title, lg, *_rest in WORKERS:
        tm = _rest[-2]
        o += [state(x + 22, y + 9, st), t(x + 44, y + 21, title, FG if st in ('run', 'ask') else MUT, 12.5),
              logo(x + 186, y + 10, lg, 12), t(x + 226, y + 21, tm.split(':')[0] + 'm', DIM, 11, anchor='end')]
        y += 30
    o.append(r(x + 13, top, 1, y - top - 6, LINE))
    y += 6
    thread_card(o, x, y, 234, 'Fix flaky checkout test', '1d', 'main', ['claude'])


def mainA(x, y, w, h):
    o = []
    cw = min(720, w - 80)
    cx = x + (w - cw) / 2
    history(o, cx, y + 28, cw, False)
    o.append(t(cx, y + 220, 'I\'ll review each branch as it finishes. Stripe is waiting for your approval.', FG, 13))
    cy = y + h - 132
    ty = cy - 32 - 4 * 36 - 6
    o.append(f'<path d="M{cx} {cy} V{ty+12} a12 12 0 0 1 12 -12 H{cx+cw-12} a12 12 0 0 1 12 12 V{cy}" fill="{BG}" stroke="{EDGE}"/>')
    o += [ico(cx + 14, ty + 9, 'workflow', MUT), t(cx + 34, ty + 21, 'Workers', FG, 12.5, 500), t(cx + 90, ty + 21, '4', DIM, 12),
          ico(cx + 106, ty + 9, 'hand', WARN), t(cx + 124, ty + 21, '1 needs you', WARN, 12), ico(cx + cw - 26, ty + 9, 'chev-d', MUT)]
    yy = ty + 32
    for i, (st, title, lg, who, br, step, tm, df) in enumerate(WORKERS):
        if i == 1:
            o.append(r(cx + 6, yy, cw - 12, 36, HOV, 6))
        o += [state(cx + 14, yy + 11, st), logo(cx + 36, yy + 11, lg), t(cx + 58, yy + 23, title, FG, 13),
              t(cx + 196, yy + 23, step, WARN if st == 'ask' else DIM, 12, mono=st == 'ask')]
        if st == 'ask':
            o += [btn(cx + cw - 128, yy + 6, 56, 'Deny'), btn(cx + cw - 66, yy + 6, 56, 'Allow', 'pri')]
        else:
            o += [diff(cx + cw - 70, yy + 23, df), t(cx + cw - 16, yy + 23, tm, DIM, 11, mono=True, anchor='end')]
        yy += 36
    composer(o, cx, cy, cw, True)
    return ''.join(o)


# ---------- B: Workers panel at the chat's right ----------
def threads_flat(o, x, y):
    o += [ico(x + 6, y + 2, 'chev-d', DIM), t(x + 26, y + 13, 'Threads', MUT, 12, 500)]
    y += 26
    y = thread_card(o, x, y, 234, ORCH[0], 'now', ORCH[3], ['claude'], True,
                    ico(x + 136, y + 26, 'workflow', DIM) + t(x + 154, y + 37, '4 · 1', DIM, 11) + ico(x + 186, y + 26, 'hand', WARN))
    thread_card(o, x, y, 234, 'Fix flaky checkout test', '1d', 'main', ['claude'])


def mainB(x, y, w, h):
    o = []
    pw = 400
    cw = w - pw - 1
    hx = x + 32
    history(o, hx, y + 28, cw - 64, False)
    o.append(t(hx, y + 220, 'I\'ll review each branch as it finishes.', FG, 13))
    composer(o, hx, y + h - 132, cw - 64)
    px = x + cw
    o += [r(px, y, 1, h, LINE), r(px + 1, y, pw, 34, SB), r(px + 1, y + 33, pw, 1, LINE)]
    tx = px + 1
    for nm, ic, act in [('Workers', 'workflow', True), ('Files', 'folder', False), ('Diff', 'branch', False)]:
        tw = 40 + len(nm) * 7
        if act:
            o.append(r(tx, y, tw, 34, BG))
        o += [ico(tx + 10, y + 10, ic, FG if act else MUT), t(tx + 30, y + 21, nm, FG if act else MUT, 12, 500 if act else 400)]
        tx += tw
    yy = y + 34
    o += [t(px + 16, yy + 26, '4 workers', FG, 13, 500), t(px + 86, yy + 26, '1 running · 1 needs you · 1 done · 1 failed', DIM, 12)]
    yy += 42
    for st, title, lg, who, br, step, tm, df in WORKERS:
        o.append(r(px + 1, yy, pw, 1, LINE))
        rh = 112 if st == 'ask' else 76
        o += [state(px + 16, yy + 13, st), t(px + 40, yy + 25, title, FG, 13, 500), t(px + pw - 16, yy + 25, tm, DIM, 11, mono=True, anchor='end'),
              logo(px + 40, yy + 35, lg, 12), t(px + 58, yy + 46, who, MUT, 12), ico(px + 66 + len(who) * 6.6, yy + 35, 'branch', DIM),
              t(px + 84 + len(who) * 6.6, yy + 46, br, DIM, 11, mono=True), diff(px + pw - 16, yy + 46, df)]
        if st == 'ask':
            o += [r(px + 40, yy + 56, pw - 56, 26, SURF, 6), t(px + 50, yy + 73, 'Bash', MUT, 12), t(px + 86, yy + 73, 'npm i stripe@latest', FG, 11.5, mono=True),
                  btn(px + pw - 136, yy + 86, 56, 'Deny'), btn(px + pw - 72, yy + 86, 56, 'Allow', 'pri')]
        else:
            o.append(t(px + 40, yy + 66, step, ERR if st == 'fail' else DIM, 12))
        yy += rh
    fy = y + h - 36
    o += [r(px + 1, fy, pw, 36, SURF), r(px + 1, fy, pw, 1, LINE),
          t(px + 16, fy + 22, '~/.terminalvibe/worktrees', DIM, 11, mono=True), btn(px + pw - 86, fy + 6, 70, 'Stop all')]
    return ''.join(o)


# ---------- C: Agents tab, a manager view across every orchestrator (Antigravity's inbox + list) ----------
GROUP2 = (('Refactor auth', 'codex', 'Codex', 'refactor/auth'),
          [('done', 'Session store', 'claude', 'Claude Code · Sonnet', 'tv/session-store', '', '6:05', '+96 −140'),
           ('done', 'Token refresh', 'codex', 'Codex', 'tv/token-refresh', '', '3:12', '+40 −18')])


def mainC(x, y, w, h):
    o = []
    o += [r(x + 20.5, y + 16.5, 260, 32, '#181818', 10, EDGE), ico(x + 32, y + 25, 'search', DIM), t(x + 54, y + 37, 'Filter workers', DIM, 13),
          r(x + 292.5, y + 16.5, 318, 32, 'none', 10, EDGE), r(x + 296, y + 20, 48, 26, HOV, 7)]
    sx = x + 296
    for i, (lbl, n) in enumerate([('All', ''), ('Running', '1'), ('Needs you', '1'), ('Done', '3')]):
        sw = 48 if i == 0 else len(lbl) * 7 + 34
        o += [t(sx + sw / 2 - (5 if n else 0), y + 37, lbl, FG if i == 0 else MUT, 12.5, 500, anchor='middle')]
        if n:
            o.append(t(sx + sw / 2 + len(lbl) * 3.5 + 1, y + 37, n, DIM, 11, anchor='start'))
        sx += sw
    o += [btn(x + w - 150, y + 20, 130, 'New orchestrator', 'sec', 26), r(x, y + 64, w, 1, LINE)]
    # inbox column
    iw = 330
    o += [r(x + iw, y + 65, 1, h - 65, LINE), t(x + 20, y + 92, 'Needs you', FG, 14, 600), t(x + 104, y + 92, '3', DIM, 12)]
    yy = y + 108
    inbox = [('claude', 'Stripe price IDs', 'Allow Bash?', 'npm i stripe@latest', ['Deny', 'Allow'], '1m'),
             ('codex', 'Pricing card toggle', 'Which plan should be selected first?', None, ['Monthly', 'Yearly'], '3m'),
             ('opencode', 'Checkout tests', 'Finished · 12 tests added, all pass', None, ['Open diff', 'Open thread'], '4m')]
    for lg, title, q, code, acts, tm in inbox:
        rh = 112 if code else 86
        o += [logo(x + 20, yy + 12, lg), t(x + 42, yy + 24, title, FG, 13, 500), t(x + iw - 20, yy + 24, tm, DIM, 11, anchor='end'),
              t(x + 42, yy + 44, q, MUT, 12)]
        by = yy + 54
        if code:
            o += [r(x + 42, yy + 52, iw - 62, 24, SURF, 6), t(x + 52, yy + 68, code, FG, 11.5, mono=True)]
            by = yy + 82
        bx = x + 42
        for i, a in enumerate(acts):
            bw = len(a) * 7 + 22
            o.append(btn(bx, by, bw, a, 'pri' if (code and i == 1) else 'sec'))
            bx += bw + 8
        yy += rh
        o.append(r(x + 20, yy - 4, iw - 40, 1, LINE))
    # grouped list of orchestrators and their workers
    lx, lw = x + iw + 1, w - iw - 1
    cols = [(lx + 44, 'Task'), (lx + 206, 'Agent'), (lx + 324, 'Branch'), (lx + lw - 70, 'Changes'), (lx + lw - 20, 'Time')]
    for i, (cx, lbl) in enumerate(cols):
        o.append(t(cx, y + 92, lbl, DIM, 12, 500, anchor='end' if i >= 3 else 'start'))
    yy = y + 104
    for (gt, glg, gwho, gbr), rows in [(ORCH, WORKERS), (GROUP2[0], GROUP2[1])]:
        o += [r(lx, yy, lw, 1, LINE), ico(lx + 20, yy + 13, 'chev-d', DIM), logo(lx + 44, yy + 13, glg if glg != 'Claude Code · Opus' else 'claude'),
              t(lx + 66, yy + 25, gt, FG, 13, 500), t(lx + 74 + len(gt) * 7, yy + 25, 'acme-web', DIM, 11.5, mono=True),
              t(lx + lw - 20, yy + 25, f'{len(rows)} workers', DIM, 11.5, anchor='end')]
        yy += 38
        for i, (st, title, lg, who, br, step, tm, df) in enumerate(rows):
            if gt == ORCH[0] and i == 0:
                o.append(r(lx + 8, yy, lw - 16, 34, HOV, 6))
            o += [state(lx + 44, yy + 10, st), t(lx + 66, yy + 22, title, FG, 13), logo(lx + 206, yy + 11, lg, 12),
                  t(lx + 224, yy + 22, who.split(' · ')[0], MUT, 12), t(lx + 324, yy + 22, br, DIM, 11.5, mono=True),
                  diff(lx + lw - 70, yy + 22, df), t(lx + lw - 20, yy + 22, tm, DIM, 11, mono=True, anchor='end')]
            yy += 34
        yy += 8
    return ''.join(o)


# ---------- Settings > Orchestrator ----------
def settings():
    SW, SH = 980, 860
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{SW}" height="{SH+40}" viewBox="0 0 {SW} {SH+40}">',
         r(0, 0, SW, SH + 40, '#0e0e0e'), t(12, 25, 'Settings · Orchestrator (same for every option)', MUT, 12, 500)]
    y0 = 40
    o += [r(.5, y0 + .5, SW - 1, SH - 1, BG, 12, '#262626'), r(220, y0 + 1, 1, SH - 2, LINE)]
    o += [r(12.5, y0 + 12.5, 196, 32, '#181818', 10, EDGE), ico(24, y0 + 21, 'search', DIM), t(46, y0 + 33, 'Search settings', DIM, 13)]
    ny = y0 + 60
    for nm, act in [('General', 0), ('Threads', 0), ('Orchestrator', 1), ('Appearance', 0), ('Terminal', 0), ('Shortcuts', 0),
                    ('Providers', 0), ('Skills', 0), ('Advanced', 0)]:
        if act:
            o.append(r(10, ny, 200, 36, ACT, 6))
        o += [ico(22, ny + 11, 'workflow' if nm == 'Orchestrator' else 'gear', FG if act else MUT), t(46, ny + 23, nm, FG if act else MUT, 13, 500 if act else 400)]
        ny += 38
    o += [t(244, y0 + 30, 'Settings', MUT, 14), t(310, y0 + 30, '/', DIM, 14), t(326, y0 + 30, 'Orchestrator', FG, 14, 500),
          ico(SW - 36, y0 + 18, 'x', MUT), r(221, y0 + 48, SW - 222, 1, LINE)]
    cx, cw = 260, SW - 300

    def card(y, title, rows):
        o.append(t(cx, y, title, FG, 14, 600))
        y += 14
        hgt = sum(rh for *_, rh in rows)
        o.append(r(cx + .5, y + .5, cw - 1, hgt - 1, SB, 10, LINE))
        for i, (lbl, desc, ctl, rh) in enumerate(rows):
            if i:
                o.append(r(cx + 1, y, cw - 2, 1, LINE))
            o.append(t(cx + 18, y + 26, lbl, FG, 13, 500))
            for j, d in enumerate(desc):
                o.append(t(cx + 18, y + 45 + j * 17, d[0], DIM if d[1] else MUT, 11.5 if d[1] else 12, mono=d[1]))
            o.append(ctl(cx + cw - 18, y + rh / 2))
            y += rh
        return y + 30

    def toggle(on):
        return lambda xr, ym: ico(xr - 32, ym - 9, 'toggle-on' if on else 'toggle-off')

    def drop(label, lg=None, w=220):
        def f(xr, ym):
            s = r(xr - w + .5, ym - 15.5, w - 1, 31, '#181818', 10, EDGE)
            tx = xr - w + 12
            if lg:
                s += logo(tx, ym - 7, lg)
                tx += 22
            return s + t(tx, ym + 4.5, label, FG, 13) + ico(xr - 24, ym - 7, 'chev-d', MUT)
        return f

    def number(v):
        return lambda xr, ym: r(xr - 72 + .5, ym - 15.5, 71, 31, '#181818', 10, EDGE) + t(xr - 14, ym + 4.5, v, FG, 13, mono=True, anchor='end')

    def chips(xr, ym):
        s, x = '', xr
        for lg, nm, on in reversed([('claude', 'Claude Code', 1), ('codex', 'Codex', 1), ('opencode', 'OpenCode', 1), ('agy', 'Antigravity', 0)]):
            cw_ = len(nm) * 7 + 38
            x -= cw_
            s += (r(x, ym - 14, cw_, 28, HOV, 8) if on else r(x + .5, ym - 13.5, cw_ - 1, 27, 'none', 8, EDGE))
            s += logo(x + 10, ym - 7, lg) + t(x + 30, ym + 4.5, nm, FG if on else DIM, 12.5, 500)
            x -= 6
        return s

    y = y0 + 90
    y = card(y, 'Orchestrator', [
        ('Orchestrator tools', [('Chat agents can start, message, wait for and stop worker threads', 0)], toggle(True), 64),
        ('New chats start as orchestrator', [('Otherwise turn it on per chat with the composer\'s Orchestrator chip', 0)], toggle(False), 64),
        ('Orchestrator agent', [('Used when a chat starts as orchestrator', 0)], drop('Claude Code · Opus', 'claude'), 64),
        ('Workers at once', [('More are queued until one finishes', 0)], number('4'), 64),
    ])
    y = card(y, 'Workers', [
        ('Worker agents', [('Agents the orchestrator may start', 0)], chips, 64),
        ('Default worker', [('When the orchestrator doesn\'t pick one', 0)], drop('Codex · default model', 'codex'), 64),
        ('Isolation', [('Each worker gets its own branch and folder', 0), ('~/.terminalvibe/worktrees/<name>', 1)], drop('Git worktree per worker'), 80),
        ('Worker permissions', [('What a worker may do without asking', 0)], drop('Same as the orchestrator'), 64),
        ('Approvals', [('Who answers a worker\'s permission prompts', 0)], drop('Ask me'), 64),
        ('Notify when a worker needs me', [('Also when one finishes or fails', 0)], toggle(True), 64),
    ])
    o.append('</svg>')
    return ''.join(o)


if __name__ == '__main__':
    for k, tabs, main, thr, lbl in [
        ('a', [('acme-web', 'term', False), (ORCH[0], 'chat', True)], mainA, threads_tree,
         'A · Lineage: workers nested under the orchestrator in Threads, live tray on the composer'),
        ('b', [('acme-web', 'term', False), (ORCH[0], 'chat', True)], mainB, threads_flat,
         'B · Workers panel at the chat\'s right (beside Files / Diff), approvals inline'),
        ('c', [('acme-web', 'term', False), (ORCH[0], 'chat', False), ('Agents', 'workflow', True)], mainC, threads_flat,
         'C · Agents tab: inbox of what needs you + every orchestrator and its workers'),
    ]:
        with open(os.path.join(OUT, f'orch-{k}.svg'), 'w', encoding='utf-8') as fh:
            fh.write(chrome(lbl, tabs, main, thr))
    with open(os.path.join(OUT, 'orch-settings.svg'), 'w', encoding='utf-8') as fh:
        fh.write(settings())
