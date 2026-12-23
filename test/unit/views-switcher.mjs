import assert from 'node:assert/strict';
import { formatRate, normalizeScenes } from '../../js/views/SwitcherPane.js';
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

console.log('views-switcher: ok');
