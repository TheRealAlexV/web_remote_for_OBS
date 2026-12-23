import assert from 'node:assert/strict';
import SwitcherPane, { formatRate, normalizeScenes, normalizeTransitions } from '../../js/views/SwitcherPane.js';
import { parseRate, clampDurationMs } from '../../js/obs/Switcher.js';

// formatRate -> parseRate round trips at 30 fps for frame-aligned durations.
{
	for (const ms of [300, 1000, 1500, 2000, 20000]) {
		const text = formatRate(ms, 30);
		const back = parseRate(text, 30);
		assert.equal(back, ms, `round trip ${ms}ms via ${text}`);
	}
	assert.equal(formatRate(1500, 30), '1:15');
	assert.equal(formatRate(300, 30), '0:09');
	assert.equal(formatRate(20000, 30), '20:00');
	assert.equal(formatRate(0, 30), '0:00');
	assert.equal(formatRate(50, 30), '0:02'); // frames are integral in s:ff
	assert.equal(parseRate(formatRate(50, 30), 30), 67);
	assert.equal(formatRate(NaN, 30), '0:09'); // falls back to DEFAULT_DURATION_MS
	assert.equal(parseRate(formatRate(1500, 30), 30), 1500);
}

// Non-default fps (Switcher.parseRate accepts an fps argument).
{
	assert.equal(formatRate(1800, 25), '1:20');
	assert.equal(parseRate(formatRate(1800, 25), 25), 1800);
	assert.equal(parseRate('1:20', 25), 1800);
}

// Rate input is clamped to OBS's accepted 50..20000 ms range.
{
	assert.equal(clampDurationMs(parseRate('0:00', 30)), 50);
	assert.equal(clampDurationMs(parseRate('99:00', 30)), 20000);
	assert.equal(clampDurationMs(parseRate('1:15', 30)), 1500);
	assert.equal(clampDurationMs(parseRate(formatRate(20000, 30), 30)), 20000);
	assert.throws(() => parseRate('nonsense', 30));
	assert.throws(() => parseRate('1:15', 0));
}

// normalizeScenes handles strings, OBS scene objects, Maps and duplicates.
{
	assert.deepEqual(normalizeScenes(['A', 'B']), ['A', 'B']);
	assert.deepEqual(normalizeScenes([{ sceneName: 'Main' }, { sceneName: 'Slides' }]), ['Main', 'Slides']);
	assert.deepEqual(normalizeScenes([{ name: 'Named' }, 'Named', { sceneName: 'Other' }]), ['Named', 'Other']);
	assert.deepEqual(normalizeScenes(new Map([['k', { sceneName: 'Mapped' }]])), ['Mapped']);
	assert.deepEqual(normalizeScenes(null), []);
	assert.deepEqual(normalizeScenes(undefined), []);
	assert.deepEqual(normalizeScenes([null, {}, '', { sceneName: '' }, 'Ok']), ['Ok']);
}

// GetSceneTransitionList response parsing (obs-websocket 5.x shape).
{
	const response = {
		transitions: [
			{ transitionName: 'Fade', transitionType: 'fade', transitionDuration: 300 },
			{ transitionName: 'Cut', transitionType: 'cut' },
			{ transitionName: 'Fade' },
			{ name: 'Slide' },
			'StringStinger',
			{ transitionName: '' },
			null,
		],
		currentSceneTransitionName: 'Fade',
	};
	assert.deepEqual(normalizeTransitions(response), ['Fade', 'Cut', 'Slide', 'StringStinger']);
	assert.deepEqual(normalizeTransitions({ responseData: response }), ['Fade', 'Cut', 'Slide', 'StringStinger']);
	assert.deepEqual(normalizeTransitions({ responseData: { responseData: response } }), ['Fade', 'Cut', 'Slide', 'StringStinger']);
	assert.deepEqual(normalizeTransitions(null), []);
	assert.deepEqual(normalizeTransitions(undefined), []);
	assert.deepEqual(normalizeTransitions({ transitions: 'bad' }), []);
	assert.deepEqual(normalizeTransitions({ transitions: [{ transitionName: '' }, {}] }), []);
}

// DSK probe: a hung probe times out, retries once, then settles unavailable.
{
	const dsk = {
		available: null,
		lastError: null,
		calls: 0,
		probe () {
			this.calls += 1;
			return new Promise(() => {}); // never settles
		},
	};
	const pane = new SwitcherPane({ dsk, probeTimeoutMs: 10, connected: false });
	await pane._probeDsk();
	assert.equal(dsk.calls, 2, 'one retry after timeout');
	assert.equal(pane._probing, false, '_probing cleared after timeout');
	assert.equal(pane._dskProbeState, 'unavailable');
	assert.ok(pane._dskProbeError && /timed out/.test(pane._dskProbeError.message));
	assert.equal(dsk.available, false);
	assert.ok(dsk.lastError && /timed out/.test(dsk.lastError.message));
}

// DSK probe: first attempt stalls, retry succeeds -> ok state.
{
	const dsk = {
		available: null,
		lastError: null,
		calls: 0,
		probe () {
			this.calls += 1;
			if (this.calls === 1)
				return new Promise(() => {});
			this.available = true;
			return Promise.resolve(true);
		},
	};
	const pane = new SwitcherPane({ dsk, probeTimeoutMs: 10 });
	await pane._probeDsk();
	assert.equal(dsk.calls, 2);
	assert.equal(pane._probing, false);
	assert.equal(pane._dskProbeState, 'ok');
	assert.equal(pane._dskProbeError, null);
}

// DSK probe: synchronous probe throw is caught, retried, and settled.
{
	const dsk = {
		available: null,
		lastError: null,
		calls: 0,
		probe () {
			this.calls += 1;
			throw new Error('boom');
		},
	};
	const pane = new SwitcherPane({ dsk, probeTimeoutMs: 10 });
	await pane._probeDsk();
	assert.equal(dsk.calls, 2);
	assert.equal(pane._probing, false);
	assert.equal(pane._dskProbeState, 'unavailable');
	assert.equal(dsk.available, false);
	assert.ok(/boom/.test(dsk.lastError.message));
}

console.log('views-switcher: ok');
