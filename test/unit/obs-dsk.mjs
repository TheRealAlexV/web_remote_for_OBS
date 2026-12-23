import assert from 'node:assert/strict';
import Dsk from '../../js/obs/Dsk.js';

function mockWrc (callImpl) {
	const listeners = new Map();
	const calls = [];
	return {
		calls,
		async call (type, data) {
			calls.push({ type, data });
			if (callImpl) return callImpl(type, data);
			return {};
		},
		on (type, fn) {
			if (!listeners.has(type)) listeners.set(type, new Set());
			listeners.get(type).add(fn);
		},
		off (type, fn) {
			const set = listeners.get(type);
			if (set) set.delete(fn);
		},
		emit (type, data) {
			for (const fn of [...(listeners.get(type) || [])]) fn(data);
		},
		listenerCount (type) {
			return (listeners.get(type) || new Set()).size;
		},
	};
}

// probe failure -> unavailable, no further calls
{
	let calls = 0;
	const wrc = mockWrc(async () => {
		calls += 1;
		throw new Error('No vendor named downstream-keyer');
	});
	const dsk = new Dsk(wrc);
	assert.equal(dsk.available, null);
	assert.equal(await dsk.probe(), false);
	assert.equal(dsk.available, false);
	assert.ok(dsk.lastError);
	const afterProbe = calls;

	assert.equal(await dsk.setScene('DSK1', 'Cam'), false);
	assert.equal(await dsk.toggle('DSK1', 'Cam'), false);
	assert.equal(await dsk.setTie('DSK1', true), false);
	assert.equal(await dsk.getScene('DSK1'), false);
	assert.equal(calls, afterProbe, 'no vendor calls after failed probe');
	assert.deepEqual(dsk.list(), []);
}

// probe with array response + scene/tie controls
{
	const wrc = mockWrc(async (type, data) => {
		if (type === 'CallVendorRequest' && data.requestType === 'get_downstream_keyers') {
			return {
				vendorName: 'downstream-keyer',
				requestType: 'get_downstream_keyers',
				responseData: [{ dsk_name: 'DSK1', scene: 'Logo', tie: false }],
			};
		}
		return { ok: true };
	});
	const dsk = new Dsk(wrc);
	const events = [];
	dsk.on('change', (list) => events.push(list));
	assert.equal(await dsk.probe(), true);
	assert.equal(dsk.available, true);
	assert.equal(dsk.list().length, 1);
	assert.equal(dsk.list()[0].name, 'DSK1');
	assert.equal(dsk.list()[0].scene, 'Logo');
	assert.ok(dsk.rawResponse);

	await dsk.setScene('DSK1', 'Cam');
	const selCall = wrc.calls.find((c) => c.data && c.data.requestType === 'dsk_select_scene');
	assert.equal(selCall.data.vendorName, 'downstream-keyer');
	assert.deepEqual(selCall.data.requestData, { dsk_name: 'DSK1', scene: 'Cam' });
	assert.equal(dsk.list()[0].scene, 'Cam');

	// scene:'' turns the keyer off
	await dsk.setScene('DSK1', '');
	const offCalls = wrc.calls.filter((c) => c.data && c.data.requestType === 'dsk_select_scene');
	assert.deepEqual(offCalls[offCalls.length - 1].data.requestData, { dsk_name: 'DSK1', scene: '' });
	assert.equal(dsk.list()[0].scene, '');

	// toggle off (no scene needed when currently on)
	await dsk.setScene('DSK1', 'Lower');
	await dsk.toggle('DSK1', 'IgnoredWhileOn');
	assert.equal(dsk.list()[0].scene, '');
	await dsk.toggle('DSK1', 'Lower');
	assert.equal(dsk.list()[0].scene, 'Lower');
	await dsk.setScene('DSK1', '');
	await assert.rejects(() => dsk.toggle('DSK1'), /no scene/);
	await dsk.setScene('DSK1', 'Lower');

	// tie
	await dsk.setTie('DSK1', true);
	const tieCall = wrc.calls.find((c) => c.data && c.data.requestType === 'dsk_set_tie');
	assert.deepEqual(tieCall.data.requestData, { dsk_name: 'DSK1', tie: true });
	assert.equal(dsk.list()[0].tie, true);

	assert.ok(events.length > 0);

	// vendor event updates cache
	const before = events.length;
	wrc.emit('VendorEvent', {
		vendorName: 'downstream-keyer',
		eventType: 'dsk_scene_changed',
		eventData: { dsk_name: 'DSK2', dsk_channel: 2, new_scene: 'Score', old_scene: 'Logo' },
	});
	assert.equal(events.length, before + 1);
	const dsk2 = dsk.list().find((d) => d.name === 'DSK2');
	assert.equal(dsk2.scene, 'Score');
	assert.equal(dsk2.channel, 2);
	assert.equal(dsk2.oldScene, 'Logo');

	// unrelated vendor event ignored
	wrc.emit('VendorEvent', { vendorName: 'other', eventType: 'dsk_scene_changed', eventData: { dsk_name: 'DSK2', new_scene: 'X' } });
	assert.equal(dsk.list().find((d) => d.name === 'DSK2').scene, 'Score');

	dsk.dispose();
	assert.equal(wrc.listenerCount('VendorEvent'), 0);
}

