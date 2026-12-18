# Browser-Use Canvas Audit — Excalidraw Drawing Session

Evidence-based bug report + enhancement spec for the embedded browser tools
(`browser_navigate`, `browser_read`, `browser_act`, `browser_screenshot`,
`browser_evaluate`). Scope: the session that opened excalidraw.com in a
630×546 CSS viewport, cleared an old scribble, drew a house + car, restyled to a
modern palette, and hit the 12 failure classes catalogued below.
**No code fixes are included** — this document is the audit deliverable.

Method: session evidence (coordinates, element counts, error strings) cross-checked
against the current working tree (`browser-act.js`, `browser-snapshot.js`,
`electron/browser-input.js`, `electron/draw-path.js`, `electron/main.js`,
`electron/delegate-mcp.js`, `app.js` agent handler, all cited by `path:line`).
Working-tree mitigations added before/during the session (stroke compiler,
screenshot retry + metadata, SKILL drawing guidance) are credited where present
and their remaining gaps called out. Verified by running
`scripts/test-draw-path.js` (PASS) and a direct `compileStroke` probe (§4).

Headline finding: most failures are **not Excalidraw bugs and not really
TerminalVibe dispatch bugs** — the trusted-input dispatch is accurate. They are
**verification gaps**: TerminalVibe reports "dispatched" as "acted", gives the
agent no scale/occlusion/selection truth to plan against, and offers no
in-batch checkpoint. The agent then guesses pixels, trusts the false success,
and discovers damage late. Fixes below are therefore generic mechanisms
(hit-echo, no-effect detection, probes, checkpoints), not Excalidraw-specific code.

## Implementation status

P0 implemented (see git diff): hit echo + honest `acted`/`dispatched` on the
fast-native path via a guest `hitTest` phase (`browser-act.js`, `app.js`
`runFastNativeRun`), `coords:{viewport,image,scale,zoom,dpr?,rect?}` on
screenshots with full-viewport semantics under clips (`electron/main.js`),
`viewport.dpr` on reads, `{x,y}` documented as CSS px in the MCP schema,
degraded `screenshotError`/`readError` feedback that preserves act results,
and per-step `probe`/`checkpoint` with no-effect batch abort (`app.js`
`executeStepWithFeedback`, schema in `electron/delegate-mcp.js`).
Regression coverage: `scripts/test-browser-act.js` (probe-changed, probe
no-effect + batch abort, checkpoint degradation, fast-path hit echo,
out-of-viewport, inline-screenshot degradation) and
`scripts/test-browser-hard.js` (capture coords contract, clipped and
unclipped). Both PASS on Windows Electron.

P1/P2 also implemented: size-scaled closure snap (`snappedClosed` reported,
tiny open strokes no longer fold — `electron/draw-path.js` + twin, unit-tested
in `test-draw-path.js`); compiled-stroke echo (`stroke:{count,spacing,
simplified,snappedClosed,durationMs}`, `emittedPoints` only with
`verbose:true`) on native + DOM paths; hit stack + `occludedBy` in hitTest;
pane-persistent `viewportChanged` tripwire on act results (seeded by reads);
DOM-fallback shifted-key glyphs (`Shift+1` → `key:"!"`, `Shift+a` → `"A"`);
destructive Delete/Backspace presses require a same-step `probe`;
screenshot capture retries a timeout once at half budget/reduced size with
30/150/450ms UnknownViz backoff; SKILL canvas rules completed (keyboard-first
tools, panel occlusion/`hit`, style-before-draw, line Enter-to-finish,
select-all+drag pan). Full `test-browser-act` PASS (exit 0) on Windows
Electron, incl. its native tail (load-race + hidden-window coalescing in the
test harness were fixed/asserted via the stroke echo).

Action-path hardening (probed against a real guest, all three dispatch paths):
native + DOM `mouseUp` now moves to the release point (button held) before
lifting; DOM element-target clicks/drag-starts dispatch to the physical
topmost element instead of through covering overlays; DOM right-button
`contextmenu` fires after mouseup (click, drag, split up) matching native
Windows order; compiled drags use per-step ≥16ms pacing with no deadline
catch-up bursts (short native right-drags previously coalesced to
down/up only) plus a hover dwell before pointerdown; `click` gained `holdMs`
long-press dwell on all paths; input flush before DOM reads/probes raised
6ms→25ms. Regression coverage in `test-browser-act.js` (DOM + native
sections): covered-click physicality, contextmenu ordering, split-mouseUp
move-first, DOM/native `holdMs`, native right-drag held-move delivery.

