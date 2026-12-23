import assert from 'node:assert/strict';
import Hotkeys, { mapKey, DEFAULT_BINDINGS } from '../../js/input/Hotkeys.js';

function ev (overrides = {}) {
	return {
		key: '',
		ctrlKey: false,
		altKey: false,
		metaKey: false,
		shiftKey: false,
		...overrides,
	};
}

// Default bindings preserve the existing WebRemote shortcuts.
{
	assert.deepEqual(mapKey(ev({ key: 't' }), DEFAULT_BINDINGS), { key: 't', action: 'transition', shift: false });
	assert.deepEqual(mapKey(ev({ key: 's' }), DEFAULT_BINDINGS), { key: 's', action: 'studioMode', shift: false });
	assert.deepEqual(mapKey(ev({ key: 'f' }), DEFAULT_BINDINGS), { key: 'f', action: 'fullscreen', shift: false });
	assert.deepEqual(mapKey(ev({ key: 'T' }), DEFAULT_BINDINGS), { key: 't', action: 'transition', shift: false });
}

// Digits map like the old keyCode logic: 1 -> index 0, 9 -> index 8, 0 -> index 9.
{
	assert.deepEqual(mapKey(ev({ key: '1' }), DEFAULT_BINDINGS), { key: '1', action: 'scene', shift: false, index: 0 });
	assert.deepEqual(mapKey(ev({ key: '9' }), DEFAULT_BINDINGS), { key: '9', action: 'scene', shift: false, index: 8 });
	assert.deepEqual(mapKey(ev({ key: '0' }), DEFAULT_BINDINGS), { key: '0', action: 'scene', shift: false, index: 9 });
	const shifted = mapKey(ev({ key: '3', shiftKey: true }), DEFAULT_BINDINGS);
	assert.equal(shifted.action, 'scene');
	assert.equal(shifted.index, 2);
	assert.equal(shifted.shift, true);
}

// Legacy keyCode-only events and event.code fallback.
{
	assert.equal(mapKey(ev({ keyCode: 84 }), DEFAULT_BINDINGS).action, 'transition');
	assert.equal(mapKey(ev({ keyCode: 48 }), DEFAULT_BINDINGS).index, 9);
	assert.equal(mapKey(ev({ keyCode: 49 }), DEFAULT_BINDINGS).index, 0);
	assert.equal(mapKey(ev({ code: 'KeyS' }), DEFAULT_BINDINGS).action, 'studioMode');
	assert.equal(mapKey(ev({ code: 'Digit5' }), DEFAULT_BINDINGS).index, 4);
	// Shifted digit produces a symbol in event.key; code still identifies the digit.
	const shiftedSymbol = mapKey(ev({ key: '!', code: 'Digit1', shiftKey: true }), DEFAULT_BINDINGS);
	assert.equal(shiftedSymbol.index, 0);
	assert.equal(shiftedSymbol.shift, true);
}

// Unknown keys and malformed events map to null.
{
	assert.equal(mapKey(ev({ key: 'z' }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(null, DEFAULT_BINDINGS), null);
	assert.equal(mapKey({ key: 't' }, null), null);
}

// Editable targets are ignored: input, textarea, select, contenteditable.
{
	const input = { tagName: 'INPUT' };
	const textarea = { tagName: 'TEXTAREA' };
	const select = { tagName: 'SELECT' };
	const editable = { tagName: 'DIV', isContentEditable: true };
	const attrEditable = { tagName: 'DIV', getAttribute: (name) => (name === 'contenteditable' ? '' : null) };
	const child = { tagName: 'SPAN', parentElement: editable };
	assert.equal(mapKey(ev({ key: 't', target: input }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: '1', target: textarea }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 's', target: select }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 'f', target: editable }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 'f', target: attrEditable }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 'f', target: child }), DEFAULT_BINDINGS), null);
	// Non-editable target still works.
	assert.equal(mapKey(ev({ key: 'f', target: { tagName: 'BODY' } }), DEFAULT_BINDINGS).action, 'fullscreen');
}

