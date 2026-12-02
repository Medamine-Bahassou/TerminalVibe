# Orchestrator inside the model picker: 3 options. Run: python mockups/gen_orch_picker.py
import os
from gen_orchestrator import t, r, ico, logo, BG, SB, SURF, HOV, LINE, EDGE, FG, MUT, DIM, ACC, OUT

W, H = 660, 430
AGENTS = [('claude', 'Claude Code'), ('codex', 'Codex'), ('opencode', 'OpenCode'), ('agy', 'Antigravity')]
MODELS = ['Claude Opus', 'Claude Sonnet', 'Claude Haiku', 'Claude Fable']
EFF = ['Low', 'Medium', 'High', 'Extra high', 'Max']


def frame(label, body):
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W+40}" height="{H+130}" viewBox="0 0 {W+40} {H+130}">',
         r(0, 0, W + 40, H + 130, '#0e0e0e'), t(12, 25, label, MUT, 12, 500)]
    x, y = 20, 44
    o += [r(x + .5, y + .5, W - 1, H - 1, BG, 8, EDGE)]
    o.append(body(x, y))
    # composer under it: model chip only, no Orchestrator button
    cy = y + H + 10
    o += [r(x + .5, cy + .5, W - 1, 64, SB, 12, EDGE), t(x + 16, cy + 24, 'Ask anything. @ files, $ skills, / commands', DIM, 13),
          r(x + W - 210, cy + 34, 150, 24, HOV, 8), logo(x + W - 202, cy + 39, 'claude'), t(x + W - 182, cy + 51, 'Opus · High', FG, 12.5)]
    o.append('</svg>')
    return ''.join(o)


def toggle(x, y, on):
    return ico(x, y, 'toggle-on' if on else 'toggle-off')


def cols(o, x, y, top=0, agents=AGENTS, sel_agent=0):
    y += top
    o.append(r(x + 170, y, 1, H - top, LINE))
    o.append(r(x + 440, y, 1, H - top, LINE))
    yy = y + 8
    for i, (lg, nm) in enumerate(agents):
        if i == sel_agent:
            o.append(r(x + 6, yy, 158, 32, HOV, 6))
        o += [logo(x + 16, yy + 9, lg) if lg != 'orch' else ico(x + 16, yy + 9, 'workflow', FG if i == sel_agent else MUT),
              t(x + 40, yy + 21, nm, FG if i == sel_agent else MUT, 13, 500 if i == sel_agent else 400)]
        yy += 34
    o += [r(x + 180.5, y + 8.5, 250, 30, '#181818', 10, EDGE), ico(x + 190, y + 16, 'search', DIM), t(x + 212, y + 28, 'Search models', DIM, 13)]
    yy = y + 48
    for i, m in enumerate(MODELS):
        if i == 0:
            o.append(r(x + 176, yy, 258, 30, HOV, 6))
        o.append(t(x + 188, yy + 20, m, FG if i == 0 else MUT, 13))
        yy += 32
    o.append(t(x + 454, y + 26, 'Reasoning', DIM, 12, 500))
    yy = y + 36
    for i, e in enumerate(EFF):
        if e == 'High':
            o.append(r(x + 446, yy, 206, 28, HOV, 6))
        o.append(t(x + 458, yy + 19, e, FG if e == 'High' else MUT, 13))
        yy += 30
    return y


def optA(x, y):  # a switch at the foot of the reasoning column, under permissions
    o = []
    cols(o, x, y)
    fy = y + H - 92
    o += [r(x + 441, fy, W - 442, 1, LINE), t(x + 454, fy + 22, 'Permissions', DIM, 12, 500),
          t(x + 454, fy + 44, 'Accept edits', FG, 13), ico(x + W - 28, fy + 33, 'chev-d', MUT),
          r(x + 441, fy + 56, W - 442, 1, LINE), ico(x + 454, fy + 68, 'workflow', FG), t(x + 476, fy + 80, 'Orchestrator', FG, 13, 500),
          toggle(x + W - 48, fy + 64, True)]
    return ''.join(o)


def optB(x, y):  # a mode switch across the top: Chat | Orchestrator
    o = [r(x + 8.5, y + 8.5, 220, 30, 'none', 10, EDGE), r(x + 111, y + 11, 114, 25, HOV, 7),
         t(x + 60, y + 28, 'Chat', MUT, 12.5, 500, anchor='middle'), ico(x + 122, y + 16, 'workflow', FG), t(x + 142, y + 28, 'Orchestrator', FG, 12.5, 500),
         t(x + 242, y + 28, 'Splits work across worker threads', DIM, 12), r(x, y + 46, W, 1, LINE)]
    cols(o, x, y, 47)
    return ''.join(o)


def optC(x, y):  # Orchestrator as an entry of the agents column, with its own panel
    o = []
    agents = AGENTS + [('orch', 'Orchestrator')]
    o.append(r(x + 170, y, 1, H, LINE))
    yy = y + 8
    for i, (lg, nm) in enumerate(agents):
        if i == 4:
            o.append(r(x + 14, yy - 2, 142, 1, LINE)); yy += 6
            o.append(r(x + 6, yy, 158, 32, HOV, 6))
        o += [logo(x + 16, yy + 9, lg) if lg != 'orch' else ico(x + 16, yy + 9, 'workflow', FG),
              t(x + 40, yy + 21, nm, FG if i == 4 else MUT, 13, 500 if i == 4 else 400)]
        if i == 4:
            o.append(toggle(x + 124, yy + 7, True))
        yy += 34
    px = x + 186
    o += [t(px, y + 30, 'Orchestrator', FG, 14, 600), t(px, y + 50, 'This chat plans the work and runs each task in a worker thread.', MUT, 12)]
    rows = [('Runs on', 'claude', 'Claude Code · Opus'), ('Default worker', 'codex', 'Codex · default model'), ('Workers at once', None, '4'), ('Isolation', None, 'Git worktree per worker')]
    yy = y + 72
    for lbl, lg, val in rows:
        o += [r(px, yy, W - 206, 1, LINE), t(px, yy + 30, lbl, FG, 13, 500)]
        bw = 200 if len(val) > 2 else 56
        o += [r(x + W - 20 - bw + .5, yy + 10.5, bw - 1, 31, '#181818', 10, EDGE)]
        tx = x + W - 20 - bw + 12
        if lg:
            o.append(logo(tx, yy + 19, lg)); tx += 22
        o.append(t(tx, yy + 31, val, FG, 13, mono=val == '4'))
        yy += 52
    o.append(t(px, yy + 26, 'More in Settings › Orchestrator', DIM, 12))
    return ''.join(o)


for k, f, l in [('a', optA, 'A · A switch under Permissions, at the foot of the reasoning column'),
                ('b', optB, 'B · Mode switch across the picker\'s top: Chat | Orchestrator'),
                ('c', optC, 'C · Orchestrator as an entry under the agents, with its own panel')]:
    with open(os.path.join(OUT, f'orch-picker-{k}.svg'), 'w', encoding='utf-8') as fh:
        fh.write(frame(l, f))