Cursor motion + Skydive-style primitives: the agent cursor is now driven by
ONE rAF spring integrator (critically-damped, ≤8ms substeps, timer fallback
when rAF is paused in hidden windows) shared by glides, Catmull-Rom waypoint
drags, live-streamed events and follow targets; the trail is drawn once per
frame from rendered positions (previously: 55–125ms ease-out teleports,
per-event trail rebuilds, per-poll CSS-transition restarts). `browser_act`
also accepts compact HID primitives — `actions[]` (alias of `steps[]`),
`left_click/right_click/middle_click/double_click/mouse_move/key/hotkey/done`
aliases, `keys[]` hotkey arrays, and top-level `{x,y}` targets — translated
to canonical actions at validation; contiguous primitives still coalesce into
one main-process IPC batch (the desktop-client-as-translator pattern).
Covered by sampled-glide assertions in `test-browser-act.js` (settle +
monotonic intermediate positions) and alias asserts in
`test-delegate-mcp.js` / `test-browser-act.js`.

Multi-tab panel browser + agent lock: right-panel browser pages carry stable
tab ids (`wt<n>`, assigned in `openChatBrowserPanel`); `list` exposes
`panelBrowser:{url,tabId,tabs[]}`; `navigate` accepts `tabId` (targets +
activates that tab) and `newTab:true` (opens a fresh tab, returns its id);
`read/act/evaluate/screenshot` accept `tabId`; page popups (`new-window`)
open as new panel tabs. While an act executes, an accent inset border frames
the working area and a plain-text "Agent is using this browser" status
(top-left, no pill container, hover-gated over the tab/working area) plus a
**Take control** button show over the working area WITHOUT blocking it
(pointer-events:none except the button, normal cursor, guest never blurred):
the user can keep interacting cooperatively while the agent works, and only
exclusive pauses are switched. Clicking Take control releases held inputs,
latches `host._tvTakeover`, and swaps to a plain "You have control" text
(**Hand back to agent** clears the latch); acts refuse while latched (entry +
mid-batch checks). Styling lives in
`workspace.css` (`.browser-agent-lock*`), logic in `attachAgentCursor`.
Covered in `test-browser-act.js` (tab routing/activation, unknown-tab
rejection, newTab, takeover refusal, lock show/takeover/hand-back) and
`test-delegate-mcp.js` (schema props).

## Summary

| # | Issue | Severity | Status in current tree |
|---|-------|----------|------------------------|
| 1 | Coordinate-system confusion (no scale/DPR in read or image) | blocker | Partial — screenshot meta exists, scale still implicit; clipped `viewport` is wrong |
| 2 | Silent no-ops / false `acted:true` | blocker | **Present** — fast-native path returns `acted:true` unconditionally |
| 3 | Panel occlusion invisible to the agent | major | **Present** — no hit-stack/occlusion reporting anywhere |
| 4 | Canvas drag semantics (truncation, folds, merged strokes) | blocker | Partial — compiler helps; closure-snap folds tiny open strokes (probed) |
| 5 | 13–29-step batches with no checkpoints | major | **Present** — schema/API encourage max-size batches, feedback only at end |
| 6 | Selection hit-testing on canvas (border vs interior, overlaps) | major | **Present** — topmost-element only; no stack, no scene identity |
| 7 | Destructive misclicks delete wrong element | blocker | **Present** — Delete/Backspace have zero confirmation machinery |
| 8 | Zoom/pan/stale coordinates; Shift+1 dead | major | Partial — guest-zoom cache exists for cursor; page-canvas zoom invisible; DOM-fallback Shift+digit wrong |
| 9 | Screenshot timeouts blind the agent | major | Partial — UnknownViz retry added; timeout not retried; inline failure destroys act results |
| 10 | No canvas scene API → localStorage hacking + races | blocker | **Present** — generic `evaluate` only; no probe/diff pattern, no guidance |
| 11 | Style inheritance surprises; custom colors unreachable | minor–major | App behaviour; no effective-style echo or guidance |
| 12 | Agent bad techniques (see §12) | major | Partially in SKILL.md; the load-bearing rules are missing |

---

## 1. [blocker] Coordinate-system confusion

- **Reproduction:** Agent estimates click points from screenshot pixels, converts
  image→CSS with an assumed 1.25 factor. Swatches hit at y=206 (actual rect
  y=174); spoiler floats off the car; mailbox lands on the cabin; roof-line
  clicks hit the chimney. Viewport CSS was 630×546, screenshots 788×683
  (scale 1.2508×1.2509 — the factor itself was right; the *estimates* were off
  by 30–80px because nothing gave the agent ground truth to plan from).
- **Expected:** Every read/screenshot states viewport CSS size, image size, and
  the CSS→image scale. Act `{x,y}` documented as CSS px and validated.
