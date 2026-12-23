import assert from 'node:assert/strict';
import { VersionedStore } from '../../js/core/Store.js';

function memoryStorage (initial = {}) {
	const map = new Map(Object.entries(initial));
	return {
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, String(v)); },
		removeItem: (k) => { map.delete(k); },
		_map: map,
	};
}

// round-trip + versioned envelope
{
	const storage = memoryStorage();
	const store = new VersionedStore('demo', 1, { a: 1, list: ['x'] }, null, { storage });
	assert.deepEqual(store.get(), { a: 1, list: ['x'] });
	store.update((draft) => { draft.a = 2; draft.list.push('y'); });
	assert.deepEqual(store.get(), { a: 2, list: ['x', 'y'] });
	const raw = JSON.parse(storage.getItem('demo'));
	assert.equal(raw.v, 1);
	assert.equal(raw.a, 2);

	const reopened = new VersionedStore('demo', 1, { a: 0, list: [] }, null, { storage });
	assert.deepEqual(reopened.get(), { a: 2, list: ['x', 'y'] });
	assert.equal(reopened.readOnly, false);
}

// broken blob is backed up, defaults restored
{
	const storage = memoryStorage({ demo: '{not json' });
	const store = new VersionedStore('demo', 1, { a: 1 }, null, { storage });
	assert.deepEqual(store.get(), { a: 1 });
	assert.equal(storage.getItem('demo.broken'), '{not json');
	assert.equal(store.broken, true);
}

// non-object JSON is treated as broken
{
	const storage = memoryStorage({ demo: '[1,2,3]' });
	const store = new VersionedStore('demo', 1, { a: 1 }, null, { storage });
	assert.deepEqual(store.get(), { a: 1 });
	assert.equal(storage.getItem('demo.broken'), '[1,2,3]');
}

// newer stored version is read-only, returns loaded doc, never writes
{
	const storage = memoryStorage({ demo: JSON.stringify({ v: 2, a: 'future', extra: { x: 1 } }) });
	const store = new VersionedStore('demo', 1, { a: 1 }, null, { storage });
	assert.equal(store.readOnly, true);
	assert.deepEqual(store.get(), { a: 'future', extra: { x: 1 } });
	assert.equal(store.save(), false);
	store.update((draft) => { draft.a = 'changed'; });
	assert.deepEqual(store.get(), { a: 'future', extra: { x: 1 } });
	assert.equal(storage.getItem('demo'), JSON.stringify({ v: 2, a: 'future', extra: { x: 1 } }));
}

// migrate receives old doc and version; save writes current version
{
	const storage = memoryStorage({ demo: JSON.stringify({ v: 0, old: 'value' }) });
	let seen = null;
	const store = new VersionedStore('demo', 2, { a: 1, migrated: null }, (oldDoc, oldV) => {
		seen = { oldDoc, oldV };
		return { a: 1, migrated: oldDoc.old };
	}, { storage });
	assert.deepEqual(seen, { oldDoc: { old: 'value' }, oldV: 0 });
	assert.deepEqual(store.get(), { a: 1, migrated: 'value' });
	assert.equal(store.save(), true);
	assert.deepEqual(JSON.parse(storage.getItem('demo')), { v: 2, a: 1, migrated: 'value' });
}

// update operates on a clone (throwing fn leaves doc untouched)
{
	const storage = memoryStorage();
	const store = new VersionedStore('demo', 1, { a: 1 }, null, { storage });
	const before = store.get();
	try {
		store.update((draft) => { draft.a = 99; throw new Error('boom'); });
	} catch {}
	assert.deepEqual(store.get(), { a: 1 });
	assert.equal(store.get(), before, 'doc untouched when update throws');
}

// defaults are fresh per instance
{
	const storage = memoryStorage();
	const s1 = new VersionedStore('x', 1, { list: [] }, null, { storage });
	s1.update((d) => { d.list.push(1); });
	const storage2 = memoryStorage();
	const s2 = new VersionedStore('x', 1, { list: [] }, null, { storage: storage2 });
	assert.deepEqual(s2.get(), { list: [] });
}

// no storage available is safe
{
	const store = new VersionedStore('demo', 1, { a: 1 }, null, { storage: null });
	assert.deepEqual(store.get(), { a: 1 });
	assert.equal(store.save(), false);
	store.update((d) => { d.a = 2; });
	assert.equal(store.get().a, 2);
}

console.log('store tests passed');