// alternate unconfirmed response shapes
{
	const wrcA = mockWrc(async () => ({
		responseData: { responseData: { downstream_keyers: [{ dsk_name: 'A', scene: 'One' }] } },
	}));
	const a = new Dsk(wrcA);
	assert.equal(await a.probe(), true);
	assert.equal(a.list()[0].name, 'A');
	assert.equal(a.list()[0].scene, 'One');

	const wrcB = mockWrc(async () => ({
		responseData: { responseData: { B: { scene: 'Two' }, C: { dsk_name: 'C', current_scene: 'Three' } } },
	}));
	const b = new Dsk(wrcB);
	assert.equal(await b.probe(), true);
	assert.equal(b.list().length, 2);
	assert.equal(b.list().find((d) => d.name === 'B').scene, 'Two');
	assert.equal(b.list().find((d) => d.name === 'C').scene, 'Three');
}

// setScene error surfaces
{
	const wrc = mockWrc(async (type, data) => {
		if (data && data.requestType === 'get_downstream_keyers') return { responseData: [] };
		throw new Error('dsk_select_scene failed');
	});
	const dsk = new Dsk(wrc);
	await dsk.probe();
	await assert.rejects(() => dsk.setScene('DSK1', 'Cam'), /dsk_select_scene failed/);
	assert.ok(dsk.lastError);
}

// probe timeout -> settles unavailable even if wrc.call never resolves
{
	const wrc = mockWrc(() => new Promise(() => {}));
	const dsk = new Dsk(wrc, { probeTimeoutMs: 10 });
	const started = Date.now();
	assert.equal(await dsk.probe(), false);
	assert.equal(dsk.available, false);
	assert.ok(dsk.lastError && /timed out/.test(dsk.lastError.message));
	assert.ok(Date.now() - started < 1000, 'probe settled promptly');
}

// injected timers drive the timeout deterministically and clear the timer
{
	const timers = [];
	const cleared = [];
	const wrc = mockWrc(() => new Promise(() => {}));
	const dsk = new Dsk(wrc, {
		probeTimeoutMs: 1234,
		setTimeout: (fn, ms) => {
			const handle = { fn, ms };
			timers.push(handle);
			return handle;
		},
		clearTimeout: (handle) => { cleared.push(handle); },
	});
	const pending = dsk.probe();
	assert.equal(timers.length, 1);
	assert.equal(timers[0].ms, 1234);
	timers[0].fn();
	assert.equal(await pending, false);
	assert.equal(dsk.available, false);
	assert.ok(/timed out/.test(dsk.lastError.message));
	assert.equal(cleared.length, 1);
	assert.equal(cleared[0], timers[0]);
}

console.log('obs-dsk: ok');
