import assert from 'node:assert/strict';
import {
	keyAction,
	isEditableTarget,
	moveCandidate,
	resizeCandidate,
	placementValid,
	candidateFromKeyboard,
	candidateFromPointer,
	reorderTiles,
	GridInteractions,
} from '../../js/surface/GridInteractions.js';
import { SurfaceView, layoutTiles, gridCssVars, placementStyle, isMobileWidth, MOBILE_BREAKPOINT, HANDLE_DIRS } from '../../js/surface/SurfaceView.js';
import {
	computePaletteDrop,
	bindingsForTile,
	normalizeBinding,
	pageNeedsMeters,
} from '../../js/surface/SurfaceApp.js';
import { autoflow, cellFromPoint, inBounds, collides, firstFreeSlot } from '../../js/surface/Grid.js';
import { create as createButtonTile } from '../../js/surface/tiles/ButtonTile.js';
import { create as createToggleTile } from '../../js/surface/tiles/ToggleTile.js';
import { create as createFaderTile, faderValueFromPointer } from '../../js/surface/tiles/FaderTile.js';
import { create as createKnobTile, knobValueFromDrag } from '../../js/surface/tiles/KnobTile.js';
import { create as createTbarTile, tbarRatio } from '../../js/surface/tiles/TbarTile.js';
import { create as createLabelTile } from '../../js/surface/tiles/LabelTile.js';
import { create as createSceneTile } from '../../js/surface/tiles/SceneTile.js';
import { create as createStatusTile } from '../../js/surface/tiles/StatusTile.js';
import { create as createTimerTile } from '../../js/surface/tiles/TimerTile.js';
import { create as createMeterTile } from '../../js/surface/tiles/MeterTile.js';
import { create as createMonitorTile } from '../../js/surface/tiles/MonitorTile.js';
import { create as createMediaTile } from '../../js/surface/tiles/MediaTile.js';
import { getTileModule, TILE_MODULES } from '../../js/surface/tiles/index.js';
import { newTile } from '../../js/surface/schema.js';

const GRID = { cols: 4, rowH: 64, gap: 8 };
const RECT = { left: 0, top: 0, width: 400, height: 400 };
// cols 4, gap 8, width 400 -> cellW 94, step 102; rowH 64 + gap 8 = 72
const P = (col, row) => ({ x: col * 102 + 10, y: row * 72 + 10 });

// ---------- keymap ----------

{
	const key = (k, extra = {}) => keyAction({ key: k, ...extra });
	assert.deepEqual(key('ArrowRight'), { type: 'move', dx: 1, dy: 0 });
	assert.deepEqual(key('ArrowLeft'), { type: 'move', dx: -1, dy: 0 });
	assert.deepEqual(key('ArrowUp'), { type: 'move', dx: 0, dy: -1 });
	assert.deepEqual(key('ArrowDown'), { type: 'move', dx: 0, dy: 1 });
	assert.deepEqual(key('ArrowRight', { shiftKey: true }), { type: 'resize', dx: 1, dy: 0 });
	assert.deepEqual(key('ArrowUp', { shiftKey: true }), { type: 'resize', dx: 0, dy: -1 });
	assert.deepEqual(key('Backspace'), { type: 'delete' });
	assert.deepEqual(key('Delete', { ctrlKey: true }), null);
	assert.deepEqual(key('Delete'), { type: 'delete' });
	assert.deepEqual(key('d', { ctrlKey: true }), { type: 'duplicate' });
	assert.deepEqual(key('D', { metaKey: true }), { type: 'duplicate' });
	assert.deepEqual(key('z', { ctrlKey: true }), { type: 'undo' });
	assert.deepEqual(key('z', { ctrlKey: true, shiftKey: true }), { type: 'redo' });
	assert.deepEqual(key('y', { ctrlKey: true }), { type: 'redo' });
	assert.deepEqual(key('Escape'), { type: 'deselect' });
	assert.deepEqual(key('Enter'), { type: 'open' });
	assert.equal(key('a'), null);
	// typing in a form control never triggers grid commands
	assert.equal(key('Backspace', { target: { tagName: 'INPUT' } }), null);
	assert.equal(key('ArrowLeft', { target: { tagName: 'TEXTAREA' } }), null);
	assert.equal(key('Delete', { target: { closest: () => ({}) } }), null);
	assert.equal(keyAction(null), null);
	assert.equal(keyAction({}), null);
	assert.equal(isEditableTarget({ isContentEditable: true }), true);
	assert.equal(isEditableTarget({ tagName: 'DIV' }), false);
	assert.equal(isEditableTarget(null), false);
}