- **Actual:** `browser_read` returns `viewport:{w,h}` only
  (`browser-snapshot.js:173`, from `innerWidth/Height` at `:17`) — no DPR, no
  zoom, no scale. Screenshot returns `width/height/viewport/zoom`
  (`electron/main.js:2527-2534`) but **no scale field and no echo of the clip
  rect**, and under a clip its `viewport` is the *clip* size, not the viewport
  (`orig` is the cropped image, `main.js:2523,2531`). The `{x,y}` target schema
  never says "CSS px" (`electron/delegate-mcp.js:414-423`); only SKILL prose
  does (`skills/.../SKILL.md:340`). Coordinates are never validated: pure-point
  actions take the fast-native path (`app.js:30202,30441`) which skips the guest
  `prepare` phase entirely, and `electron/browser-input.js:159-167` (`pt`)
  scales by Electron zoom without clamping or warning.
- **Evidence:** session numbers above; `grep devicePixelRatio` over all browser
  code: no hits. Scale is only derivable by dividing two numbers in a separate
  JSON text block from the image the model actually looks at.
- **Root cause:** Metadata was bolted onto screenshots for the *host* (cursor
  math, `app.js:30179-30185`), never designed as the agent's coordinate contract.
- **Fix:** Screenshot/read/act results carry a single `coords` object:
  `{viewport:{w,h} (CSS), image:{w,h}, scale (image px per CSS px), zoom,
  dpr, rect? (echoed clip)}`. Document `{x,y}` = CSS px in the schema; reject or
  warn (`outOfViewport:true`) on out-of-range points in both paths.
- **Regression test:** S3/S8 in the test plan — clipped and resized screenshots
  must satisfy `scale ≈ image.w / css.w` and `viewport` must stay the full
  viewport under a clip.

## 2. [blocker] Silent no-ops / false `acted:true`

- **Reproduction:** First roof line, ground line (3 attempts), shapes starting
  x<210, tiny bird arcs, several swatch clicks, spoiler clicks — all returned
  `ok:true / acted:true` while doing nothing. Discovered only via screenshots
  or localStorage dumps.
- **Expected:** `acted` means the page demonstrably responded; otherwise an
  explicit no-effect signal.
- **Actual:** `acted` means "events were dispatched":
  - Fast-native (the common Electron path for pure points/drags):
    `app.js:30325-30334` returns `{acted:true, trusted:true}` for every step
    that doesn't throw; `electron/browser-input.js` drag returns
    `{ok:true,x,y,button}` (`:486`), click likewise (`:409`) — dispatch receipts.
  - Native `prepare` path: `app.js:30556` returns `acted:true` after
    `runNative` resolves; even thrown errors during click/dblclick/drag/press
    are converted to `acted:true` ("page navigated") at `app.js:30448`,
    `:30543`, `:30579`, `:30597`.
  - DOM fallback: `browser-act.js:1148` (click), `:1252` (drag) return
    `acted:true` immediately after `dispatchEvent`, with no state read-back.
  - Batch abort keys off this flag (`app.js:30691`), so it never fires.
  - The honest pattern already exists for forms: `select`/`check` echo changed
    state, `type` echoes `valueLength`, `wheel` echoes `prevented`+scroll
    (`browser-act.js:1276-1378`, surfaced at `app.js:30617-30623`) — but nothing
    equivalent exists for mouse actions on canvas.
- **Root cause:** The result contract was designed around "did the IPC/event
  succeed", and the fast path (added for speed, `app.js:30199-30212`) removed
  even the guest round-trip that could have observed an effect.
- **Fix:** (a) Rename semantics: `dispatched:true` always; `acted:true` only
  with evidence. (b) For point targets, do one cheap guest query before/after
  (the `prepare` phase already computes hit tag/label,
  `browser-act.js:978-994`): return `hit:{tag,label,rect}` and an
  `occludedBy` when the topmost element differs from the intended canvas.
  (c) Optional per-step `probe` expression (§10) whose before/after diff is
  returned as `effect:{changed,summary}`; `acted:false, reason:"no-effect"`
  when an expected probe/diff is unchanged. (d) Batch aborts on no-effect
  unless `optional:true`.
- **Regression test:** S9 — click where the fixture records no handler ⇒
  `acted:false`/no-effect, batch stops at that index.

## 3. [major] Panel occlusion blocks the canvas invisibly

- **Reproduction:** Selecting any shape opens Excalidraw's ~210px left style
  panel; every drag starting x<210 silently fails (panel intercepts the
  pointer); Escape closes the panel but also switches tools.
- **Expected:** `browser_read`/act warn when a target point is covered, naming
  the covering element.
