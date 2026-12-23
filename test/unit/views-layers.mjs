import assert from 'node:assert/strict';
import {
	normalizeSceneItems,
	applyItemEnabled,
	sceneTargets,
} from '../../js/views/LayersPane.js';

// Missing / malformed responses normalize to an empty list.
{
	assert.deepEqual(normalizeSceneItems(null, 'Scene'), []);
	assert.deepEqual(normalizeSceneItems({}, 'Scene'), []);
	assert.deepEqual(normalizeSceneItems({ sceneItems: 'nope' }, 'Scene'), []);
}

// Normalization: sorted by index, stable defaults, bad entries skipped.
{
	const response = {
		sceneItems: [
			{ sceneItemId: 7, sourceName: 'Logo', inputKind: 'image_source', sceneItemEnabled: true, sceneItemIndex: 1 },
			{ sceneItemId: 2, sourceName: 'Camera', inputKind: 'dshow_input', sceneItemEnabled: false, sceneItemIndex: 0, isGroup: false },
			{ sceneItemId: null, sourceName: 'Broken' },
			null,
			{ sceneItemId: 9, sceneItemIndex: 2 }, // no sourceName -> fallback, enabled defaults true
			{ sceneItemId: 0, sourceName: 'Group', isGroup: true, sceneItemIndex: 3 },
		],
	};
	const items = normalizeSceneItems(response, 'Main');
	assert.equal(items.length, 4);
	assert.deepEqual(items.map((i) => i.id), [2, 7, 9, 0]);
	assert.deepEqual(items.map((i) => i.index), [0, 1, 2, 3]);
	assert.equal(items[0].name, 'Camera');
	assert.equal(items[0].kind, 'dshow_input');
	assert.equal(items[0].enabled, false);
	assert.equal(items[0].scene, 'Main');
	assert.equal(items[0].isGroup, false);
	assert.equal(items[1].name, 'Logo');
	assert.equal(items[1].enabled, true);
	assert.equal(items[2].name, 'Item 9');
	assert.equal(items[2].kind, null);
	assert.equal(items[2].enabled, true);
	assert.equal(items[3].name, 'Group');
	assert.equal(items[3].isGroup, true);
}

// Scene absent in request falls back to item.sceneName; explicit scene wins.
{
	const items = normalizeSceneItems({ sceneItems: [{ sceneItemId: 1, sourceName: 'A', sceneName: 'Inner' }] }, 'Outer');
	assert.equal(items[0].scene, 'Outer');
	const fallback = normalizeSceneItems({ sceneItems: [{ sceneItemId: 1, sourceName: 'A', sceneName: 'Inner' }] });
	assert.equal(fallback[0].scene, 'Inner');
}

// applyItemEnabled is pure and updates only the matching scene + item id.
{
	const items = [
		{ id: 1, name: 'A', enabled: true, scene: 'Main' },
		{ id: 2, name: 'B', enabled: false, scene: 'Main' },
		{ id: 1, name: 'A (preview)', enabled: true, scene: 'Preview' },
	];
	const next = applyItemEnabled(items, 'Main', 1, false);
	assert.notEqual(next, items);
	assert.equal(next[0].enabled, false);
	assert.equal(next[1].enabled, false);
	assert.equal(next[2].enabled, true); // different scene, same id untouched
	assert.equal(items[0].enabled, true); // original untouched
	assert.equal(next[0].name, 'A');
	const same = applyItemEnabled(items, 'Main', 99, false);
	assert.deepEqual(same, items);
	assert.deepEqual(applyItemEnabled(null, 'Main', 1, true), []);
}

// sceneTargets: program always; preview only when studio mode is on and differs.
{
	const state = { program: { name: 'Main', uuid: 'p' }, preview: { name: 'Slides', uuid: 'v' }, studioMode: false };
	assert.deepEqual(sceneTargets(state), [{ role: 'program', name: 'Main', uuid: 'p' }]);
	state.studioMode = true;
	assert.deepEqual(sceneTargets(state), [
		{ role: 'program', name: 'Main', uuid: 'p' },
		{ role: 'preview', name: 'Slides', uuid: 'v' },
	]);
	assert.deepEqual(sceneTargets({ program: { name: 'Main' }, preview: { name: 'Main' }, studioMode: true }), [
		{ role: 'program', name: 'Main', uuid: null },
	]);
	assert.deepEqual(sceneTargets({ program: {}, preview: { name: 'Slides' }, studioMode: true }), [
		{ role: 'preview', name: 'Slides', uuid: null },
	]);
	assert.deepEqual(sceneTargets(null), []);
}

console.log('views-layers: ok');
