import assert from 'node:assert/strict';
import { pageFromDashboard, SurfaceStore } from '../../js/surface/SurfaceStore.js';
import { collides } from '../../js/surface/Grid.js';

function fixture () {
	return {
		v: 1,
		dashboards: [{
			id: 'd1',
			name: 'Show',
			items: ['scene-uuid-1', 'scene-name:Mic', 'input-uuid-1', 'input-name:Cam', 'scene-uuid-1'],
		}],
		activeDashboard: 'd1',
	};
}

const scenes = [
	{ sceneUuid: 'scene-uuid-1', sceneName: 'Cam Wide' },
	{ sceneName: 'Mic' },
];
const inputs = [
	{ inputUuid: 'input-uuid-1', inputName: 'Desk' },
	{ inputName: 'Cam' },
];

// maps members: one scene tile per scene, one fader per audio input
{
	const doc = fixture();
	const snapshot = JSON.stringify(doc);
	const page = pageFromDashboard({ data: doc }, 'd1', { scenes, inputs });
	assert.equal(page.name, 'Show');
	assert.equal(page.tiles.length, 4, 'duplicate item collapsed');
	const scenesTiles = page.tiles.filter((t) => t.type === 'scene');
	const faders = page.tiles.filter((t) => t.type === 'fader');
	assert.equal(scenesTiles.length, 2);
	assert.equal(faders.length, 2);
	assert.deepEqual(scenesTiles.map((t) => t.label), ['Cam Wide', 'Mic']);
	assert.deepEqual(faders.map((t) => t.label), ['Desk', 'Cam']);
	assert.deepEqual(faders.map((t) => t.value.bind), ['input-uuid-1', 'input-name:Cam']);
	for (const tile of scenesTiles) {
		assert.equal(tile.actions.press[0].adapter, 'obs');
		assert.equal(tile.actions.press[0].type, 'scene.preview');
		assert.equal(tile.actions.press[0].params.scene, tile.value.bind);
	}
	for (const tile of faders) {
		assert.equal(tile.value.write.adapter, 'obs');
		assert.equal(tile.value.write.type, 'audio.volume');
		assert.equal(tile.value.write.params.input, tile.value.bind);
	}
	for (let i = 0; i < page.tiles.length; i++) {
		for (let j = i + 1; j < page.tiles.length; j++)
			assert.equal(collides([page.tiles[j]], page.tiles[i], page.grid), false, 'imported tiles overlap');
	}
	assert.equal(JSON.stringify(doc), snapshot, 'wrViewDoc must not be mutated');

	// works with opaque ViewState-like object too and accepts raw blob
	const fromInstance = pageFromDashboard({ data: fixture() }, 'd1', { scenes, inputs });
	assert.equal(fromInstance.tiles.length, 4);
	const fromRaw = pageFromDashboard(fixture(), 'd1', { scenes, inputs });
	assert.equal(fromRaw.tiles.length, 4);
}

// missing dashboard / bad input throws
{
	assert.throws(() => pageFromDashboard({ data: fixture() }, 'nope'), /not found/i);
	assert.throws(() => pageFromDashboard({}, 'd1'), /no dashboards/i);
	assert.throws(() => pageFromDashboard(null, 'd1'), /no dashboards/i);
}

// names/ids can be overridden and imported into a store
{
	const page = pageFromDashboard({ data: fixture() }, 'd1', {
		scenes,
		inputs,
		id: 'page-imported',
		name: 'Imported',
		names: { 'scene-uuid-1': 'Custom' },
	});
	assert.equal(page.id, 'page-imported');
	assert.equal(page.name, 'Imported');
	assert.equal(page.tiles.find((t) => t.value.bind === 'scene-uuid-1').label, 'Custom');

	const storage = (() => {
		const map = new Map();
		return { getItem: (k) => (map.has(k) ? map.get(k) : null), setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) };
	})();
	const store = new SurfaceStore({ storage });
	store.importJSON({ v: 1, activeProfile: 'p', profiles: [{ id: 'p', name: 'P', activePage: page.id, pages: [page] }] });
	assert.equal(store.activePage().id, 'page-imported');
}

console.log('dashboard-import tests passed');