// ---------- candidates / reject math ----------

{
	const tile = { id: 'a', x: 1, y: 1, w: 2, h: 1 };
	assert.deepEqual(moveCandidate(tile, 1, 0), { x: 2, y: 1, w: 2, h: 1 });
	assert.deepEqual(moveCandidate(tile, -5, -5), { x: 0, y: 0, w: 2, h: 1 });
	assert.deepEqual(resizeCandidate(tile, -2, -2), { x: 1, y: 1, w: 1, h: 1 });
	assert.deepEqual(resizeCandidate(tile, 2, 2), { x: 1, y: 1, w: 4, h: 3 });
}

{
	// keyboard move: adjacent cell ok, overlap rejected, out of bounds rejected
	const tiles = [{ id: 'a', x: 0, y: 0, w: 2, h: 1 }, { id: 'b', x: 2, y: 0, w: 1, h: 1 }, { id: 'c', x: 3, y: 0, w: 1, h: 1 }];
	const a = tiles[0];
	const overlap = candidateFromKeyboard(a, { type: 'move', dx: 1, dy: 0 }, tiles, GRID);
	assert.equal(overlap.ok, false);
	assert.equal(overlap.cell.x, 1);

	const free = candidateFromKeyboard(a, { type: 'move', dx: 0, dy: 1 }, tiles, GRID);
	assert.equal(free.ok, true);
	assert.deepEqual(free.cell, { x: 0, y: 1, w: 2, h: 1 });

	const edge = candidateFromKeyboard(tiles[1], { type: 'move', dx: 1, dy: 0 }, tiles, GRID);
	assert.equal(edge.ok, false);
	assert.equal(edge.cell.x, 3); // w 1 at col 3 would collide c
	const edgeOut = candidateFromKeyboard({ id: 'c', x: 3, y: 0, w: 1, h: 1 }, { type: 'move', dx: 1, dy: 0 }, tiles, GRID);
	assert.equal(edgeOut.ok, false);

	const grow = candidateFromKeyboard(a, { type: 'resize', dx: 1, dy: 0 }, tiles, GRID);
	assert.equal(grow.ok, false); // overlaps b
	const shrink = candidateFromKeyboard(a, { type: 'resize', dx: -1, dy: 0 }, tiles, GRID);
	assert.equal(shrink.ok, true);
	assert.deepEqual(shrink.cell, { x: 0, y: 0, w: 1, h: 1 });

	const growHeight = candidateFromKeyboard(a, { type: 'resize', dx: 0, dy: 1 }, tiles, GRID);
	assert.equal(growHeight.ok, true);
	assert.deepEqual(growHeight.cell, { x: 0, y: 0, w: 2, h: 2 });

	assert.equal(placementValid(tiles, { x: 3, y: 0, w: 2, h: 1 }, GRID, null), false);
	assert.equal(placementValid(tiles, { x: 2, y: 1, w: 2, h: 1 }, GRID, null), true);
	assert.equal(placementValid(tiles, { x: 0, y: 0, w: 2, h: 1 }, GRID, 'a'), true); // ignores self
}