- **Actual:** Snapshot lists controls with rects (`browser-snapshot.js:98,121-126`)
  — the panel's buttons are in there — but nothing computes occlusion: no
  `elementsFromPoint` stack, no "covered" flag, and non-interactive overlay
  divs aren't in `CONTROL_SEL` at all. The DOM path half-knows: `prepare`
  resolves `aimEl` via `deepElementFromPoint` (`browser-act.js:928`) but for
  point targets returns only tag/label of the *resolved* element, never warns
  "you aimed at the canvas, you hit a panel". The fast-native path doesn't even
  ask the guest.
- **Root cause:** Hit-testing exists for dispatch (`browser-act.js:153-162` topmost
  only) but was never surfaced as planning information.
- **Fix:** `prepare`/read return the hit stack at each point target:
  `hitStack:[{tag,label,rect}…]` (topmost 3–4), plus `occludedBy` when the
  stack top is not the element under the intended canvas ref. Snapshot gains an
  `overlays` list (visible, pointer-events:auto elements above canvases) —
  or, cheaper, `read` with a `points:[{x,y}]` option returning stacks.
- **Regression test:** S7 — fixture with a 210px overlay panel; point drag
  starting inside it ⇒ result names the panel, `acted:false`, batch aborts.

## 4. [blocker] Canvas drag semantics

- **Reproduction:** Endpoint-only drags sometimes no-op or truncate (ground
  line stopping at the house edge); h=1px lane dash collapses; tiny bird arcs
  vanish; first drag after a tool switch ignored; one batch merged separate
  strokes into a single sun-to-ground scribble (line-tool continuation);
  duplicate identical roof lines created.
- **Expected:** The stroke the agent specified is the stroke the app receives;
  the result echoes what was actually emitted; finish-stroke is explicit.
- **Actual (current tree):** The stroke compiler (`electron/draw-path.js:92-135`,
  twin in `browser-act.js:16-96`) now densifies endpoints-only drags
  (RDP ε=1.5, resample 4–6.5px, ~8ms/move pacing) — a real mitigation, verified
  `scripts/test-draw-path.js` PASS. Remaining defects, probed directly against
  `compileStroke`:
  - **Closure-snap folds open strokes.** Any ≥4-point stroke whose endpoints
    are ≤12px apart has its last point rewritten to the first
    (`draw-path.js:117-119`, no opt-out). Probe: a 10px bird arc
    `[(300,200),(303,196),(306,195),(308,198)]` compiles to a path that rises
    and then **retracts to (300,200)** — endpoint (308,198) deleted, arc
    folded. An open 11px-wide "U" is silently closed diagonally. This is
    exactly the "tiny arcs vanish/change shape" symptom for the smallest arcs.
  - **Sub-4px features quantised.** Points <0.75px apart dropped (`:112`),
    RDP straightens deviations ≤1.5px, resample spacing ≥4px (`:122-124`):
    shallow arcs (sagitta <1.5px) and 1px features lose their shape before
    dispatch. (Probe: h=1 lane dash and thin rects compile *faithfully* —
    so the session's h=1 collapse was app-side (Excalidraw shape-tool minimum
    size), not compiler-side; only closure-snap/RDP touch geometry.)
  - **Compiled stroke is discarded.** Compiler returns
    `{points,spacing,simplified,durationMs}` (`draw-path.js:134`);
    `browser-input.js:486` returns only `{ok,x,y}`; the fast app result echoes
    input `dragFrom/dragTo` only (`app.js:30330-30333`); the DOM path does
    return compiled `points` (`browser-act.js:1252`) but `app.js:30621` drops
    them. The agent can never verify what was emitted.
  - **No finish-stroke concept.** `drag` always ends in mouseUp
    (`browser-input.js:478`). For pen/rect that's "finish"; for Excalidraw's
    line tool, mouseUp does *not* finish the polyline (Enter/double-click
    does) — hence merged scribbles. TerminalVibe cannot know per-tool
    semantics generically; nothing in results/docs says so.
  - Explicit `segments`/`durationMs` silently opts out of compilation into
    legacy 1-move-per-leg (`browser-input.js:422`, `browser-act.js:1180`) —
    the sparse-drag pan and truncated strokes of the session are this path.
- **Root cause:** Compiler tuned for house-scale corners (its test fixture),
  with closure-snap assumed benign; result path never wired to echo output;
  drag modelled as generic mouse gesture, not "stroke with a lifecycle".
- **Fix:** (a) Closure-snap only on explicit `closeStroke:true`, or scale the
  snap radius to path size (e.g. ≤2% of path length, max 12px) and report
  `snappedClosed:true` when applied. (b) Always echo
  `stroke:{points:(count),spacing,simplifiedCount,durationMs,closedSnapped}`
  (full points under `verbose`). (c) Document per-tool finish semantics in
  SKILL (Excalidraw: pen/rect = mouseUp; line = Enter to finish, Escape
  cancels — compose `press Enter` as the next batch step), and first-drag-after-
  tool-switch: send a `move` (hover) first or a 1px priming move — hypothesis:
  Excalidraw consumes the first pointerdown after toolbar activation for
  focus/panel render. (d) Warn in schema when `segments` is passed with
  `points[]` (legacy interpolation).
