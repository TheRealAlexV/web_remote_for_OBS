import assert from 'node:assert/strict';
import StatsPoller from '../../js/obs/Stats.js';

const flush = () => new Promise((r) => setImmediate(r));

function makeTimers () {
	let now = 0;
	let nextId = 0;
	const timers = new Map();
	return {
		now: () => now,
		setTimeout (fn, ms) {
			const id = ++nextId;
			timers.set(id, { fn, at: now + (ms || 0) });
			return id;
		},
		clearTimeout (id) {
			timers.delete(id);
		},
		pending () {
			return timers.size;
		},
		advance (ms) {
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
			}
			now = target;
		},
	};
}

// bitrate delta from outputBytes over elapsed time
{
	const timers = makeTimers();
	const calls = [];
	let bytes = 1_000_000;
	const wrc = {
		call (type) {
			calls.push(type);
			if (type === 'GetStats') {
				return Promise.resolve({
					cpuUsage: 12.5,
					memoryUsage: 1024,
					activeFps: 60,
					averageFrameRenderTime: 1.2,
					availableDiskSpace: 55555,
					outputSkippedFrames: 1,
					outputTotalFrames: 100,
					renderSkippedFrames: 0,
					renderTotalFrames: 100,
				});
			}
			if (type === 'GetStreamStatus') {
				return Promise.resolve({
					outputActive: true,
					outputBytes: bytes,
					outputDuration: 5000,
					outputTimecode: '00:00:05.000',
					outputSkippedFrames: 1,
					outputTotalFrames: 100,
				});
			}
			if (type === 'GetRecordStatus') {
				return Promise.resolve({ outputActive: false, outputPaused: false });
			}
			return Promise.reject(new Error('unexpected ' + type));
		},
	};
	const poller = new StatsPoller(wrc, {
		intervalMs: 1000,
		now: timers.now,
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
	});
	const changes = [];
	poller.on('change', (s) => changes.push(s));

	poller.start();
	await flush();
	assert.deepEqual(calls.sort(), ['GetRecordStatus', 'GetStats', 'GetStreamStatus']);
	assert.equal(poller.snapshot.cpu, 12.5);
	assert.equal(poller.snapshot.activeFps, 60);
	assert.equal(poller.snapshot.renderAverageFrameTime, 1.2);
	assert.equal(poller.snapshot.diskSpaceAvailable, 55555);
	assert.equal(poller.snapshot.skippedFrames, 1);
	assert.equal(poller.snapshot.outputBytes, 1_000_000);
	assert.equal(poller.snapshot.streamActive, true);
	assert.equal(poller.snapshot.recordActive, false);
	assert.equal(poller.snapshot.kbps, null, 'first sample has no delta');
	assert.equal(changes.length, 1);
	assert.equal(timers.pending(), 1);

	// +250000 bytes over 1000 ms = 2000 kbps
	bytes = 1_250_000;
	timers.advance(1000);
	await flush();
	assert.equal(poller.snapshot.outputBytes, 1_250_000);
	assert.equal(poller.snapshot.kbps, 2000);
	assert.equal(poller.snapshot.bitrate, 2000);
	assert.equal(changes.length, 2);

	// negative delta (stream restart) -> 0 kbps, never negative
	bytes = 100;
	timers.advance(1000);
	await flush();
	assert.equal(poller.snapshot.kbps, 0);

	poller.stop();
	const count = calls.length;
	assert.equal(timers.pending(), 0);
	timers.advance(10000);
	await flush();
	assert.equal(calls.length, count, 'no polls after stop');
}

// one poll cycle in flight at a time
{
	const timers = makeTimers();
	const calls = [];
	const pending = [];
	const wrc = {
		call (type) {
			calls.push(type);
			return new Promise((resolve) => pending.push({ type, resolve }));
		},
	};
	const poller = new StatsPoller(wrc, {
		intervalMs: 1000,
		now: timers.now,
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
	});
	poller.start();
	await flush();
	assert.equal(calls.length, 3);
	assert.equal(poller.inFlight, true);
	// advance time while requests are pending: no second cycle is started
	timers.advance(5000);
	await flush();
	assert.equal(calls.length, 3);
	assert.equal(timers.pending(), 0, 'next poll scheduled only after settle');

	for (const p of pending) {
		if (p.type === 'GetStats') p.resolve({ cpuUsage: 1 });
		else if (p.type === 'GetStreamStatus') p.resolve({ outputActive: false, outputBytes: 0 });
		else p.resolve({ outputActive: false });
	}
	await flush();
	assert.equal(poller.inFlight, false);
	assert.equal(timers.pending(), 1);
	timers.advance(1000);
	await flush();
	assert.equal(calls.length, 6);
	poller.stop();
}

console.log('obs-stats: ok');