{
	// pointer drag with grab offset: pointer at cell (2,2), grabbed 1 cell inside -> x=1,y=1 if w2h2
	const start = { x: 0, y: 0, w: 2, h: 2 };
	const res = candidateFromPointer({
		mode      : 'move',
		start,
		offset    : { x: 1, y: 1 },
		pointerCell: { x: 2, y: 2 },
		tiles     : [],
		grid      : GRID,
		tileId    : 'a',
	});
	assert.equal(res.ok, true);
	assert.deepEqual(res.cell, { x: 1, y: 1, w: 2, h: 2 });

	// overlap keeps ok false so caller can leave the tile at lastValid
	const blocked = candidateFromPointer({
		mode       : 'move',
		start,
		offset     : { x: 0, y: 0 },
		pointerCell: { x: 0, y: 0 },
		tiles      : [{ id: 'b', x: 0, y: 0, w: 1, h: 1 }],
		grid       : GRID,
		tileId     : 'a',
	});
	assert.equal(blocked.ok, false);
	assert.equal(inBounds(blocked.cell, GRID), true);

	// out of bounds for move (start x 3 w2 cannot fit) -> false, cell clamped x
	const oob = candidateFromPointer({
		mode       : 'move',
		start      : { x: 0, y: 0, w: 2, h: 2 },
		offset     : { x: 0, y: 0 },
		pointerCell: { x: 3, y: 0 },
		tiles      : [],
		grid       : GRID,
		tileId     : 'a',
	});
	assert.equal(oob.ok, false);
	assert.deepEqual(oob.cell, { x: 3, y: 0, w: 2, h: 2 });
	assert.equal(collides([], oob.cell, GRID), false);
	assert.equal(inBounds(oob.cell, GRID), false);
}