- **Regression test:** S2 — tiny arc endpoints preserved verbatim, no fold;
  S1 — endpoints-only rect compiles with exact corners echoed.

## 5. [major] Batching anti-pattern (tool-enabled)

- **Reproduction:** Batches of 13–29 steps (whole roof, all windows) with no
  intermediate verification; one bad line merged a whole batch; failures
  localised only by final screenshot/localStorage dump.
- **Expected:** Verifiable batches — checkpoints inside a batch, per-step
  results with element identity, abort-on-no-effect.
- **Actual:** Schema allows 100 steps (`delegate-mcp.js:521`) and SKILL
  *encourages* batching (`SKILL.md:342`). Per-step compact results exist
  (`app.js:30627-30642`) but feedback (`read`/`screenshot`) is only collected
  after the **entire** batch (`app.js:30698-30703`; single-step at `:30648-30655`).
  `STEP_SCHEMA` (`delegate-mcp.js:443-478`) has no checkpoint/read/screenshot/
  probe field. Abort condition is `!acted` (`app.js:30691`) which §2 shows
  never fires. A merged-line-tool accident therefore poisons every following
  step in the same call.
- **Fix:** Step-level `checkpoint:{read|screenshot|probe}` and `expect`
  (probe predicate) in `STEP_SCHEMA`; execute checkpoints inline, abort batch
  on failed expect/no-effect, return checkpoint payloads per step (size-capped).
  Cap packed results sensibly: keep `verbose` for full echoes.
- **Regression test:** S6/S9 — batch with checkpoint after stroke 2: stroke 3
  corrupts geometry ⇒ batch aborts at 3 with checkpoint evidence attached.

## 6. [major] Selection hit-testing on canvas

- **Reproduction:** Clicking inside a transparent-filled shape selects nothing
  (must hit the border); border clicks near overlaps select the chimney
  instead of the roof line. Reliable path found late: ref/label clicks
  (`target:{label:"#ffec99"}`) for panel controls.
- **Expected:** First-class targeting for canvas scenes: query/select by scene
  identity, or at minimum "what is under this point, in what order".
- **Actual:** Targeting is DOM-only (`browser-act.js:779-820`:
  ref/selector/role/text/label/{x,y}). Canvas shapes have no DOM nodes; the
  snapshot's single canvas entry (`browser-snapshot.js:98,102`, ≥20px, cap 100
  controls) gives a ref whose click = canvas centre (`measure`,
  `browser-act.js:241-261`) — useful only with manual `offset` arithmetic.
  `deepElementFromPoint` returns topmost only (`:153-162`). Border-vs-interior
  is app hit logic TerminalVibe dispatches faithfully — but with no stack and
  no scene query, the agent is guessing inside an opaque canvas.
- **Fix:** Expose the hit stack (§3) for point targets; document the
  canvas-ref + `offset` pattern; the real scene-identity fix is the probe
  pattern (§10) — e.g. an Excalidraw recipe evaluating
  `document.querySelector('canvas')` scene state via the app's own API.
  TerminalVibe should ship such recipes in SKILL, not Excalidraw code.
- **Regression test:** S3 — overlapping fixture shapes: point at overlap ⇒
  stack lists both candidates in z-order; label-targeted swatch click selects
  the swatch, not the canvas behind it.

## 7. [blocker] Destructive misclicks delete the wrong element

- **Reproduction:** Delete clicks at estimated coordinates deleted the car's
  front cabin rectangle and a window-shine stroke (element count 85→78).
  Deletion happened immediately after a blind click, no selection check.
- **Expected:** Destructive actions confirm what will be destroyed (type,
  bounds, fill); undo one call away with readable state.
- **Actual:** `press Delete/Backspace` is an ordinary key op:
  `electron/browser-input.js:555-565` sends it; `app.js` returns `acted:true`.
  No `confirm`-style field exists in `STEP_SCHEMA`; no selection echo for
  canvas pages (DOM selection isn't visible to snapshot — `focused` only,
  `browser-snapshot.js:146-161`). Precedent for guards exists (password-field
  refusals, `app.js:30467-30473`) but nothing for destructive keys. Undo =
  blind `Ctrl+Z` press; its effect is equally unverifiable (§2).
