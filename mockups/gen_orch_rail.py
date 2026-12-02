# Orchestrator as an entry at the foot of the model picker's agent rail (user's annotated screenshot). No switches.
import os
from gen_orchestrator import t, r, ico, logo, BG, HOV, LINE, EDGE, FG, MUT, DIM, ACC, OUT

W, H = 700, 450
YEL = '#e5b54a'
RAIL = ['star', 'claude', 'codex', 'agy', 'opencode']


def star(x, y, c):
    return f'<path d="M{x+7} {y+1}l1.8 4 4.2.4-3.2 2.9 1 4.2-3.8-2.3-3.8 2.3 1-4.2-3.2-2.9 4.2-.4z" fill="{c}"/>'


def picker(label, sel, main, side):
    o = [f'<svg xmlns="http://www.w3.org/2000/svg" width="{W+40}" height="{H+64}" viewBox="0 0 {W+40} {H+64}">',
         r(0, 0, W + 40, H + 64, '#0e0e0e'), t(12, 25, label, MUT, 12, 500)]
    x, y = 20, 44
    o += [r(x + .5, y + .5, W - 1, H - 1, BG, 8, EDGE), r(x + 62, y, 1, H, LINE), r(x + 460, y, 1, H, LINE)]
    for i, k in enumerate(RAIL):
        yy = y + 12 if i == 0 else y + 64 + (i - 1) * 40
        if sel == k:
            o += [r(x + 11, yy, 40, 40, HOV, 8), r(x + 60, yy + 8, 2, 24, ACC, 1)]
        o.append(star(x + 24, yy + 13, FG if sel == 'star' else MUT) if k == 'star' else logo(x + 23, yy + 13, k))
    oy = y + H - 64  # the Orchestrator entry at the rail's foot
    if sel in ('orch', 'orch-on'):
        o.append(r(x + 11, oy, 40, 40, HOV, 8))
    if sel == 'orch':
        o.append(r(x + 60, oy + 8, 2, 24, ACC, 1))
    o.append(ico(x + 24, oy + 13, 'workflow', FG if sel in ('orch', 'orch-on') else MUT))
    o.append(main(x + 63, y))
    o.append(side(x + 461, y))
    o.append('</svg>')
    return ''.join(o)


def models(x, y):
    o = [ico(x + 22, y + 22, 'search', MUT), t(x + 50, y + 34, 'Search models…', MUT, 14), r(x + 10, y + 54, 386, 1, LINE)]
    for i, (lg, nm) in enumerate([('claude', 'Claude Opus'), ('claude', 'Claude Sonnet'), ('claude', 'Claude Haiku'), ('codex', 'GPT-5.6-Luna'), ('opencode', 'Hy4 flash Free · OpenCode')]):
        yy = y + 64 + i * 45
        if i == 0:
            o.append(r(x + 10, yy, 376, 40, HOV, 8))
        o += [logo(x + 22, yy + 13, lg), t(x + 56, yy + 26, nm, FG, 14, 500 if i == 0 else 400), star(x + 278, yy + 13, YEL),
              r(x + 310.5, yy + 10.5, 64, 19, 'none', 4, EDGE), t(x + 342, yy + 24, f'Ctrl+{i+1}', MUT, 11, mono=True, anchor='middle')]
    return ''.join(o)


def efforts(x, y):
    o = [t(x + 22, y + 34, 'Reasoning', MUT, 13), t(x + 214, y + 34, 'Opus', DIM, 13, anchor='end')]
    for i, e in enumerate(['Low', 'Medium', 'High', 'Extra High', 'Max']):
        yy = y + 64 + i * 45
        if e == 'Medium':
            o += [r(x + 10, yy, 216, 40, HOV, 8), t(x + 176, yy + 25, 'Default', MUT, 12, anchor='end')]
        o.append(t(x + 22, yy + 25, e, FG if e == 'Medium' else MUT, 14, 500 if e == 'Medium' else 400))
    return ''.join(o)


