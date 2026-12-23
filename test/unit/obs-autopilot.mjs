import assert from 'node:assert/strict';
import Autopilot from '../../js/obs/Autopilot.js';

function makeTimers () {
	let now = 0;
	let nextId = 0;
	const timers = new Map();
	return {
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

function makeWrc () {
	const calls = [];
	const listeners = new Map();
	return {
		calls,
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
		call (type, data) {
			calls.push({ type, data });
			return Promise.resolve({});
		},
	};
}

// plain cycling + stop
{
	const timers = makeTimers();
	const wrc = makeWrc();
	const auto = new Autopilot(wrc, { dwellMs: 1000, setTimeout: timers.setTimeout, clearTimeout: timers.clearTimeout });
	const changes = [];
	auto.on('change', (s) => changes.push(s));

	auto.start(['A', 'B', 'C']);
	assert.deepEqual(wrc.calls[0], { type: 'SetCurrentProgramScene', data: { sceneName: 'A' } });
	assert.equal(auto.status().active, true);
	assert.equal(auto.status().scene, 'A');
	assert.equal(auto.status().index, 0);

	timers.advance(1000);
	assert.equal(wrc.calls[1].data.sceneName, 'B');
	timers.advance(1000);
	assert.equal(wrc.calls[2].data.sceneName, 'C');
	timers.advance(1000);
	assert.equal(wrc.calls[3].data.sceneName, 'A');
	assert.equal(auto.status().cycles, 1);

	assert.ok(changes.length >= 4);

	auto.stop();
	assert.equal(auto.status().active, false);
	assert.equal(auto.status().scene, null);
	assert.equal(timers.pending(), 0);
	timers.advance(5000);
	assert.equal(wrc.calls.length, 4, 'no switches after stop');
}

// waitMediaEnd: dwell armed only after event or max-wait safety cap
{
	const timers = makeTimers();
	const wrc = makeWrc();
	const auto = new Autopilot(wrc, {
		dwellMs: 500,
		waitMediaEnd: true,
		maxWaitMs: 2000,
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
	});
	auto.start(['A', 'B']);
	assert.equal(wrc.calls.length, 1);
	assert.equal(wrc.calls[0].data.sceneName, 'A');
	assert.equal(auto.status().waitingMedia, true);
	assert.equal(wrc.listenerCount('MediaInputPlaybackEnded'), 1);

	// while waiting for media, dwell time alone does not advance
	timers.advance(500);
	assert.equal(wrc.calls.length, 1);

	// media ends -> dwell armed
	wrc.emit('MediaInputPlaybackEnded', { inputName: 'Clip' });
	assert.equal(auto.status().waitingMedia, false);
	assert.equal(wrc.listenerCount('MediaInputPlaybackEnded'), 0);
	timers.advance(500);
	assert.equal(wrc.calls.length, 2);
	assert.equal(wrc.calls[1].data.sceneName, 'B');
	assert.equal(auto.status().waitingMedia, true);

	// no media event -> max-wait safety cap releases the wait
	timers.advance(2000);
	assert.equal(auto.status().waitingMedia, false);
	timers.advance(500);
	assert.equal(wrc.calls.length, 3);
	assert.equal(wrc.calls[2].data.sceneName, 'A');

	auto.stop();
	assert.equal(timers.pending(), 0);
	assert.equal(wrc.listenerCount('MediaInputPlaybackEnded'), 0);
	assert.equal(auto.status().waitingMedia, false);
}

// stop during media wait cleans listeners and timers
{
	const timers = makeTimers();
	const wrc = makeWrc();
	const auto = new Autopilot(wrc, {
		dwellMs: 500,
		waitMediaEnd: true,
		setTimeout: timers.setTimeout,
		clearTimeout: timers.clearTimeout,
	});
	auto.start(['A', 'B']);
	assert.equal(wrc.listenerCount('MediaInputPlaybackEnded'), 1);
	auto.stop();
	assert.equal(wrc.listenerCount('MediaInputPlaybackEnded'), 0);
	assert.equal(timers.pending(), 0);
	// stray event after stop does nothing
	wrc.emit('MediaInputPlaybackEnded', {});
	timers.advance(10000);
	assert.equal(wrc.calls.length, 1);
	assert.throws(() => auto.start([]), /empty/);
}

console.log('obs-autopilot: ok');