- **Fix:** Generic `confirm:{probe|expect}` on any step (§5) — for deletes the
  recipe is: click → probe/screenshot checkpoint → `press Delete` →
  probe count check. Optionally, a `destructive:true` hint on
  Delete/Backspace steps that requires the batch to contain a preceding
  checkpoint. SKILL: never Delete blind; verify selection first; Ctrl+Z +
  re-probe after any accidental delete.
- **Regression test:** S4 — delete step with `expect` probe naming a different
  selection ⇒ step refused, batch aborts, element count unchanged.

## 8. [major] Zoom / pan / stale coordinates; Shift+1 dead

- **Reproduction:** `Shift+1` (Excalidraw zoom-to-fit) via `press` did nothing;
  zoom menu had to be clicked. After reloads and page-zoom changes
  (89%→67%→64%), previously valid coordinates silently missed. Workable
  transform (`screen=(scene+scroll)×zoom`) had to be reverse-engineered from
  localStorage.
- **Expected:** Read/act expose the effective transform or warn when it changed
  since the last action.
- **Actual:** TerminalVibe tracks **guest** zoom for its own cursor cache —
  invalidated on change (`app.js:30304-30305,30515-30517`) and applied in
  `pt()` (`browser-input.js:152-167`) — but that state is never returned to the
  agent (fast-path results carry url/title only), and it is *not* the page's
  internal canvas zoom (Excalidraw 89→64%), which is invisible generically.
  `read.scroll` is window scroll (`browser-snapshot.js:174`), not canvas pan.
  Shift+1: native path parses shift correctly (`browser-input.js:90-115`,
  `sendSingleKey:294-316`) but sends `char:'1'` with the shift modifier —
  whether the page sees `key:'!'` depends on Chromium's char synthesis and was
  never verified (hypothesis: focus was in a toolbar button/body, where
  Excalidraw ignores shortcuts; `ensureFocus` only focuses the webContents,
  `:339-343`). The **DOM fallback is concretely wrong**: `parseKey`
  (`browser-act.js:384`) yields `key:'1'` with `shiftKey:true`, so any app
  checking `e.key==='!'` (Excalidraw zoom-to-fit does) never fires in
  web/iframe mode. Two paths, two different keys for the same chord.
