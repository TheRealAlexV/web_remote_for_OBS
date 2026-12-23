import assert from 'node:assert/strict';
import { cellFromPoint, collides, firstFreeSlot, autoflow, inBounds } from '../../js/surface/Grid.js';

const grid = { cols: 12, rowH: 64, gap: 8 };
// width = 12*100 + 11*8 = 1288; height arbitrary 720
const rect = { left: 0, top: 0, width: 1288, height: 720 };

// cellFromPoint
assert.deepEqual(cellFromPoint({ x: 50, y: 32 }, grid, rect), { x: 0, y: 0 });
assert.deepEqual(cellFromPoint({ x: 150, y: 32 }, grid, rect), { x: 1, y: 0 });
assert.deepEqual(cellFromPoint({ x: 50, y: 80 }, grid, rect), { x: 0, y: 1 });
assert.deepEqual(cellFromPoint({ x: 1287, y: 10 }, grid, rect), { x: 11, y: 0 });
assert.equal(cellFromPoint({ x: -5, y: 10 }, grid, rect), null);
assert.equal(cellFromPoint({ x: 10, y: -1 }, grid, rect), null);
assert.equal(cellFromPoint({ x: 10, y: 10 }, grid, { left: 0, top: 0, width: 0, height: 0 }), null);

// inBounds
assert.equal(inBounds({ x: 0, y: 0, w: 12, h: 1 }, grid), true);
assert.equal(inBounds({ x: 11, y: 0, w: 2, h: 1 }, grid), false);
assert.equal(inBounds({ x: -1, y: 0, w: 1, h: 1 }, grid), false);
assert.equal(inBounds({ x: 0, y: 0, w: 0, h: 1 }, grid), false);

// collides
const tiles = [{ id: 'a', x: 0, y: 0, w: 2, h: 2 }];
assert.equal(collides(tiles, { x: 0, y: 0, w: 1, h: 1 }, grid), true);
assert.equal(collides(tiles, { x: 1, y: 1, w: 2, h: 2 }, grid), true);
assert.equal(collides(tiles, { x: 2, y: 0, w: 1, h: 1 }, grid), false);
assert.equal(collides(tiles, { x: 0, y: 2, w: 2, h: 1 }, grid), false);
assert.equal(collides(tiles, { id: 'a', x: 0, y: 0, w: 2, h: 2 }, grid), false);

// firstFreeSlot
assert.deepEqual(firstFreeSlot([], grid, { w: 2, h: 2 }), { x: 0, y: 0 });
assert.deepEqual(firstFreeSlot(tiles, grid, { w: 2, h: 2 }), { x: 2, y: 0 });
assert.deepEqual(firstFreeSlot(tiles, grid, { w: 1, h: 1 }), { x: 2, y: 0 });
assert.deepEqual(firstFreeSlot([{ x: 0, y: 0, w: 12, h: 1 }], grid, { w: 1, h: 1 }), { x: 0, y: 1 });
assert.equal(firstFreeSlot([], grid, { w: 13, h: 1 }), null);

// autoflow sorts by y,x and wraps rows
{
	const input = [
		{ id: 'c', x: 8, y: 0, w: 4, h: 1 },
		{ id: 'a', x: 0, y: 0, w: 2, h: 2 },
		{ id: 'b', x: 2, y: 0, w: 2, h: 1 },
		{ id: 'd', x: 0, y: 5, w: 12, h: 1 },
	];
	const before = JSON.stringify(input);
	const out = autoflow(input, 6);
	assert.equal(JSON.stringify(input), before, 'autoflow must not mutate input');
	assert.deepEqual(out.map((t) => [t.id, t.x, t.y]), [
		['a', 0, 0],
		['b', 2, 0],
		['c', 0, 2],
		['d', 0, 3],
	]);
	for (let i = 0; i < out.length; i++) {
		for (let j = i + 1; j < out.length; j++)
			assert.equal(collides([out[j]], out[i], { cols: 6 }), false, `tiles ${out[i].id}/${out[j].id} overlap`);
	}
}

console.log('grid tests passed');