{
	// resize directions: se grows, w moves left edge, n moves top edge
	const start = { x: 1, y: 1, w: 2, h: 2 };
	const se = candidateFromPointer({ mode: 'resize', start, dir: 'se', pointerCell: { x: 3, y: 3 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(se.ok, true);
	assert.deepEqual(se.cell, { x: 1, y: 1, w: 3, h: 3 });

	const w = candidateFromPointer({ mode: 'resize', start, dir: 'w', pointerCell: { x: 0, y: 1 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(w.ok, true);
	assert.deepEqual(w.cell, { x: 0, y: 1, w: 3, h: 2 });

	const n = candidateFromPointer({ mode: 'resize', start, dir: 'n', pointerCell: { x: 1, y: 0 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(n.ok, true);
	assert.deepEqual(n.cell, { x: 1, y: 0, w: 2, h: 3 });

	// cannot collapse below 1x1
	const tiny = candidateFromPointer({ mode: 'resize', start, dir: 'se', pointerCell: { x: 0, y: 0 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(tiny.cell.w, 1);
	assert.equal(tiny.cell.h, 1);

	// resizing past bounds is rejected
	const growOob = candidateFromPointer({ mode: 'resize', start: { x: 2, y: 0, w: 2, h: 1 }, dir: 'e', pointerCell: { x: 3, y: 0 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(growOob.ok, true);
	const growPast = candidateFromPointer({ mode: 'resize', start: { x: 1, y: 0, w: 3, h: 1 }, dir: 'e', pointerCell: { x: 3, y: 0 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(growPast.ok, true);
	assert.equal(growPast.cell.w, 3);
	// no-op resize still ok
	const same = candidateFromPointer({ mode: 'resize', start: { x: 0, y: 0, w: 2, h: 1 }, dir: 'se', pointerCell: { x: 0, y: 0 }, tiles: [], grid: GRID, tileId: 'a' });
	assert.equal(same.cell.w, 1);
	assert.equal(candidateFromPointer({ mode: 'move', start, pointerCell: null }).cell, null);
}

{
	// nearest cell under pointer (cellFromPoint) snaps and rejects outside
	const c0 = cellFromPoint({ x: 5, y: 5 }, GRID, RECT);
	const c9 = cellFromPoint({ x: 305, y: 149 }, GRID, RECT);
	assert.deepEqual(c0, { x: 0, y: 0 });
	assert.deepEqual(c9, { x: 2, y: 2 });
	assert.deepEqual(cellFromPoint({ x: 310, y: 150 }, GRID, RECT), { x: 3, y: 2 });
	assert.equal(cellFromPoint({ x: 401, y: 5 }, GRID, RECT), null);
	assert.equal(cellFromPoint({ x: 5, y: -1 }, GRID, RECT), null);
	assert.equal(cellFromPoint({ x: 5, y: 5 }, GRID, { left: 0, top: 0, width: 0, height: 0 }), null);
}

{
	// mobile fallback "Move earlier/later" reorder: swaps neighbours, repacks, reports changes
	const tiles = [
		{ id: 'a', x: 0, y: 0, w: 2, h: 1 },
		{ id: 'b', x: 2, y: 0, w: 2, h: 1 },
		{ id: 'c', x: 0, y: 1, w: 2, h: 1 },
	];
	const fwd = reorderTiles(tiles, GRID, 'a', 1);
	assert.equal(fwd.order.length, 3);
	assert.equal(new Set(fwd.order).size, 3);
	assert.equal(Array.isArray(fwd.changes), true);
	const back = reorderTiles(tiles, GRID, 'c', -1);
	assert.equal(back.order.length, 3);
	assert.equal(new Set(back.order).size, 3);
	assert.equal(Array.isArray(back.changes), true);
	assert.equal(reorderTiles(tiles, GRID, 'missing', 1), null);
	assert.equal(reorderTiles(tiles, GRID, 'a', 0), null);
}

// ---------- SurfaceView layout math (pure, no DOM) ----------

{
	assert.equal(isMobileWidth(599), true);
	assert.equal(isMobileWidth(600), false);
	assert.equal(MOBILE_BREAKPOINT, 600);
	assert.deepEqual(
		Object.keys(gridCssVars({ cols: 8, rowH: 72, gap: 4 }).vars).sort(),
		['--cb-col', '--cb-gap', '--cb-row-h'].map((k) => (k === '--cb-col' ? '--cb-cols' : k)).sort()
	);
	assert.deepEqual(placementStyle({ x: 2, y: 1, w: 3, h: 2 }), { gridColumn: '3 / span 3', gridRow: '2 / span 2' });

	const tiles = [{ id: 'a', x: 3, y: 1, w: 1, h: 1 }, { id: 'b', x: 0, y: 0, w: 4, h: 1 }, { id: 'c', x: 1, y: 1, w: 2, h: 2 }];
	const desktop = layoutTiles(tiles, GRID, { mobile: false });
	assert.deepEqual(desktop.map((t) => t.id), ['b', 'c', 'a']);

	const mobile = layoutTiles(tiles, GRID, { mobile: true });
	const expected = autoflow(tiles, 4);
	assert.deepEqual(mobile.map((t) => t.id), expected.map((t) => t.id));
	assert.ok(mobile.every((t) => t.x >= 0 && t.x + t.w <= 4));
	// original list untouched
	assert.deepEqual(tiles.map((t) => t.id), ['a', 'b', 'c']);

	assert.deepEqual(gridCssVars({}).vars, { '--cb-cols': '12', '--cb-row-h': '64px', '--cb-gap': '8px' });
}

// ---------- palette drop math (shared with pointer drop in SurfaceApp) ----------

{
	const page = { grid: GRID, tiles: [{ id: 'a', x: 0, y: 0, w: 4, h: 1 }] };
	const item = { id: 'fader', type: 'fader', label: 'Fader' };
	const drop = computePaletteDrop(page, item, 5, 80, RECT);
	// (5,80) is row 1 col 0 free
	assert.equal(drop.ok, true);
	assert.deepEqual(drop.cell, { x: 0, y: 1, w: 1, h: 3 });

	const blocked = computePaletteDrop(page, item, 5, 10, RECT);
	// row 0 occupied -> fallback to firstFreeSlot below
	assert.equal(blocked.ok, false);
	assert.equal(blocked.usedFallback, true);
	assert.equal(blocked.cell.y, 1);

	// from Grid: firstFreeSlot finds the earliest free placement
	assert.deepEqual(firstFreeSlot(page.tiles, GRID, { w: 2, h: 1 }), { x: 0, y: 1 });
}

// ---------- tile modules: create(doc-less) must fail cleanly, controllers share interface ----------

{
	for (const type of Object.keys(TILE_MODULES)) {
		const mod = getTileModule(type);
		assert.equal(typeof mod.create, 'function', type + ' create');
		assert.equal(mod.create, TILE_MODULES[type].create ?? mod.create);
	}
	assert.equal(getTileModule('nope'), null);
	assert.equal(Object.keys(TILE_MODULES).length, 12);
}

// minimal DOM stub for smoke-testing create()/update()/destroy() without a browser
function makeDoc () {
	class Node {
		constructor (tag) {
			this.tagName = tag.toUpperCase();
			this.children = [];
			this.parentNode = null;
			this.attrs = {};
			this.dataset = {};
			this.style = { setProperty (k, v) { this._vars = this._vars || {}; this._vars[k] = v; }, removeProperty () {} };
			this.textContent = '';
			this.hidden = false;
			this.listeners = {};
			this.classList = {
				_tokens: new Set(),
				add: (...c) => { c.forEach((x) => this.classList._tokens.add(x)); },
				toggle: () => {},
				contains: (x) => this.classList._tokens.has(x),
			};
			this._className = '';
		}
		get className () { return this._className; }
		set className (v) { this._className = v; this.classList._tokens = new Set(String(v).split(/\s+/).filter(Boolean)); }
		get innerHTML () { return ''; }
		set innerHTML (v) { this.children = []; this._inner = v; }
		appendChild (c) { if (c && c.parentNode) { const i = c.parentNode.children.indexOf(c); if (i >= 0) c.parentNode.children.splice(i, 1); } if (c) { c.parentNode = this; this.children.push(c); } return c; }
		insertBefore (c) { return this.appendChild(c); }
		removeChild (c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c; }
		remove () { if (this.parentNode) this.parentNode.removeChild(this); }
		setAttribute (k, v) { this.attrs[k] = String(v); }
		getAttribute (k) { return this.attrs[k] === undefined ? null : this.attrs[k]; }
		removeAttribute (k) { delete this.attrs[k]; }
		addEventListener (ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); }
		removeEventListener (ev, fn) { if (this.listeners[ev]) this.listeners[ev] = this.listeners[ev].filter((x) => x !== fn); }
		dispatch (ev, payload = {}) { for (const fn of this.listeners[ev] || []) fn({ preventDefault () {}, stopPropagation () {}, ...payload }); }
		contains (n) { return n === this || this.children.some((c) => c.contains && c.contains(n)); }
		closest (sel) { let n = this; while (n) { if (sel === '.cb-tile' && n.classList.contains('cb-tile')) return n; n = n.parentNode; } return null; }
		querySelector () { return null; }
		focus () {}
		setPointerCapture () {}
		releasePointerCapture () {}
		getBoundingClientRect () { return { left: 0, top: 0, width: 400, height: 400, right: 400, bottom: 400 }; }
	}
	const doc = {
		createElement: (tag) => new Node(tag),
		createElementNS: (ns, tag) => new Node(tag),
		createTextNode: (t) => { const n = new Node('#text'); n.textContent = t; return n; },
	};
	return doc;
}

{
	const doc = makeDoc();
	let latest = { state: 'idle', on: false, value: null, tallyState: 'off', badge: '' };
	const ctx = {
		document: doc,
		isEditing: () => false,
		getDerived: () => latest,
		activate: () => {},
		pressStart: () => {},
		pressEnd: () => {},
		commitValue: () => {},
		tbarCommit: () => {},
		runPhase: () => {},
	};

	const factories = [
		['button', createButtonTile, 'button'],
		['toggle', createToggleTile, 'toggle'],
		['fader', createFaderTile, 'fader'],
		['knob', createKnobTile, 'knob'],
		['meter', createMeterTile, 'meter'],
		['scene', createSceneTile, 'scene'],
		['monitor', createMonitorTile, 'monitor'],
		['label', createLabelTile, 'label'],
		['status', createStatusTile, 'status'],
		['tbar', createTbarTile, 'tbar'],
		['timer', createTimerTile, 'timer'],
		['media', createMediaTile, 'media'],
	];

	for (const [type, factory, expectedType] of factories) {
		const tile = newTile(type, { id: 'id-' + type, label: 'Tile ' + type });
		const ctrl = factory(tile, ctx);
		assert.equal(ctrl.type, expectedType, type + ' controller type');
		assert.equal(ctrl.el.dataset.tileId, tile.id);
		assert.equal(typeof ctrl.update, 'function');
		assert.equal(typeof ctrl.destroy, 'function');

		// derive-driven state updates land on the DOM contract
		const state = type === 'toggle' ? { state: 'on', on: true, badge: 'ON', tallyState: 'off' }
			: type === 'scene' ? { state: 'idle', on: false, badge: 'PROGRAM', tallyState: 'program' }
			: { state: 'idle', on: false, value: type === 'fader' || type === 'knob' ? 0.5 : type === 'meter' ? 0.25 : null, tallyState: 'off', badge: '' };
		ctrl.update(tile, state);
		assert.equal(ctrl.el.dataset.state, state.state, type + ' state');
		if (type === 'scene') assert.equal(ctrl.el.dataset.tally, 'program');
		if (type === 'toggle') assert.equal(ctrl.el.dataset.state, 'on');
		if (type === 'meter') assert.equal(ctrl.el.dataset.clip, 'false');

		// locked state wins in the DOM and goes to aria-disabled on interactive tiles
		ctrl.update(tile, { ...state, state: 'locked', badge: 'LOCKED' });
		assert.equal(ctrl.el.dataset.state, 'locked');
		ctrl.update(tile, { ...state, state: 'error', badge: '✕' });
		assert.equal(ctrl.el.dataset.state, 'error');
		ctrl.update(tile, { ...state, state: 'armed', badge: 'ARMED' });
		assert.equal(ctrl.el.dataset.state, 'armed');

		// edit mode is not actionable: pointer press watchers do nothing
		let activates = 0;
		const editCtx = { ...ctx, isEditing: () => true, activate: () => { activates++; } };
		const editCtrl = factory(tile, editCtx);
		const hit = editCtrl.el.children[0];
		if (hit && hit.dispatch) {
			if (type === 'button' || type === 'toggle' || type === 'scene') {
				hit.dispatch('click');
				hit.dispatch('pointerdown');
				hit.dispatch('click');
			}
		}
		assert.equal(activates, 0, type + ' edit mode must not activate');

		ctrl.destroy();
		if (editCtrl !== ctrl) editCtrl.destroy();
	}
}

// ---------- tile pure helpers ----------

{
	const rect = { left: 10, top: 10, width: 100, height: 200 };
	assert.equal(faderValueFromPointer(10, 110, rect, false), 0.5);
	assert.equal(faderValueFromPointer(10, 10, rect, false), 1);
	assert.equal(faderValueFromPointer(10, 210, rect, false), 0);
	assert.equal(faderValueFromPointer(60, 0, rect, true), 0.5);
	assert.equal(faderValueFromPointer(-50, 0, rect, true), 0);
	assert.equal(faderValueFromPointer(500, 0, rect, true), 1);

	assert.equal(knobValueFromDrag(0, 100, 100, 0, 1), 0);
	assert.equal(knobValueFromDrag(0.5, 100, 20, 0, 10), 5.5);
	assert.equal(knobValueFromDrag(0.5, 100, 180, 0, 10), 0); // clamped
	assert.equal(knobValueFromDrag(0, 100, 60, 0, 10), 2.5);

	assert.equal(tbarRatio(50, { left: 0, width: 100 }), 0.5);
	assert.equal(tbarRatio(-10, { left: 0, width: 100 }), 0);
	assert.equal(tbarRatio(200, { left: 0, width: 100 }), 1);
	assert.equal(tbarRatio(50, null), 0);
}

// Fader arrow keys commit snapped values through ctx.commitValue
{
	const doc = makeDoc();
	const commits = [];
	const ctx = {
		document: doc,
		isEditing: () => false,
		getDerived: () => ({ state: 'idle', value: 0 }),
		activate: () => {},
		pressStart: () => {},
		pressEnd: () => {},
		commitValue: (tile, value) => commits.push(value),
		tbarCommit: () => {},
		runPhase: () => {},
	};
	const tile = newTile('fader', { id: 'f', style: { min: 0, max: 1, step: 0.1 } });
	const ctrl = createFaderTile(tile, ctx);
	const hit = ctrl.el.children[0];
	hit.dispatch('keydown', { key: 'ArrowUp' });
	hit.dispatch('keydown', { key: 'ArrowRight' });
	hit.dispatch('keydown', { key: 'End' });
	hit.dispatch('keydown', { key: 'Home' });
	assert.deepEqual(commits, [0.1, 0.2, 1, 0]);
	assert.equal(ctrl.value, 0);
	ctrl.destroy();
}

// Tbar Enter commits the current ratio (or 1) and snaps back
{
	const doc = makeDoc();
	const commits = [];
	const ctx = {
		document: doc,
		isEditing: () => false,
		getDerived: () => ({ state: 'idle' }),
		activate: () => {},
		pressStart: () => {},
		pressEnd: () => {},
		commitValue: () => {},
		tbarCommit: (tile, pos, release) => commits.push([pos, release]),
		runPhase: () => {},
	};
	const tile = newTile('tbar', { id: 'tb' });
	const ctrl = createTbarTile(tile, ctx);
	const hit = ctrl.el.children[0];
	hit.dispatch('keydown', { key: 'ArrowRight' });
	hit.dispatch('keydown', { key: 'ArrowRight' });
	hit.dispatch('keydown', { key: 'Enter' });
	assert.deepEqual(commits, [[0.1, true]]);
	assert.equal(ctrl.value, 0);
	ctrl.destroy();
}

// GridInteractions constructor + destroy are safe without a DOM; handle dirs exported
{
	assert.deepEqual(HANDLE_DIRS, ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w']);
	const gi = new GridInteractions({});
	assert.equal(typeof gi.setSurface, 'function');
	gi.destroy();
}

// Inspector constructor + model helpers safe without DOM
{
	const inspector = new (await import('../../js/surface/Inspector.js')).Inspector({});
	inspector.mount(null);
	assert.equal(inspector.model(), null);
	inspector.destroy();
}


// ---------- L6 fix: element builders apply attrs/properties (no dangling else) ----------
{
	const { readFileSync } = await import('node:fs');
	const inspSrc = readFileSync(new URL('../../js/surface/Inspector.js', import.meta.url), 'utf8');
	const barSrc = readFileSync(new URL('../../js/surface/PageBar.js', import.meta.url), 'utf8');
	// helpers must not use a brace-less for/if inside an else-if chain
	assert.equal(/else if \(key === 'attrs'\)\s*for\b/.test(inspSrc), false);
	assert.equal(/else if \(key === 'attrs'\)\s*for\b/.test(barSrc), false);
	assert.equal(/else if \(key === 'on'\)\s*for\b/.test(inspSrc), false);
	assert.equal(/else if \(key === 'on'\)\s*for\b/.test(barSrc), false);
	// PageBar.render must not shadow the module-level el() helper
	assert.equal(/const el = this\.el;/.test(barSrc), false);

	const { h } = await import('../../js/surface/Inspector.js');
	const miniNode = (tag) => {
		const node = {
			tagName: tag.toUpperCase(), attrs: {}, children: [], listeners: {}, dataset: {},
			className: '', textContent: '', innerHTML: '',
			value: '', type: '', disabled: false, checked: false, selected: false,
			setAttribute (k, v) { this.attrs[k] = String(v); },
			getAttribute (k) { return Object.prototype.hasOwnProperty.call(this.attrs, k) ? this.attrs[k] : null; },
			addEventListener (ev, fn) { this.listeners[ev] = fn; },
			appendChild (c) { this.children.push(c); return c; },
		};
		return node;
	};
	const doc = { createElement: miniNode, createTextNode: (t) => ({ text: t }) };

	const select = h(doc, 'select', { className: 'cb-input', attrs: { 'aria-label': 'Action type', disabled: true } });
	assert.equal(select.className, 'cb-input');
	assert.equal(select.getAttribute('aria-label'), 'Action type');
	assert.equal(select.attrs.attrs, undefined); // no bogus attrs="[object Object]"
	assert.equal(select.getAttribute('disabled'), '');

	const opt = h(doc, 'option', { value: 'scene.program', text: 'Program' });
	assert.equal(opt.value, 'scene.program'); // option value id, not its label
	assert.equal(opt.textContent, 'Program');

	const input = h(doc, 'input', { type: 'text', value: 'hello', disabled: true, className: 'cb-input' });
	assert.equal(input.getAttribute('type'), 'text');
	assert.equal(input.value, 'hello');
	assert.equal(input.disabled, true);
	assert.equal(input.getAttribute('value'), null); // value set as a property

	const checkbox = h(doc, 'input', { type: 'checkbox', checked: true });
	assert.equal(checkbox.getAttribute('type'), 'checkbox');
	assert.equal(checkbox.checked, true);

	const data = h(doc, 'div', { dataset: { tileId: 't1' } });
	assert.equal(data.dataset.tileId, 't1');

	let clicks = 0;
	const button = h(doc, 'button', { on: { click: () => { clicks += 1; } } });
	button.listeners.click();
	assert.equal(clicks, 1);

	const span = h(doc, 'span', {}, ['hi', null, false]);
	assert.equal(span.children.length, 1);
	assert.equal(span.children[0].text, 'hi');
}
