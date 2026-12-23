import assert from 'node:assert/strict';
import ShowTimer, { formatTime } from '../../js/obs/ShowTimer.js';

function harness (options) {
	let now = 0;
	let tickFn = null;
	let nextId = 0;
	const ticks = [];
	let finishes = 0;
	const timer = new ShowTimer({
		...options,
		now: () => now,
		setInterval (fn) {
			tickFn = fn;
			return ++nextId;
		},
		clearInterval () {
			tickFn = null;
		},
		onTick: (s) => ticks.push(s),
		onFinish: () => { finishes += 1; },
	});
	return {
		timer,
		ticks,
		finishCount: () => finishes,
		hasInterval: () => tickFn !== null,
		advance (ms) {
			now += ms;
			if (tickFn) tickFn();
		},
	};
}

// count-down from 60
{
	const h = harness({ seconds: 60, countDown: true, tickMs: 250 });
	assert.equal(formatTime(0), '00:00');
	assert.equal(formatTime(59), '00:59');
	assert.equal(formatTime(3661), '1:01:01');

	assert.equal(h.timer.remainingSeconds(), 60);
	assert.equal(h.timer.start(), true);
	assert.equal(h.ticks[h.ticks.length - 1], '01:00');
	assert.equal(h.hasInterval(), true);

	h.advance(5000);
	assert.equal(h.timer.remainingSeconds(), 55);
	assert.equal(h.ticks[h.ticks.length - 1], '00:55');

	// stop pauses and keeps time
	assert.equal(h.timer.stop(), true);
	assert.equal(h.hasInterval(), false);
	assert.equal(h.timer.remainingSeconds(), 55);
	assert.equal(h.timer.toggle(), true);
	assert.equal(h.timer.running, true);
	h.advance(55000);
	assert.equal(h.timer.remainingSeconds(), 0);
	assert.equal(h.timer.running, false);
	assert.equal(h.timer.finished, true);
	assert.equal(h.ticks[h.ticks.length - 1], '00:00');
	assert.equal(h.finishCount(), 1);
	assert.equal(h.timer.start(), false, 'finished countdown does not restart without reset');
	h.timer.reset();
	assert.equal(h.timer.remainingSeconds(), 60);
	assert.equal(h.timer.finished, false);
	assert.equal(h.timer.start(), true);
	assert.equal(h.timer.toggle(), false);
	assert.equal(h.timer.running, false);
}

// count-up
{
	const h = harness({ seconds: 0, countDown: false });
	assert.equal(h.timer.countDown, false);
	h.timer.start();
	assert.equal(h.ticks[h.ticks.length - 1], '00:00');
	h.advance(12000);
	assert.equal(h.timer.elapsedSeconds(), 12);
	assert.equal(h.timer.remainingSeconds(), 12);
	assert.equal(h.ticks[h.ticks.length - 1], '00:12');
	h.timer.reset();
	assert.equal(h.timer.elapsedSeconds(), 0);
	assert.equal(h.ticks[h.ticks.length - 1], '00:00');
	h.timer.reset(30);
	assert.equal(h.timer.remainingSeconds(), 0);
	h.timer.destroy();
	assert.equal(h.hasInterval(), false);
}

console.log('obs-showtimer: ok');