// Ctrl/Alt/Meta modifier combos are ignored by default, unless explicitly allowed.
{
	assert.equal(mapKey(ev({ key: 't', ctrlKey: true }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 's', altKey: true }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: 'f', metaKey: true }), DEFAULT_BINDINGS), null);
	assert.equal(mapKey(ev({ key: '2', ctrlKey: true }), DEFAULT_BINDINGS), null);
	const allowed = mapKey(ev({ key: 't', ctrlKey: true }), DEFAULT_BINDINGS, { allowModifiers: true });
	assert.equal(allowed.action, 'transition');
}

// Configurable binding maps accept string actions, object specs, and Maps.
{
	const custom = { x: 'transition', 5: { action: 'scene', index: 2, payload: 'go' } };
	assert.deepEqual(mapKey(ev({ key: 'x' }), custom), { key: 'x', action: 'transition', shift: false });
	const mapped = mapKey(ev({ key: '5' }), custom);
	assert.equal(mapped.action, 'scene');
	assert.equal(mapped.index, 2);
	assert.equal(mapped.payload, 'go');
	const asMap = new Map([['y', { action: 'fullscreen' }]]);
	assert.equal(mapKey(ev({ key: 'y' }), asMap).action, 'fullscreen');
}

// Hotkeys class: attach/detach, dispatch through callbacks, preventDefault once.
{
	const calls = [];
	const hotkeys = new Hotkeys({
		transition: (mapped) => calls.push({ type: 'transition', mapped }),
		scene: (mapped) => calls.push({ type: 'scene', mapped }),
	});
	const listeners = new Map();
	const added = [];
	const removed = [];
	const target = {
		addEventListener (type, fn) {
			added.push(type);
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type).add(fn);
		},
		removeEventListener (type, fn) {
			removed.push(type);
			const set = listeners.get(type);
			if (set) set.delete(fn);
		},
		fire (type, event) {
			for (const fn of [...(listeners.get(type) || [])]) fn(event);
		},
	};

	hotkeys.attach(target);
	assert.deepEqual(added, ['keydown']);
	let prevented = 0;
	target.fire('keydown', ev({ key: 't', preventDefault: () => { prevented += 1; } }));
	assert.equal(prevented, 1);
	assert.equal(calls.length, 1);
	assert.equal(calls[0].type, 'transition');
	assert.equal(calls[0].mapped.action, 'transition');

	target.fire('keydown', ev({ key: '4', preventDefault: () => { prevented += 1; } }));
	assert.equal(calls[1].type, 'scene');
	assert.equal(calls[1].mapped.index, 3);

	// Unmapped and editable-origin events do not dispatch or prevent.
	target.fire('keydown', ev({ key: 'z', preventDefault: () => { prevented += 1; } }));
	target.fire('keydown', ev({ key: 't', target: { tagName: 'INPUT' }, preventDefault: () => { prevented += 1; } }));
	assert.equal(calls.length, 2);
	assert.equal(prevented, 2);

	hotkeys.detach();
	assert.deepEqual(removed, ['keydown']);
	assert.equal(hotkeys.target, null);
	target.fire('keydown', ev({ key: 't' }));
	assert.equal(calls.length, 2);
	hotkeys.detach(); // idempotent
}

// handle() returns mapping and supports objects without preventDefault.
{
	const seen = [];
	const hotkeys = new Hotkeys({ fullscreen: (m) => seen.push(m) });
	const result = hotkeys.handle({ key: 'f', shiftKey: true });
	assert.equal(result.action, 'fullscreen');
	assert.equal(result.shift, true);
	assert.equal(seen.length, 1);
	assert.equal(hotkeys.handle({ key: 'q' }), null);
}

console.log('hotkeys: ok');
