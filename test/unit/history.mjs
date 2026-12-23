import assert from 'node:assert/strict';
import { History } from '../../js/surface/History.js';

function make (initial, opts = {}) {
	let state = structuredClone(initial);
	const history = new History(() => state, (next) => { state = next; }, opts);
	return { history, get: () => state, set: (v) => { state = v; } };
}

// basic undo / redo
{
	const { history, get } = make({ n: 0 });
	assert.equal(history.canUndo, false);
	history.begin('one');
	get().n = 1;
	assert.equal(history.commit(), true);
	assert.equal(history.canUndo, true);
	assert.equal(history.canRedo, false);
	history.begin('two');
	get().n = 2;
	assert.equal(history.commit(), true);
	assert.equal(history.undo(), 'two');
	assert.equal(get().n, 1);
	assert.equal(history.canRedo, true);
	history.undo();
	assert.equal(get().n, 0);
	assert.equal(history.canUndo, false);
	assert.equal(history.redo(), 'one');
	assert.equal(get().n, 1);
	history.redo();
	assert.equal(get().n, 2);
	assert.equal(history.canRedo, false);
}

// snapshot is cloned: mutating after commit/undo does not corrupt history
{
	const { history, get, set } = make({ list: [] });
	history.begin('add');
	get().list.push('a');
	history.commit();
	history.begin('add2');
	get().list.push('b');
	history.commit();
	history.undo();
	assert.deepEqual(get().list, ['a']);
	get().list.push('mutated');
	history.redo();
	assert.deepEqual(get().list, ['a', 'b']);
	set({ list: ['x'] });
	history.undo();
	assert.deepEqual(get().list, ['a']);
}

// cancel discards pending gesture
{
	const { history, get } = make({ n: 0 });
	history.begin('x');
	get().n = 5;
	history.cancel();
	assert.equal(history.canUndo, false);
	assert.equal(history.commit(), false);
}

// unchanged commit is a no-op
{
	const { history } = make({ n: 0 });
	history.begin('noop');
	assert.equal(history.commit(), false);
	assert.equal(history.canUndo, false);
}

// coalescing by key
{
	const { history, get } = make({ x: 0 });
	for (let i = 1; i <= 4; i++) {
		history.begin('drag', 'tile-a');
		get().x = i;
		history.commit();
	}
	assert.equal(history.depth, 1);
	history.undo();
	assert.equal(get().x, 0);
	history.redo();
	assert.equal(get().x, 4);

	history.begin('resize', 'tile-a:resize');
	get().x = 10;
	history.commit();
	assert.equal(history.depth, 2, 'different label/key starts a new step');
}

// coalesceKey null disables merging; default key is label
{
	const { history, get } = make({ n: 0 });
	history.begin('step', null);
	get().n = 1;
	history.commit();
	history.begin('step', null);
	get().n = 2;
	history.commit();
	assert.equal(history.depth, 2);
}

// redo cleared on new commit
{
	const { history, get } = make({ n: 0 });
	history.begin('a'); get().n = 1; history.commit();
	history.begin('b'); get().n = 2; history.commit();
	history.undo();
	assert.equal(history.canRedo, true);
	history.begin('c'); get().n = 3; history.commit();
	assert.equal(history.canRedo, false);
	assert.equal(history.redo(), null);
	assert.equal(get().n, 3);
	history.undo();
	assert.equal(get().n, 1);
}

// 100-entry cap drops oldest
{
	const { history, get } = make({ n: 0 }, { max: 100 });
	for (let i = 1; i <= 120; i++) {
		history.begin('step-' + i);
		get().n = i;
		history.commit();
	}
	assert.equal(history.depth, 100);
	let undone = 0;
	while (history.canUndo) { history.undo(); undone++; }
	assert.equal(undone, 100);
	assert.equal(get().n, 20);
}

console.log('history tests passed');
