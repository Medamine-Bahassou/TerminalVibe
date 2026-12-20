// Excalidraw geometry checks, on the layout of a real failed run: arrows drawn with coordinates from before a zoom.
const assert = require('node:assert/strict');
const { checkScene, describeScene, preflight } = require('../electron/scene-check');
const rect = (id, x, y, width, height, text) => [{ id, type: 'rectangle', x, y, width, height }, { id: id + 'T', type: 'text', containerId: id, text, x: x + 20, y: y + 15, width: width - 40, height: height - 30 }];
const arrow = (id, x1, y1, x2, y2) => ({ id, type: 'arrow', x: x1, y: y1, width: x2 - x1, height: y2 - y1, points: [[0, 0], [x2 - x1, y2 - y1]] });
const boxes = [...rect('done', 0, 0, 200, 80, 'DONE'), ...rect('prog', 0, 130, 200, 80, 'IN PROGRESS'), ...rect('dec', 260, 0, 200, 130, 'DECISION')];
const view = { zoom: 1, scrollX: 0, scrollY: 0, left: 0, top: 0, w: 500, h: 500 };
const said = els => checkScene(els).map(p => p.text).join('\n');

assert.equal(said([...boxes, arrow('ok1', 100, 82, 100, 128), arrow('ok2', 202, 40, 258, 40)]), '', 'a clean diagram has no problems');
assert.match(said([...boxes, arrow('bad', 120, 82, 120, 165)]), /runs through the text "IN PROGRESS"/);
assert.match(said([...boxes, arrow('bad', 360, 40, 360, 70)]), /runs through the text "DECISION"/);
assert.match(said([...boxes, arrow('a', 100, 82, 100, 128), arrow('b', 140, 82, 140, 128)]), /duplicate/);
assert.match(said([...boxes, arrow('bad', 100, 85, 100, 95)]), /bare arrowhead/);
assert.match(said([...boxes, arrow('bad', 100, 300, 100, 400)]), /starts at nothing[\s\S]*points at nothing/);
assert.match(said([...boxes, ...rect('over', 150, 40, 100, 60, 'OVER')]), /boxes "DONE" and "OVER" overlap/);
// Shapes without labels are a picture, not a diagram; a box around boxes is a group.
assert.equal(said([{ id: 'h', type: 'rectangle', x: 0, y: 0, width: 100, height: 100 }, { id: 'r', type: 'ellipse', x: 50, y: -50, width: 100, height: 100 }]), '');
assert.equal(said([{ id: 'g', type: 'rectangle', x: -50, y: -50, width: 600, height: 400 }, ...boxes, arrow('ok', 100, 82, 100, 128)]), '');

const draw = (key, x1, y1, x2, y2) => [{ action: 'press', key }, { action: 'drag', points: [{ x: x1, y: y1 }, { x: x2, y: y2 }] }];
const scene = { view, elements: boxes };
assert.equal(preflight(draw('a', 100, 82, 100, 128), scene), null);
assert.match(preflight(draw('a', 120, 82, 120, 165), scene), /step 1: .*IN PROGRESS/);
assert.match(preflight([{ action: 'press', key: 'Shift+1' }, ...draw('a', 100, 82, 100, 128)], scene), /moved the view/);
assert.equal(preflight([...draw('a', 100, 82, 100, 128), { action: 'press', key: 'Shift+1' }, { action: 'wait', ms: 1 }], scene), null);
assert.match(preflight([{ action: 'press', key: 'a' }, { action: 'drag', points: [{ x: 1, y: 1 }, { x: 5, y: 9 }, { x: 9, y: 1 }] }], scene), /waypoints/);
// Boxes from the same batch count, and the view transform is applied (same arrow, half the zoom).
assert.match(preflight([...draw('r', 0, 300, 100, 340), ...draw('a', 50, 250, 50, 330)], scene), /runs inside/);
assert.equal(preflight(draw('a', 60, 51, 60, 74), { view: { ...view, zoom: 0.5, left: 10, top: 10 }, elements: boxes }), null);
// After a reset the old scene says nothing about the new one.
assert.equal(preflight([{ action: 'click', target: { text: 'Reset the canvas' } }, ...draw('a', 120, 82, 120, 165)], scene), null);
const d = describeScene({ view: { ...view, zoom: 0.5, left: 10 }, elements: boxes });
assert.equal(d.elements[0], 'done rectangle [10,0,100,40] "DONE"');
assert.deepEqual(d.problems, []);
console.log('PASS: scene check flags struck text, overlaps, stubs, duplicates and loose arrows; preflight refuses them and stale coordinates');
