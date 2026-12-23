import assert from 'node:assert/strict';
import MonitorPoller from '../../js/obs/Monitors.js';

const flush = () => new Promise((r) => setImmediate(r));

function makeTimers () {
	let now = 0;
	let nextId = 0;
	const timers = new Map();
	const delays = [];
	return {
		delays,
		now: () => now,
		setTimeout (fn, ms) {
			const id = ++nextId;
			timers.set(id, { fn, at: now + ms });
			delays.push(ms);
			return id;
		},
		clearTimeout (id) {
			timers.delete(id);
		},
		pending () {
			return timers.size;
		},
		async advance (ms) {
			const target = now + ms;
			for (;;) {
				let bestId = null;
				let bestAt = Infinity;
				for (const [id, t] of timers) {
					if (t.at <= target && t.at < bestAt) {
						bestAt = t.at;
						bestId = id;
					}
				}
				if (bestId === null) break;
				const t = timers.get(bestId);
				timers.delete(bestId);
				now = t.at;
				t.fn();
				await flush();
			}
			now = target;
			await flush();
		},
	};
}

function makeVisibility (hidden = false) {
	const listeners = new Set();
	return {
		hidden,
		addEventListener (type, fn) {
			if (type === 'visibilitychange') listeners.add(fn);
		},
		removeEventListener (type, fn) {
			if (type === 'visibilitychange') listeners.delete(fn);
		},
		dispatch () {
			for (const fn of [...listeners]) fn();
		},
		listenerCount () {
			return listeners.size;
		},
	};
}

// one request in flight; ticks while pending are skipped
{
	const calls = [];
	const pending = [];
	const wrc = {
		call (type, data) {
			calls.push({ type, data });
			return new Promise((resolve, reject) => pending.push({ resolve, reject }));
		},
	};
	const frames = [];
	const timers = makeTimers();
	const poller = new MonitorPoller(wrc, {
		onFrame: (u) => frames.push(u),
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
		visibility: null,
	});
	poller.start('Cam1', { fps: 8, width: 320 });
	assert.equal(poller.options.intervalMs, 125);
	await timers.advance(0);
	assert.equal(calls.length, 1);
	assert.deepEqual(calls[0], {
		type: 'GetSourceScreenshot',
		data: { sourceName: 'Cam1', imageFormat: 'jpg', imageWidth: 320 },
	});

	// two more intervals pass while the first request is still pending -> no new calls
	await timers.advance(125);
	await timers.advance(125);
	assert.equal(calls.length, 1, 'no overlapping screenshot request');

	pending[0].resolve({ imageData: 'data:image/jpeg;base64,AAA' });
	await flush();
	assert.deepEqual(frames, ['data:image/jpeg;base64,AAA']);
	assert.equal(poller.inFlight, false);

	// next tick now fires a fresh request, with optional height
	poller.start('Cam1', { fps: 8, width: 320, height: 180 });
	await timers.advance(0);
	const last = calls[calls.length - 1];
	assert.deepEqual(last.data, { sourceName: 'Cam1', imageFormat: 'jpg', imageWidth: 320, imageHeight: 180 });

	// stop() ignores late results
	poller.stop();
	assert.equal(timers.pending(), 0);
	const framesBefore = frames.length;
	pending[pending.length - 1].resolve({ imageData: 'data:image/jpeg;base64,LATE' });
	await flush();
	assert.equal(frames.length, framesBefore, 'late result after stop ignored');
	assert.equal(timers.pending(), 0);
}

// fps capped at 10
{
	const calls = [];
	const timers = makeTimers();
	const poller = new MonitorPoller(
		{ call: (type, data) => { calls.push({ type, data }); return Promise.resolve({ imageData: 'x' }); } },
		{ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, visibility: null },
	);
	poller.start('Cam', { fps: 30 });
	assert.equal(poller.options.fps, 10);
	assert.equal(poller.options.intervalMs, 100);
	await timers.advance(0);
	assert.equal(calls.length, 1);
	await timers.advance(100);
	assert.equal(calls.length, 2);
	await timers.advance(100);
	assert.equal(calls.length, 3);
	poller.stop();
}

// pauses while hidden, resumes when visible
{
	const calls = [];
	const timers = makeTimers();
	const visibility = makeVisibility(true);
	const poller = new MonitorPoller(
		{ call: (type, data) => { calls.push({ type, data }); return Promise.resolve({ imageData: 'x' }); } },
		{ setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout, visibility },
	);
	poller.start('Cam', { fps: 8 });
	assert.equal(timers.pending(), 0, 'hidden start does not schedule');
	await timers.advance(500);
	assert.equal(calls.length, 0);

	visibility.hidden = false;
	visibility.dispatch();
	await timers.advance(0);
	assert.equal(calls.length, 1);

	// page hides: scheduled timer cleared, no calls while hidden
	visibility.hidden = true;
	visibility.dispatch();
	assert.equal(timers.pending(), 0);
	await timers.advance(1000);
	assert.equal(calls.length, 1);

	visibility.hidden = false;
	visibility.dispatch();
	await timers.advance(0);
	assert.equal(calls.length, 2);

	poller.stop();
	assert.equal(visibility.listenerCount(), 0);
}

console.log('obs-monitors: ok');