- **Fix:** (a) Return `viewport`+guest `zoom` in every act result (host already
  tracks them) and warn `viewportChanged:true` when they differ from the
  previous call on that pane — stale-coordinate tripwire. (b) Fix DOM-fallback
  shifted-digit/punct `key` values to the shifted glyph (`!@#$…`), matching
  native. (c) Canvas zoom/pan is app state: expose via probe recipe (§10),
  documented in SKILL ("recompute anchors after any zoom/pan; probe the
  transform; don't reuse coordinates across reloads").
- **Regression test:** S5 + S10 — keydown-logger fixture asserts
  `{key:'!',code:'Digit1',shiftKey:true}` on **both** paths; guest zoom change
  between acts ⇒ warning flag.

## 9. [major] Screenshot unreliability

- **Reproduction:** `browser_screenshot`/inline screenshots timed out (12s)
  repeatedly mid-session; finally failed with `UnknownVizError`, blinding the
  agent — which then kept acting on stale coordinates.
- **Expected:** Retry with backoff, smaller-region fallback, degraded-mode
  signal; a failed screenshot must never take the act results down with it.
- **Actual (current tree):** `electron/main.js:2485-2535` now retries
  UnknownViz/empty frames 3× (30ms backoff), bounds capture by a 12s deadline,
  and rejects empty frames — covered by `scripts/test-browser-hard.js:102-140`.
  Gaps: (a) timeouts are **not** retried (`main.js:2517` rethrows);
  (b) 30ms backoff is short against a real surface swap; (c) the timeout race
  (`:2511-2514`) abandons but doesn't cancel `capturePage` — a wedged capture
  may still be queued when the next one starts (hypothesis); (d) **inline
  screenshot failure destroys feedback**: batch/single feedback uses
  `Promise.all([read, screenshot])` outside any catch (`app.js:30650-30655`,
  `:30698-30703`), so a throw propagates and the caller loses `results[]`
  entirely — the agent is blind *and* uninformed about what the batch did;
  (e) region capture exists (CSS px, `app.js:29663-29670`) but is manual-only.
- **Fix:** Catch per-feedback-source: return `screenshotError` degraded field,
  always preserve `results[]`. Retry timeouts once at reduced size/region;
  backoff 100/300/900ms. MCP layer should surface degraded screenshots as
  `isError` text alongside results, not a bare failure
  (`electron/delegate-mcp.js:606-621` currently throws→error text only).
- **Regression test:** S8 — flaky UnknownViz×2 recovers; hanging capture ⇒
  act still returns results + `screenshotError`; meta invariants from §1.

## 10. [blocker] No canvas scene API — localStorage hacking

- **Reproduction:** Verification/recolour required `browser_evaluate` dumps of
  localStorage `excalidraw`/`excalidraw-state` (70–85 elements) into context.
  Editing storage then reloading raced the app: in-memory state overwrote
  edits on unload; recolour survived once by luck, spoiler recolour and
  storage deletions silently reverted.
- **Expected:** A supported way to inspect/mutate canvas scene state through
  the same channel the app uses, with read-after-write verification.
- **Actual:** Only generic `browser_evaluate` exists (`app.js:30719-30755`,
  `delegate-mcp.js:532-545`, 100–120000ms timeout, capped serialization in
  `browser-act.js:1528+`). TerminalVibe has (correctly) no Excalidraw-specific
  API — but also no **probe pattern**: no before/after hook on act steps, no
  documented recipe, no warning that writing `localStorage` + reload races the
  app's own persistence. The storage hack is the only visible path, and its
  failure mode (silent revert) is indistinguishable from success (§2).
- **Root cause:** `evaluate` was built as a debug escape hatch, not as the
  scene-inspection channel; act has no `probe` slot to pair with it.
- **Fix (generic, no app-specific code):** `probe:"<expr>"` / `probeBefore`
  on steps: evaluated pre/post, returned as compact diff
  (`probe:{before,after,changed}`). SKILL recipe for Excalidraw: *read-only*
  storage/probe dumps for verification (element count, selection ids,
  fills, transform); mutate only via real input or the app's own evaluate
  APIs; always read-after-write through the same probe; never write storage
  and reload. Same pattern serves §6/§7/§11.
- **Regression test:** S1/S4/S6 — fixture scene exposed via a `window.__scene`
  probe: create/select/delete/move assertions read the probe, not pixels.

## 11. [minor–major] Style inheritance + custom colours

- **Reproduction:** New shapes silently inherited last-used fill/stroke (pink
  smoke/stones, blue apples/wheels/spoiler) — each needed a recolour pass.
  Excalidraw's palette offers 5 pastels; the modern slate/amber/teal palette
  needed the storage hack.
- **Expected:** Created elements report effective fill/stroke; custom colours
  settable by label/hex.
- **Actual:** App behaviour (shape defaults persist) meets §2 again: act
  results can't echo effective style for canvas content. DOM colour inputs
  *are* handled (`browser-act.js:137,146`, forced-DOM type at
  `app.js:30476`), and swatch buttons are label-targetable (session's reliable
  path) — but there is no guidance to set fill **before** drawing, and no
  probe recipe to read back what a shape got.
- **Fix:** Probe recipe (§10) returning selection/element fills; SKILL rule:
  set stroke/fill explicitly before each shape batch; verify via probe.
  Generic nicety: when a step creates canvas content… cannot be detected
  generically — do not fake it; rely on probe.
- **Regression test:** S3 — draw with preset fill via label-targeted swatch,
  probe asserts fill; no recolour pass needed.

## 12. Agent bad techniques — and their built-in countermeasures

| Technique (observed) | Present countermeasure | Gap |
|---|---|---|
| Estimating px from screenshots instead of refs/rects | SKILL drawing §1 (`SKILL.md:367`): fix canvas rect + anchors first | No scale contract (§1); no hit-stack (§3) |
| Long batches, no per-stroke verification | SKILL §5: "screenshot after each stroke or batch" (prose only) | No in-batch checkpoint/probe (§5) |
| Reusing coordinates after reload/zoom/pan | — | No viewport-changed warning (§8) |
| Deleting after a blind click | — | No confirm/probe (§7) |
| Trusting `acted:true` | — | Semantics never stated; flag means "dispatched" (§2) |
| localStorage as scene API, no read-after-write | Snapshot `limitations` mentions canvas opacity (`browser-snapshot.js:181`) | No probe pattern or anti-pattern warning (§10) |
| Border-pixel recolour amid overlaps | Ref/label targeting documented (`SKILL.md:340`) | No stack/scene identity (§6) |
| Late-discovered workarounds (keyboard `r/o/l/p/h/v`, label clicks, Escape, select-all+drag) | Shape-tool preference `SKILL.md:367(6)` | Keyboard-first, panel-avoidance, selection-verify, pan recipes absent |

---

## Prioritised fix list

**P0 — stop lying and stop flying blind**
1. Honest results: `dispatched` vs `acted`; hit echo + no-effect detection for
   point/drag steps (guest query even on fast path); batch abort on no-effect.
   (§2, §3)
2. Coordinate contract: `coords:{viewport,image,scale,zoom,dpr,rect?}` on
   read/screenshot/act; fix clipped-`viewport`; document CSS px; range warnings.
   (§1)
3. Inline screenshot/read failure must degrade (`screenshotError`), never
   discard act `results[]`. (§9)
4. In-batch `checkpoint`/`probe` steps with per-step payloads + abort. (§5, §10)

**P1 — make canvas work plannable**
5. Stroke truth: echo compiled stroke stats; closure-snap opt-in/size-scaled
   (fixes probed arc-fold); warn on `segments`+`points[]`. (§4)
6. Hit stack (`elementsFromPoint`) in prepare/read-points; overlay warning. (§3, §6)
7. `viewportChanged` tripwire on act results (host already tracks it). (§8a)
8. DOM-fallback shifted-key `key` values (`!` not `1`). (§8b)
9. Destructive-step `confirm:{probe|expect}` gate + SKILL selection-verify /
   undo-verify recipes. (§7)

**P2 — guidance and polish**
10. SKILL canvas chapter completion: keyboard-first tool switching, Escape/
    panel behaviour, set-style-before-draw, line-tool Enter-to-finish,
    hand-pan recipe, zoom/pan anchor recompute, probe recipes (scene dump,
    selection, transform, fills), "never write localStorage+reload". (§4, §7,
    §8, §10, §11, §12)
11. Screenshot timeout retry-once at reduced size; longer UnknownViz backoff.
    (§9)
12. `verbose` per-step full echoes by default for drags (points count at
    minimum). (§4)

## Minimal automated canvas test scenarios

One deterministic fixture page (no network): a `<canvas>` scene app exposing
`window.__scene` (elements with type/bounds/fill/selection), pointer handlers
recording strokes, toolbar buttons with `aria-label` hex colours, an overlay
panel, a keydown logger, and a probe-friendly transform. Electron harness like
`scripts/test-browser-act.js` (real webview + shipped `app.js` handler).

| # | Scenario | Catches |
|---|----------|---------|
| S1 | Draw rect: `points[]` endpoints-only → exactly 1 rect in probe, corners exact, result echoes stroke stats + hit=canvas | §2, §4, §10 |
| S2 | Tiny 10px open arc + shallow arc + 120px jittery line → endpoints preserved, no closure fold, no truncation | §4 |
| S3 | Select+fill: label-click swatch `#ffec99`, draw → probe fill matches; pixel click computed via returned `scale` hits swatch (hit echo = button) | §1, §6, §11 |
| S4 | Delete guard: select via click, `Delete` with mismatched `confirm.expect` → refused, count unchanged; matched probe → deletes exactly the probed id | §7 |
| S5 | Zoom/pan staleness: change guest zoom (and fixture transform via probe) between acts → `viewportChanged`/transform warning; out-of-viewport point warned | §1, §8 |
| S6 | Drag-select-move: rubber-band two shapes, drag by Δ → probe positions move by exactly Δ; checkpoint mid-batch captures state | §5, §10 |
| S7 | Occlusion: drag starting under overlay panel → result `occludedBy` names panel, `acted:false`, batch aborts at that step | §2, §3 |
| S8 | Screenshot meta: default/clipped/resized ⇒ `scale=image.w/css.w`, full `viewport` under clip, `rect` echoed; UnknownViz×2 recovers; hang ⇒ results preserved + `screenshotError` | §1, §9 |
| S9 | No-op: click dead zone (fixture handler absent) ⇒ `acted:false` reason no-effect, `failedIndex` correct | §2, §5 |
| S10 | Keyboard: `Shift+1` and `Shift+8` keydown-logger asserts `{key:'!'/'*',code:'Digit1'/'Digit8',shiftKey}` on native **and** DOM-fallback paths | §8 |

Optional live smoke (network, non-CI): repeat S1/S2/S6 against real
excalidraw.com asserting via the §10 probe recipe — this is the scenario that
would have caught every session failure above at the step where it happened,
instead of at the final screenshot.

## Appendix — verification performed for this report

- `node scripts/test-draw-path.js` — PASS (corners-only total 12.8 vs legacy
  116.3; twin-compiler sync asserted).
- Direct `compileStroke` probe (this audit): 10px open arc folded to start
  point by closure-snap; 11px open "U" silently closed; h=1 dash/rect and
  ground line compile faithfully (session collapses were app-side/legacy-path).
- Source audit of `browser-act.js`, `browser-snapshot.js`,
  `electron/browser-input.js`, `electron/draw-path.js`, `electron/main.js`
  capture handler, `electron/delegate-mcp.js` schemas, and the `app.js` agent
  handler (fast-native, prepare, DOM, batch, evaluate, screenshot paths),
  plus existing coverage in `scripts/test-browser-{act,snapshot,hard,drawio,
  serialized}.js` and `scripts/test-draw-path.js`. Electron suites were not
  re-run for this report (audit only, no code changed).
