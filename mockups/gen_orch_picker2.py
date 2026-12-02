# Round 2: more placements for the Orchestrator switch inside the model picker.
import os
from gen_orchestrator import t, r, ico, logo, BG, SB, HOV, LINE, EDGE, FG, MUT, DIM, ACC, OUT
from gen_orch_picker import frame, cols, toggle, W, H, AGENTS, MODELS, EFF


def optD(x, y):  # pinned at the bottom of the agents column
    o = []
    cols(o, x, y)
    fy = y + H - 48
    o += [r(x + 1, fy, 169, 1, LINE), ico(x + 16, fy + 17, 'workflow', FG), t(x + 38, fy + 29, 'Orchestrator', FG, 13, 500), toggle(x + 130, fy + 15, True)]
    return ''.join(o)


def optE(x, y):  # an option row under the model list, with a one-line explanation (like a Fast mode row)
    o = []
    cols(o, x, y)
    fy = y + H - 70
    o += [r(x + 171, fy, 269, 1, LINE), ico(x + 188, fy + 14, 'workflow', FG), t(x + 210, fy + 26, 'Orchestrator', FG, 13, 500),
          t(x + 210, fy + 45, 'Plan, then run tasks in worker threads', DIM, 11.5), toggle(x + 398, fy + 18, True)]
    return ''.join(o)


def optF(x, y):  # a header row naming the pick, a pill toggle at its right
    o = [logo(x + 14, y + 15, 'claude'), t(x + 36, y + 27, 'Claude Opus', FG, 13, 500), t(x + 122, y + 27, '· High · Accept edits', DIM, 12.5),
         r(x + W - 140, y + 9, 128, 28, HOV, 14), ico(x + W - 130, y + 16, 'workflow', FG), t(x + W - 110, y + 28, 'Orchestrator', FG, 12.5, 500),
         r(x, y + 45, W, 1, LINE)]
    cols(o, x, y, 46)
    return ''.join(o)


def optG(x, y):  # a "Mode" section above Reasoning: two selectable rows
    o = []
    y0 = y
    o.append(r(x + 170, y, 1, H, LINE)); o.append(r(x + 440, y, 1, H, LINE))
    yy = y + 8
    for i, (lg, nm) in enumerate(AGENTS):
        if i == 0: o.append(r(x + 6, yy, 158, 32, HOV, 6))
        o += [logo(x + 16, yy + 9, lg), t(x + 40, yy + 21, nm, FG if i == 0 else MUT, 13, 500 if i == 0 else 400)]
        yy += 34
    o += [r(x + 180.5, y + 8.5, 250, 30, '#181818', 10, EDGE), ico(x + 190, y + 16, 'search', DIM), t(x + 212, y + 28, 'Search models', DIM, 13)]
    yy = y + 48
    for i, m in enumerate(MODELS):
        if i == 0: o.append(r(x + 176, yy, 258, 30, HOV, 6))
        o.append(t(x + 188, yy + 20, m, FG if i == 0 else MUT, 13)); yy += 32
    o.append(t(x + 454, y + 26, 'Mode', DIM, 12, 500))
    yy = y + 36
    for i, (ic, nm) in enumerate([('chat', 'Single agent'), ('workflow', 'Orchestrator')]):
        if i == 1: o.append(r(x + 446, yy, 206, 28, HOV, 6))
        o += [ico(x + 456, yy + 7, ic, FG if i == 1 else MUT), t(x + 478, yy + 19, nm, FG if i == 1 else MUT, 13)]
        yy += 30
    o += [r(x + 441, yy + 6, W - 442, 1, LINE), t(x + 454, yy + 30, 'Reasoning', DIM, 12, 500)]
    yy += 40
    for e in EFF:
        if e == 'High': o.append(r(x + 446, yy, 206, 28, HOV, 6))
        o.append(t(x + 458, yy + 19, e, FG if e == 'High' else MUT, 13)); yy += 30
    return ''.join(o)


for k, f, l in [('d', optD, 'D · Pinned at the bottom of the agents column'),
                ('e', optE, 'E · An option row under the models, with a one-line hint'),
                ('f', optF, 'F · Header row naming the pick, Orchestrator pill at its right'),
                ('g', optG, 'G · A Mode section above Reasoning: Single agent / Orchestrator')]:
    with open(os.path.join(OUT, f'orch-picker-{k}.svg'), 'w', encoding='utf-8') as fh:
        fh.write(frame(l, f))
