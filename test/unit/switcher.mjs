import assert from 'node:assert/strict';
import Switcher, { parseRate, clampDurationMs } from '../../js/obs/Switcher.js';

function mockWrc (handlers = {}) {
	const calls = [];
	return {
		calls,
		async call (type, data) {
			calls.push({ type, data });
			if (Object.prototype.hasOwnProperty.call(handlers, type)) {
				const h = handlers[type];
				return typeof h === 'function' ? h(data) : h;
			}
			return {};
		},
	};
}

{
	// s:ff rate parsing
	assert.equal(parseRate('1:15', 30), 1500);
	assert.equal(parseRate('0:15', 30), 500);
	assert.equal(parseRate('2:00', 25), 2000);
	assert.equal(parseRate('0:45', 25), 1800);
	assert.equal(parseRate(1.5), 1500);
	assert.throws(() => parseRate('abc', 30));
	assert.throws(() => parseRate('1:15', 0));
}

{
	assert.equal(clampDurationMs(10), 50);
	assert.equal(clampDurationMs(50), 50);
	assert.equal(clampDurationMs(500), 500);
	assert.equal(clampDurationMs(99999), 20000);
	assert.equal(clampDurationMs(20000), 20000);
	assert.equal(clampDurationMs('nope'), 300);
}

// cut: preview -> program (hard cut)
{
	const wrc = mockWrc({
		GetCurrentPreviewScene: { sceneName: 'Cam2', sceneUuid: 'u-cam2' },
	});
	const sw = new Switcher(wrc);
	await sw.cut();
	assert.deepEqual(wrc.calls[0], { type: 'GetCurrentPreviewScene', data: undefined });
	assert.deepEqual(wrc.calls[1], { type: 'SetCurrentProgramScene', data: { sceneName: 'Cam2' } });
}

// auto -> TriggerStudioModeTransition
{
	const wrc = mockWrc();
	const sw = new Switcher(wrc);
	await sw.auto();
	assert.equal(wrc.calls[0].type, 'TriggerStudioModeTransition');
}

// transition name + clamped duration
{
	const wrc = mockWrc();
	const sw = new Switcher(wrc);
	await sw.setTransition('Fade');
	assert.deepEqual(wrc.calls[0], { type: 'SetCurrentSceneTransition', data: { transitionName: 'Fade' } });
	assert.equal(await sw.setDurationMs(10), 50);
	assert.deepEqual(wrc.calls[1], { type: 'SetCurrentSceneTransitionDuration', data: { transitionDuration: 50 } });
	assert.equal(await sw.setDurationMs(99999), 20000);
	assert.deepEqual(wrc.calls[2], { type: 'SetCurrentSceneTransitionDuration', data: { transitionDuration: 20000 } });
}

// T-bar request shape + unsupported degradation
{
	const wrc = mockWrc();
	const sw = new Switcher(wrc);
	await sw.setTbar(0.4, false);
	assert.deepEqual(wrc.calls[0], { type: 'SetTBarPosition', data: { position: 0.4, release: false } });
	await sw.setTbar(2, true);
	assert.deepEqual(wrc.calls[1], { type: 'SetTBarPosition', data: { position: 1, release: true } });
	assert.equal(sw.tbarSupported, true);
}
{
	let calls = 0;
	const wrc = {
		async call () {
			calls += 1;
			const e = new Error('Unknown request type');
			e.code = 204;
			throw e;
		},
	};
	const sw = new Switcher(wrc);
	await assert.rejects(() => sw.setTbar(0.5), /not supported/);
	assert.equal(sw.tbarSupported, false);
	await assert.rejects(() => sw.setTbar(0.5), /not supported/);
	assert.equal(calls, 1, 'second T-bar call fails fast without calling OBS');
}

// ftbToggle goes to black and back to the previous program scene
{
	const wrc = mockWrc({
		GetCurrentProgramScene: { sceneName: 'Cam1', sceneUuid: 'u-cam1' },
	});
	const sw = new Switcher(wrc, { blackScene: 'Black' });
	assert.equal(await sw.ftbToggle(), true);
	assert.equal(sw.ftbActive, true);
	assert.deepEqual(wrc.calls[0], { type: 'GetCurrentProgramScene', data: undefined });
	assert.deepEqual(wrc.calls[1], { type: 'SetCurrentProgramScene', data: { sceneName: 'Black' } });

	assert.equal(await sw.ftbToggle(), false);
	assert.equal(sw.ftbActive, false);
	assert.deepEqual(wrc.calls[2], { type: 'SetCurrentProgramScene', data: { sceneName: 'Cam1' } });
}

// studioToggle reads then flips
{
	const wrc = mockWrc({ GetStudioModeEnabled: { studioModeEnabled: false } });
	const sw = new Switcher(wrc);
	assert.equal(await sw.studioToggle(), true);
	assert.deepEqual(wrc.calls[1], { type: 'SetStudioModeEnabled', data: { studioModeEnabled: true } });
}
{
	const wrc = mockWrc({ GetStudioModeEnabled: { studioModeEnabled: true } });
	const sw = new Switcher(wrc);
	assert.equal(await sw.studioToggle(), false);
	assert.deepEqual(wrc.calls[1], { type: 'SetStudioModeEnabled', data: { studioModeEnabled: false } });
}

console.log('switcher: ok');
