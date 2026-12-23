import assert from 'node:assert/strict';
import {
	MonitorPool,
	resolveMonitorSource,
	clampMonitorFps,
	clampMonitorWidth,
} from '../../js/surface/tiles/MonitorTile.js';
import {
	normalizeMonitorSourceChoice,
	monitorSourcePatch,
	MONITOR_SOURCE_OPTIONS,
} from '../../js/surface/Inspector.js';

function makeFactory () {
	const instances = [];
	const factory = (opts) => {
		const poller = {
			opts,
			starts: [],
			stopped: 0,
			start (source, o) { this.starts.push({ source, ...o }); },
			stop () { this.stopped += 1; },
			frame (url) { if (opts.onFrame) opts.onFrame(url); },
			error (err) { if (opts.onError) opts.onError(err); },
		};
		instances.push(poller);
		return poller;
	};
	return { factory, instances };
}

function recordingHandlers () {
	const rec = { statuses: [], frames: [], errors: [] };
	return {
		rec,
		handlers: {
			onStatus: (s) => rec.statuses.push(s),
			onFrame: (url) => rec.frames.push(url),
			onError: (err) => rec.errors.push(err),
		},
	};
}

// clamp helpers
assert.equal(clampMonitorFps(0), 0);
assert.equal(clampMonitorFps(3.6), 4);
assert.equal(clampMonitorFps(99), 10);
assert.equal(clampMonitorFps(-4), 0);
assert.equal(clampMonitorFps('', 8), 8);
assert.equal(clampMonitorFps('abc', 8), 8);
assert.equal(clampMonitorFps(8), 8);
assert.equal(clampMonitorWidth(10), 80);
assert.equal(clampMonitorWidth(5000), 1280);
assert.equal(clampMonitorWidth(640), 640);
assert.equal(clampMonitorWidth('bad', 320), 320);

// source resolution
assert.equal(resolveMonitorSource({ style: { source: 'program' } }, { program: { name: 'PGM' } }), 'PGM');
assert.equal(resolveMonitorSource({ style: { source: 'preview' } }, { preview: { name: 'PVW' } }), 'PVW');
assert.equal(resolveMonitorSource({ style: { source: 'program' } }, {}), '');
assert.equal(resolveMonitorSource({ style: { source: 'Cam 1' } }, { program: { name: 'PGM' } }), 'Cam 1');
assert.equal(resolveMonitorSource({ style: {} }, { program: { name: 'PGM' } }), 'PGM');
assert.equal(resolveMonitorSource({ style: { src: 'http://x/a.png' } }, { program: { name: 'PGM' } }), '');
assert.equal(resolveMonitorSource({ style: { monitorSource: 'Mic' } }, {}), 'Mic');
assert.equal(resolveMonitorSource({ monitor: { source: 'Scene A' } }, {}), 'Scene A');
assert.equal(resolveMonitorSource({ style: { source: { name: 'Obj' } } }, {}), 'Obj');

// Inspector monitor source choice (program | preview | custom) + patch shape
assert.deepEqual(MONITOR_SOURCE_OPTIONS.map((o) => o.value), ['program', 'preview', 'custom']);
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: {} }), { choice: 'program', name: '' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { source: 'program' } }), { choice: 'program', name: '' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { source: 'preview' } }), { choice: 'preview', name: '' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { source: 'Cam 1' } }), { choice: 'custom', name: 'Cam 1' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { source: '  Scene A  ' } }), { choice: 'custom', name: 'Scene A' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { monitorSource: 'Alias' } }), { choice: 'custom', name: 'Alias' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', monitor: { source: 'Nested' } }), { choice: 'custom', name: 'Nested' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: { source: '' } }), { choice: 'program', name: '' });
assert.deepEqual(normalizeMonitorSourceChoice(null), { choice: 'program', name: '' });
assert.deepEqual(monitorSourcePatch({}, 'program', ''), { style: { source: 'program' } });
assert.deepEqual(monitorSourcePatch({}, 'preview', 'ignored'), { style: { source: 'preview' } });
assert.deepEqual(monitorSourcePatch({}, 'custom', '  Cam 2  '), { style: { source: 'Cam 2' } });
assert.equal(monitorSourcePatch({}, 'custom', '   '), null);
assert.equal(monitorSourcePatch({}, 'custom', undefined), null);
// Round-trip: a custom patch classifies back to the same custom source.
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: monitorSourcePatch({}, 'custom', 'Scene B').style }), { choice: 'custom', name: 'Scene B' });
assert.deepEqual(normalizeMonitorSourceChoice({ type: 'monitor', style: monitorSourcePatch({}, 'preview', '').style }), { choice: 'preview', name: '' });