# A: a tab. Its middle column picks the mode as two rows; its side shows what workers use.
def mainA(x, y):
    o = [t(x + 22, y + 34, 'Orchestrator', FG, 14, 600), t(x + 22, y + 54, 'Plans the work and runs each task in a worker thread.', MUT, 12), r(x + 10, y + 70, 386, 1, LINE)]
    for i, (ic, nm, sub) in enumerate([('chat', 'Single agent', 'This chat does the work itself'), ('workflow', 'Orchestrate this chat', 'Start workers, follow them, review their branches')]):
        yy = y + 82 + i * 56
        if i == 1:
            o.append(r(x + 10, yy, 376, 50, HOV, 8))
        o += [ico(x + 22, yy + 11, ic, FG if i == 1 else MUT), t(x + 48, yy + 22, nm, FG if i == 1 else MUT, 14, 500 if i == 1 else 400), t(x + 48, yy + 40, sub, DIM, 12)]
    return ''.join(o)


def sideA(x, y):
    o = [t(x + 22, y + 34, 'Workers', MUT, 13)]
    for i, (lg, nm) in enumerate([('codex', 'Codex'), ('claude', 'Claude Code'), ('opencode', 'OpenCode')]):
        yy = y + 52 + i * 36
        o += [logo(x + 22, yy + 9, lg), t(x + 46, yy + 21, nm, FG, 13)]
    o += [r(x + 10, y + 168, 216, 1, LINE), t(x + 22, y + 194, 'At once', MUT, 13), t(x + 214, y + 194, '4', FG, 13, mono=True, anchor='end'),
          t(x + 22, y + 222, 'Isolation', MUT, 13), t(x + 214, y + 222, 'Worktrees', FG, 13, anchor='end'),
          t(x + 22, y + 270, 'Settings › Orchestrator', MUT, 12)]
    return ''.join(o)


# B: a tab of worker models. Pick the default worker like a model; a primary button starts orchestrating.
def mainB(x, y):
    o = [t(x + 22, y + 34, 'Default worker', FG, 14, 600), r(x + 236, y + 16, 150, 28, ACC, 8), ico(x + 246, y + 23, 'workflow', '#0d1017'),
         t(x + 268, y + 35, 'Orchestrate chat', '#0d1017', 12.5, 500), r(x + 10, y + 54, 386, 1, LINE)]
    for i, (lg, nm) in enumerate([('codex', 'GPT-5.6-Luna'), ('claude', 'Claude Sonnet'), ('claude', 'Claude Haiku'), ('opencode', 'Hy4 flash Free · OpenCode'), ('agy', 'Gemini · Antigravity')]):
        yy = y + 64 + i * 45
        if i == 0:
            o.append(r(x + 10, yy, 376, 40, HOV, 8))
        o += [logo(x + 22, yy + 13, lg), t(x + 56, yy + 26, nm, FG, 14, 500 if i == 0 else 400)]
    return ''.join(o)


def sideB(x, y):
    o = [t(x + 22, y + 34, 'Workers at once', MUT, 13)]
    for i, n in enumerate(['2', '3', '4', '6', '8']):
        yy = y + 64 + i * 45
        if n == '4':
            o += [r(x + 10, yy, 216, 40, HOV, 8), t(x + 176, yy + 25, 'Default', MUT, 12, anchor='end')]
        o.append(t(x + 22, yy + 25, n, FG if n == '4' else MUT, 14, 500 if n == '4' else 400))
    return ''.join(o)


# C: a plain on/off button. The models stay; when on, its icon sits on a tile and a quiet line names the mode.
def mainC(x, y):
    o = [models(x, y)]
    o += [r(x + 10, y + H - 46, 386, 1, LINE), ico(x + 22, y + H - 30, 'workflow', FG), t(x + 44, y + H - 18, 'Orchestrator on', FG, 12.5, 500),
          t(x + 152, y + H - 18, '· workers on Codex, up to 4', DIM, 12.5)]
    return ''.join(o)


for k, sel, main, side, l in [
        ('a', 'orch', mainA, sideA, 'A · A tab: pick "Single agent" or "Orchestrate this chat"; the side lists what workers use'),
        ('b', 'orch', mainB, sideB, 'B · A tab of worker models: pick the default worker like a model; a button turns it on'),
        ('c', 'orch-on', mainC, efforts, 'C · An on/off button: on = icon on a tile; a quiet line under the models names it')]:
    with open(os.path.join(OUT, f'orch-rail-{k}.svg'), 'w', encoding='utf-8') as fh:
        fh.write(picker(l, sel, main, side))
