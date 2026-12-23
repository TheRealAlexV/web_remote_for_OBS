import assert from 'node:assert/strict';
import {
	TILE_TYPES,
	newTile,
	newPage,
	newProfile,
	validateDoc,
	nextId,
	newId,
} from '../../js/surface/schema.js';

const EXPECTED_TYPES = ['button', 'toggle', 'fader', 'knob', 'meter', 'scene', 'monitor', 'label', 'status', 'tbar', 'timer', 'media'];

// tile type metadata covers all required types
for (const type of EXPECTED_TYPES) {
	assert.ok(TILE_TYPES[type], 'missing TILE_TYPES.' + type);
	assert.ok(TILE_TYPES[type].defaultSize.w >= 1 && TILE_TYPES[type].defaultSize.h >= 1, type + ' defaultSize');
}

// newTile defaults and deep override merge
{
	const t = newTile('scene', { id: 's1', label: 'PVW', actions: { press: [{ adapter: 'obs', type: 'scene.preview' }] } });
	assert.equal(t.id, 's1');
	assert.equal(t.type, 'scene');
	assert.equal(t.label, 'PVW');
	assert.deepEqual(t.actions.press, [{ adapter: 'obs', type: 'scene.preview' }]);
	assert.deepEqual(t.actions.release, []);
	assert.deepEqual(t.actions.long, []);
	assert.equal(t.safety.confirm, 'twoClick');
	assert.equal(t.inert, undefined);
}

// newPage / newProfile / id helpers deterministic
{
	assert.equal(nextId('x', ['x-1', 'x-2']), 'x-3');
	assert.ok(newId('a').startsWith('a-'));
	const p = newPage('Switcher');
	assert.equal(p.name, 'Switcher');
	assert.deepEqual(p.grid, { cols: 12, rowH: 64, gap: 8 });
	assert.deepEqual(p.tiles, []);
	const prof = newProfile('Main');
	assert.equal(prof.name, 'Main');
	assert.deepEqual(prof.pages, []);
}

// structurally invalid docs rejected
{
	assert.equal(validateDoc(null).ok, false);
	assert.equal(validateDoc('nope').ok, false);
	assert.equal(validateDoc([]).ok, false);
	assert.equal(validateDoc({}).ok, false);
	assert.equal(validateDoc({ v: 1, profiles: 'bad' }).ok, false);
	assert.equal(validateDoc({ v: 2, profiles: [] }).ok, false);
	assert.equal(validateDoc({ v: 1, profiles: [{ id: 'p', pages: 'bad' }] }).ok, false);
	assert.equal(validateDoc({ v: 1, profiles: [{ id: 'p', pages: [{ id: 'g', tiles: 'bad' }] }] }).ok, false);
	assert.equal(validateDoc({ v: 1, profiles: [{ id: 'p', pages: [{ id: 'g', tiles: [{}] }] }] }).ok, false);
}

// valid doc normalizes and reports issues, preserves unknown tile as inert
{
	const input = {
		v: 1,
		activeProfile: 'missing',
		profiles: [{
			id: 'p1',
			name: 'Main',
			activePage: 'missing',
			pages: [{
				id: 'pg1',
				name: 'Switcher',
				grid: { cols: 10, rowH: 50, gap: 4 },
				tiles: [
					{ id: 'a', type: 'button', x: 0, y: 0, w: 2, h: 1, label: 'CUT' },
					{ id: 'b', type: 'future-widget', x: 2, y: 0, w: 4, h: 2, label: 'Future' },
				],
			}],
		}],
	};
	const res = validateDoc(input);
	assert.equal(res.ok, true);
	assert.equal(res.errors.length, 0);
	assert.equal(res.doc.v, 1);
	assert.equal(res.doc.activeProfile, 'p1');
	assert.equal(res.doc.profiles[0].activePage, 'pg1');
	assert.deepEqual(res.doc.profiles[0].pages[0].grid, { cols: 10, rowH: 50, gap: 4 });
	const [known, unknown] = res.doc.profiles[0].pages[0].tiles;
	assert.equal(known.inert, false);
	assert.equal(known.label, 'CUT');
	assert.equal(unknown.type, 'future-widget');
	assert.equal(unknown.inert, true);
	assert.equal(unknown.label, 'Future');
	assert.ok(res.issues.some((i) => i.code === 'unknown-tile-type'));
	assert.ok(res.doc.profiles[0].pages[0].tiles.length === 2);
}

// duplicate ids regenerated; invalid fields normalized with issues
{
	const res = validateDoc({
		v: 1,
		profiles: [{
			id: 'dup',
			name: 'A',
			pages: [
				{ id: 'dup', name: 'One', tiles: [{ id: 't', type: 'button', x: -1, w: 'x', safety: { confirm: 'weird' } }] },
				{ id: 'dup', name: 'Two', tiles: [{ id: 't', type: 'button' }] },
			],
		}],
	});
	assert.equal(res.ok, true);
	const ids = [];
	for (const p of res.doc.profiles) {
		ids.push(p.id);
		for (const pg of p.pages) {
			ids.push(pg.id);
			for (const t of pg.tiles) ids.push(t.id);
		}
	}
	assert.equal(new Set(ids).size, ids.length, 'all ids unique: ' + ids.join(','));
	const firstTile = res.doc.profiles[0].pages[0].tiles[0];
	assert.equal(firstTile.x, 0);
	assert.equal(firstTile.w, 2);
	assert.equal(firstTile.safety.confirm, 'none');
	assert.ok(res.issues.length > 0);
}

console.log('surface-schema tests passed');