// pool lifecycle with a fake poller
{
	const { factory, instances } = makeFactory();
	let fps = 8;
	let width = 320;
	const state = { program: { name: 'Scene A' }, preview: { name: 'Scene B' } };
	const pool = new MonitorPool({
		createPoller : factory,
		getFps       : () => fps,
		getWidth     : () => width,
		getSource    : (tile) => resolveMonitorSource(tile, state),
	});
	const tile = { id: 'mon1', style: { source: 'program' } };
	const a = recordingHandlers();
	const token = pool.attach(tile, a.handlers);

	// Inactive (edit / remote mode): no poller runs, idle status only.
	assert.equal(instances.length, 0);
	assert.equal(a.rec.statuses.at(-1), 'idle');
	assert.equal(pool.active, false);

	pool.setActive(true);
	assert.equal(instances.length, 1);
	assert.deepEqual(instances[0].starts, [{ source: 'Scene A', fps: 8, width: 320 }]);
	assert.equal(a.rec.statuses.at(-1), 'live');

	instances[0].frame('data:image/jpeg;base64,AAA');
	assert.deepEqual(a.rec.frames, ['data:image/jpeg;base64,AAA']);

	// Program scene change on state sync restarts the poller with the new source.
	state.program.name = 'Scene C';
	pool.sync();
	assert.equal(instances.length, 2);
	assert.equal(instances[0].stopped, 1);
	assert.deepEqual(instances[1].starts, [{ source: 'Scene C', fps: 8, width: 320 }]);

	// Width change restarts; fps change restarts.
	width = 640;
	pool.sync();
	assert.equal(instances.length, 3);
	assert.deepEqual(instances[2].starts, [{ source: 'Scene C', fps: 8, width: 640 }]);
	fps = 5;
	pool.sync();
	assert.equal(instances.length, 4);
	assert.deepEqual(instances[3].starts, [{ source: 'Scene C', fps: 5, width: 640 }]);

	// fps 0 = monitors off: stops poller, no new poller, off status.
	fps = 0;
	pool.sync();
	assert.equal(instances.length, 4);
	assert.equal(instances[3].stopped, 1);
	assert.equal(a.rec.statuses.at(-1), 'off');
	assert.equal(pool._entries.size, 1);

	// Back on.
	fps = 8;
	pool.sync();
	assert.equal(instances.length, 5);
	assert.equal(a.rec.statuses.at(-1), 'live');

	// Error state is non-fatal and recovers on the next frame.
	const boom = new Error('screenshot failed');
	instances[4].error(boom);
	assert.equal(a.rec.statuses.at(-1), 'error');
	assert.equal(a.rec.errors.at(-1), boom);
	instances[4].frame('data:image/jpeg;base64,BBB');
	assert.equal(a.rec.statuses.at(-1), 'live');
	assert.equal(a.rec.frames.at(-1), 'data:image/jpeg;base64,BBB');

	// Late frame/error from a stopped poller is ignored.
	instances[3].frame('data:image/jpeg;base64,STALE');
	instances[3].error(new Error('late'));
	assert.equal(a.rec.frames.at(-1), 'data:image/jpeg;base64,BBB');
	assert.equal(a.rec.errors.length, 1);

	// At most one poller per tile: second handler on same tile shares it.
	const b = recordingHandlers();
	const tokenB = pool.attach(tile, b.handlers);
	assert.equal(instances.length, 5);
	instances[4].frame('data:image/jpeg;base64,CCC');
	assert.equal(a.rec.frames.at(-1), 'data:image/jpeg;base64,CCC');
	assert.equal(b.rec.frames.at(-1), 'data:image/jpeg;base64,CCC');

	// Leaving the page / editing mode: inactive stops pollers.
	pool.setActive(false);
	assert.equal(instances[4].stopped, 1);
	assert.equal(a.rec.statuses.at(-1), 'idle');

	// Destroy clears entries; detach is safe.
	token.detach();
	tokenB.detach();
	assert.equal(pool._entries.size, 0);
	pool.destroy();

	// Re-attach after leaving recreates the poller on re-activation.
	pool.setActive(true);
	const c = recordingHandlers();
	const tokenC = pool.attach({ id: 'mon2', style: { source: 'preview' } }, c.handlers);
	assert.equal(instances.length, 6);
	assert.deepEqual(instances[5].starts, [{ source: 'Scene B', fps: 8, width: 640 }]);

	// Unbound / empty source: no-source placeholder, no poller.
	state.preview.name = '';
	pool.sync();
	assert.equal(c.rec.statuses.at(-1), 'no-source');
	tokenC.detach();
	assert.equal(pool._entries.size, 0);
	pool.destroy();
}

// Inspector-style tile update restarts polling on the new live source.
{
	const { factory, instances } = makeFactory();
	const state = { program: { name: 'PGM' }, preview: { name: 'PVW' } };
	const pool = new MonitorPool({
		createPoller : factory,
		getFps       : () => 8,
		getWidth     : () => 320,
		getSource    : (tile) => resolveMonitorSource(tile, state),
	});
	pool.setActive(true);
	const tile = { id: 'mon-upd', style: { source: 'program' } };
	const token = pool.attach(tile, recordingHandlers().handlers);
	assert.deepEqual(instances[0].starts, [{ source: 'PGM', fps: 8, width: 320 }]);
	token.update({ ...tile, style: monitorSourcePatch(tile, 'preview', '').style });
	assert.equal(instances[0].stopped, 1);
	assert.deepEqual(instances[1].starts, [{ source: 'PVW', fps: 8, width: 320 }]);
	token.update({ ...tile, style: monitorSourcePatch(tile, 'custom', 'Cam 9').style });
	assert.equal(instances[1].stopped, 1);
	assert.deepEqual(instances[2].starts, [{ source: 'Cam 9', fps: 8, width: 320 }]);
	token.detach();
	pool.destroy();
}

// Factory failure and missing factory surface an error state instead of throwing.
{
	const pool = new MonitorPool({
		createPoller: () => { throw new Error('factory blew up'); },
		getFps: () => 8,
		getWidth: () => 320,
		getSource: () => 'Scene A',
	});
	const h = recordingHandlers();
	const token = pool.attach({ id: 'm', style: {} }, h.handlers);
	pool.setActive(true);
	assert.equal(h.rec.statuses.at(-1), 'error');
	assert.equal(h.rec.errors.at(-1).message, 'factory blew up');
	token.detach();
	pool.destroy();

	const noFactory = new MonitorPool({ getSource: () => 'Scene A' });
	const h2 = recordingHandlers();
	const t2 = noFactory.attach({ id: 'm2', style: {} }, h2.handlers);
	noFactory.setActive(true);
	assert.equal(h2.rec.statuses.at(-1), 'error');
	t2.detach();
	noFactory.destroy();
}

console.log('gap-monitors: ok');
