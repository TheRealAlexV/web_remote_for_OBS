/**
 * Unit tests for ActionRegistry, obsAdapter and the gate behaviour.
 *
 *	node test/unit/actions.mjs
 */

import ActionRegistry, { ACTION_TIMEOUT_MS, CONFIRM_ARM_MS, HOLD_MS } from '../../js/actions/ActionRegistry.js';
import * as obsAdapter from '../../js/actions/obsAdapter.js';
import * as httpAdapter from '../../js/actions/httpAdapter.js';

const tests = [];

function test (name, fn) {
	tests.push({ name, fn });
}

function canon (value) {
	if (Array.isArray(value))
		return `[${value.map(canon).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canon(value[key])}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

function eq (actual, expected, what) {
	const a = canon(actual);
	const b = canon(expected);
	if (a !== b)
		throw new Error(`${what}: expected ${b}, got ${a}`);
}

function ok (condition, what) {
	if (!condition)
		throw new Error(what);
}

function includes (haystack, needle, what) {
	if (!String(haystack).includes(needle))
		throw new Error(`${what}: expected ${JSON.stringify(haystack)} to include ${JSON.stringify(needle)}`);
}

function mockWrc (responder) {
	const calls = [];
	const wrc = {
		calls,
		async call (requestType, requestData) {
			calls.push({ requestType, requestData });
			if (typeof responder === 'function') {
				const value = await responder(requestType, requestData);
				if (value !== undefined)
					return value;
			}
			return {};
		},
		async safeCall (requestType, requestData) {
			try {
				return await wrc.call(requestType, requestData);
			} catch {
				return null;
			}
		},
	};
	return wrc;
}

function makeCtx (overrides = {}) {
	const wrc = overrides.wrc || mockWrc();
	const flags = { flashed: [], toasts: [], armed: [] };
	const ctx = {
		wrc,
		settings: { lock: false, screenshotDir: '/tmp/ctrlbox-shots', ...(overrides.settings || {}) },
		endpoints: overrides.endpoints,
		vars: overrides.vars || {},
		toast: (msg, level) => { flags.toasts.push({ msg, level }); },
		flash: (tileId, okFlag) => { flags.flashed.push({ tileId, ok: okFlag }); },
		setArmed: (tileId, armed) => { flags.armed.push({ tileId, armed }); },
		tile: overrides.tile !== undefined ? overrides.tile : { id: 't1', label: 'Tile 1' },
		now: overrides.now,
		setTimeout: overrides.setTimeout,
		clearTimeout: overrides.clearTimeout,
		sleep: overrides.sleep,
		holdMs: overrides.holdMs,
		pressStartedAt: overrides.pressStartedAt,
		fetch: overrides.fetch,
		state: overrides.state,
		req: overrides.req,
	};
	return { ctx, wrc, flags };
}

async function flush () {
	for (let i = 0; i < 4; i++)
		await Promise.resolve();
	await new Promise((resolve) => setImmediate(resolve));
}

function createClock (start = 0) {
	let time = start;
	let nextId = 0;
	const timers = new Map();
	const clock = {
		now: () => time,
		setTimeout: (fn, ms) => {
			const id = ++nextId;
			timers.set(id, { at: time + Number(ms || 0), fn });
			return id;
		},
		clearTimeout: (id) => { timers.delete(id); },
		pending: () => timers.size,
		flush: async () => {
			await Promise.resolve();
			await Promise.resolve();
			await new Promise((resolve) => setImmediate(resolve));
		},
		advance: async (ms) => {
			const end = time + ms;
			for (let guard = 0; guard < 10000; guard++) {
				let next = null;
				for (const [id, timer] of timers) {
					if (timer.at <= end && (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id)))
						next = { id, timer };
				}
				if (!next)
					break;
				timers.delete(next.id);
				time = next.timer.at;
				next.timer.fn();
				await clock.flush();
			}
			time = end;
			await clock.flush();
		},
	};
	return clock;
}

function obsRegistry () {
	const registry = new ActionRegistry();
	registry.registerAdapter(obsAdapter);
	registry.registerAdapter(httpAdapter);
	return registry;
}

// --- OBS action -> request table --------------------------------------------

const OBS_TABLE = [
	{
		name: 'scene.program uuid preferred',
		action: { type: 'scene.program', params: { sceneUuid: 'su-1', sceneName: 'Ignored' } },
		request: 'SetCurrentProgramScene',
		data: { sceneUuid: 'su-1' },
	},
	{
		name: 'scene.program name fallback',
		action: { type: 'scene.program', params: { sceneName: 'Main' } },
		request: 'SetCurrentProgramScene',
		data: { sceneName: 'Main' },
	},
	{
		name: 'scene.preview uuid preferred',
		action: { type: 'scene.preview', params: { sceneUuid: 'su-2', sceneName: 'Ignored' } },
		request: 'SetCurrentPreviewScene',
		data: { sceneUuid: 'su-2' },
	},
	{
		name: 'scene.preview name fallback',
		action: { type: 'scene.preview', params: { sceneName: 'Preview' } },
		request: 'SetCurrentPreviewScene',
		data: { sceneName: 'Preview' },
	},
	{
		name: 'switcher.cut default hotkey',
		action: { type: 'switcher.cut', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'OBSBasic.QuickTransition.1' },
	},
	{
		name: 'switcher.cut override hotkey',
		action: { type: 'switcher.cut', params: { hotkeyName: 'My.Cut', contextName: 'OBSBasic' } },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'My.Cut', contextName: 'OBSBasic' },
	},
	{
		name: 'switcher.auto',
		action: { type: 'switcher.auto', params: {} },
		request: 'TriggerStudioModeTransition',
		data: {},
	},
	{
		name: 'switcher.tbar default release',
		action: { type: 'switcher.tbar', params: { position: 0.4 } },
		request: 'SetTBarPosition',
		data: { position: 0.4, release: true },
	},
	{
		name: 'switcher.tbar release false',
		action: { type: 'switcher.tbar', params: { position: 1, release: false } },
		request: 'SetTBarPosition',
		data: { position: 1, release: false },
	},
	{
		name: 'switcher.ftb default hotkey',
		action: { type: 'switcher.ftb', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'OBSBasic.QuickTransition.3' },
	},
	{
		name: 'studio.toggle explicit true',
		action: { type: 'studio.toggle', params: { enabled: true } },
		request: 'SetStudioModeEnabled',
		data: { studioModeEnabled: true },
	},
	{
		name: 'studio.toggle explicit false',
		action: { type: 'studio.toggle', params: { enabled: false } },
		request: 'SetStudioModeEnabled',
		data: { studioModeEnabled: false },
	},
	{
		name: 'transition.set',
		action: { type: 'transition.set', params: { transitionName: 'Fade' } },
		request: 'SetCurrentSceneTransition',
		data: { transitionName: 'Fade' },
	},
	{
		name: 'transition.duration',
		action: { type: 'transition.duration', params: { durationMs: 500 } },
		request: 'SetCurrentSceneTransitionDuration',
		data: { transitionDuration: 500 },
	},
	{
		name: 'stream.toggle',
		action: { type: 'stream.toggle', params: {} },
		request: 'ToggleStream',
		data: {},
	},
	{
		name: 'record.toggle',
		action: { type: 'record.toggle', params: {} },
		request: 'ToggleRecord',
		data: {},
	},
	{
		name: 'record.pause',
		action: { type: 'record.pause', params: {} },
		request: 'ToggleRecordPause',
		data: {},
	},
	{
		name: 'replay.save',
		action: { type: 'replay.save', params: {} },
		request: 'SaveReplayBuffer',
		data: {},
	},
	{
		name: 'vcam.toggle',
		action: { type: 'vcam.toggle', params: {} },
		request: 'ToggleVirtualCam',
		data: {},
	},
	{
		name: 'input.mute toggle by name',
		action: { type: 'input.mute', params: { inputName: 'Mic' } },
		request: 'ToggleInputMute',
		data: { inputName: 'Mic' },
	},
	{
		name: 'input.mute set muted true by uuid',
		action: { type: 'input.mute', params: { inputUuid: 'iu-1', inputName: 'Ignored', muted: true } },
		request: 'SetInputMute',
		data: { inputUuid: 'iu-1', inputMuted: true },
	},
	{
		name: 'input.mute set muted false',
		action: { type: 'input.mute', params: { inputName: 'Mic', muted: false } },
		request: 'SetInputMute',
		data: { inputName: 'Mic', inputMuted: false },
	},
	{
		name: 'input.volume multiplier default',
		action: { type: 'input.volume', params: { inputName: 'Mic', volume: 0.5 } },
		request: 'SetInputVolume',
		data: { inputName: 'Mic', inputVolumeMul: 0.5 },
	},
	{
		name: 'input.volume decibels',
		action: { type: 'input.volume', params: { inputUuid: 'iu-2', volume: -6, unit: 'db' } },
		request: 'SetInputVolume',
		data: { inputUuid: 'iu-2', inputVolumeDb: -6 },
	},
	{
		name: 'input.monitorType monitorOnly',
		action: { type: 'input.monitorType', params: { inputName: 'Mic', monitorType: 'monitorOnly' } },
		request: 'SetInputAudioMonitorType',
		data: { inputName: 'Mic', monitorType: 'OBS_MONITORING_TYPE_MONITOR_ONLY' },
	},
	{
		name: 'input.monitorType monitorAndOutput',
		action: { type: 'input.monitorType', params: { inputName: 'Mic', monitorType: 'monitorAndOutput' } },
		request: 'SetInputAudioMonitorType',
		data: { inputName: 'Mic', monitorType: 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT' },
	},
	{
		name: 'input.monitorType none',
		action: { type: 'input.monitorType', params: { inputName: 'Mic', monitorType: 'none' } },
		request: 'SetInputAudioMonitorType',
		data: { inputName: 'Mic', monitorType: 'OBS_MONITORING_TYPE_NONE' },
	},
	{
		name: 'filter.enabled name source',
		action: { type: 'filter.enabled', params: { sourceName: 'Cam', filterName: 'Blur', enabled: true } },
		request: 'SetSourceFilterEnabled',
		data: { sourceName: 'Cam', filterName: 'Blur', filterEnabled: true },
	},
	{
		name: 'filter.enabled uuid source',
		action: { type: 'filter.enabled', params: { sourceUuid: 'su-3', filterName: 'Blur', enabled: false } },
		request: 'SetSourceFilterEnabled',
		data: { sourceUuid: 'su-3', filterName: 'Blur', filterEnabled: false },
	},
	{
		name: 'text.set',
		action: { type: 'text.set', params: { inputName: 'Title', text: 'Hello' } },
		request: 'SetInputSettings',
		data: { inputName: 'Title', inputSettings: { text: 'Hello' }, overlay: true },
	},
	{
		name: 'media.action restart',
		action: { type: 'media.action', params: { inputName: 'Vid', action: 'restart' } },
		request: 'TriggerMediaInputAction',
		data: { inputName: 'Vid', mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART' },
	},
	{
		name: 'media.action play default',
		action: { type: 'media.action', params: { inputName: 'Vid' } },
		request: 'TriggerMediaInputAction',
		data: { inputName: 'Vid', mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY' },
	},
	{
		name: 'sceneItem.enabled show',
		action: { type: 'sceneItem.enabled', params: { sceneName: 'Main', sceneItemId: 7, enabled: true } },
		request: 'SetSceneItemEnabled',
		data: { sceneName: 'Main', sceneItemId: 7, sceneItemEnabled: true },
	},
	{
		name: 'sceneItem.enabled hide by uuid',
		action: { type: 'sceneItem.enabled', params: { sceneUuid: 'su-4', sceneItemId: 8, enabled: false } },
		request: 'SetSceneItemEnabled',
		data: { sceneUuid: 'su-4', sceneItemId: 8, sceneItemEnabled: false },
	},
	{
		name: 'projector.open source with monitor',
		action: { type: 'projector.open', params: { kind: 'source', sourceName: 'Cam', monitorIndex: 2 } },
		request: 'OpenSourceProjector',
		data: { sourceName: 'Cam', monitorIndex: 2 },
	},
	{
		name: 'projector.open source default windowed',
		action: { type: 'projector.open', params: { sourceUuid: 'su-5' } },
		request: 'OpenSourceProjector',
		data: { sourceUuid: 'su-5' },
	},
	{
		name: 'projector.open program mix',
		action: { type: 'projector.open', params: { kind: 'program', monitorIndex: 1 } },
		request: 'OpenVideoMixProjector',
		data: { videoMixType: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_PROGRAM', monitorIndex: 1 },
	},
	{
		name: 'projector.open preview mix',
		action: { type: 'projector.open', params: { kind: 'preview' } },
		request: 'OpenVideoMixProjector',
		data: { videoMixType: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_PREVIEW' },
	},
	{
		name: 'projector.open multiview',
		action: { type: 'projector.open', params: { kind: 'multiview' } },
		request: 'OpenVideoMixProjector',
		data: { videoMixType: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_MULTIVIEW' },
	},
	{
		name: 'screenshot.save settings directory png default',
		action: { type: 'screenshot.save', params: { sourceName: 'Cam', filename: 'shot.png' } },
		request: 'SaveSourceScreenshot',
		data: { sourceName: 'Cam', imageFilePath: '/tmp/ctrlbox-shots/shot.png', imageFormat: 'png' },
	},
	{
		name: 'screenshot.save explicit directory and format',
		action: { type: 'screenshot.save', params: { sourceUuid: 'su-6', format: 'jpg', filename: 'a.jpg', directory: '/srv/out/' } },
		request: 'SaveSourceScreenshot',
		data: { sourceUuid: 'su-6', imageFilePath: '/srv/out/a.jpg', imageFormat: 'jpg' },
	},
	{
		name: 'hotkey.trigger',
		action: { type: 'hotkey.trigger', params: { hotkeyName: 'OBSBasic.StartStreaming', contextName: 'OBSBasic' } },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'OBSBasic.StartStreaming', contextName: 'OBSBasic' },
	},
	{
		name: 'dsk.on',
		action: { type: 'dsk.on', params: { dskName: 'DSK1', scene: 'Main' } },
		request: 'CallVendorRequest',
		data: { vendorName: 'downstream-keyer', requestType: 'dsk_select_scene', requestData: { dsk_name: 'DSK1', scene: 'Main' } },
	},
	{
		name: 'dsk.off',
		action: { type: 'dsk.off', params: { dskName: 'DSK1' } },
		request: 'CallVendorRequest',
		data: { vendorName: 'downstream-keyer', requestType: 'dsk_select_scene', requestData: { dsk_name: 'DSK1', scene: '' } },
	},
	{
		name: 'dsk.tie',
		action: { type: 'dsk.tie', params: { dskName: 'DSK1', tie: true } },
		request: 'CallVendorRequest',
		data: { vendorName: 'downstream-keyer', requestType: 'dsk_set_tie', requestData: { dsk_name: 'DSK1', tie: true } },
	},
	{
		name: 'autopilot.start default hotkey',
		action: { type: 'autopilot.start', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'CtrlBox.Autopilot.Start' },
	},
	{
		name: 'autopilot.stop default hotkey',
		action: { type: 'autopilot.stop', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'CtrlBox.Autopilot.Stop' },
	},
	{
		name: 'timer.start default hotkey',
		action: { type: 'timer.start', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'CtrlBox.Timer.Start' },
	},
	{
		name: 'timer.stop default hotkey',
		action: { type: 'timer.stop', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'CtrlBox.Timer.Stop' },
	},
	{
		name: 'timer.reset default hotkey',
		action: { type: 'timer.reset', params: {} },
		request: 'TriggerHotkeyByName',
		data: { hotkeyName: 'CtrlBox.Timer.Reset' },
	},
	{
		name: 'raw with requestData object',
		action: { type: 'raw', params: { requestType: 'GetVersion', requestData: { a: 1 } } },
		request: 'GetVersion',
		data: { a: 1 },
	},
	{
		name: 'raw with requestData JSON string',
		action: { type: 'raw', params: { requestType: 'SetInputMute', requestData: '{"inputName":"Mic","inputMuted":true}' } },
		request: 'SetInputMute',
		data: { inputName: 'Mic', inputMuted: true },
	},
	{
		name: 'raw with no requestData',
		action: { type: 'raw', params: { requestType: 'GetStats' } },
		request: 'GetStats',
		data: {},
	},
];

for (const row of OBS_TABLE) {
	test(`obs table: ${row.name}`, async () => {
		const { ctx, wrc, flags } = makeCtx({ tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
		const registry = obsRegistry();
		const result = await registry.run({ adapter: 'obs', ...row.action }, ctx);
		ok(result.ok, `${row.name} failed: ${JSON.stringify(result)}`);
		eq(wrc.calls.length, 1, `${row.name} call count`);
		eq(wrc.calls[0].requestType, row.request, `${row.name} requestType`);
		eq(wrc.calls[0].requestData, row.data, `${row.name} requestData`);
		eq(flags.flashed, [{ tileId: 't1', ok: true }], `${row.name} flash`);
	});
}

test('obs: dsk.toggle reads vendor keyer then selects scene or empty', async () => {
	const wrc = mockWrc((type, data) => {
		if (type === 'CallVendorRequest' && data.requestType === 'get_downstream_keyer')
			return { responseData: { dsk_name: 'DSK1', scene: '' } };
		return { ok: true };
	});
	const { ctx } = makeCtx({ wrc, tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'dsk.toggle', params: { dskName: 'DSK1', scene: 'Cam' } }, ctx);
	ok(result.ok, 'dsk.toggle ok');
	eq(wrc.calls.map((c) => c.requestType), ['CallVendorRequest', 'CallVendorRequest'], 'dsk.toggle calls');
	eq(wrc.calls[0].requestData, {
		vendorName: 'downstream-keyer',
		requestType: 'get_downstream_keyer',
		requestData: { dsk_name: 'DSK1' },
	}, 'dsk.toggle read payload');
	eq(wrc.calls[1].requestData, {
		vendorName: 'downstream-keyer',
		requestType: 'dsk_select_scene',
		requestData: { dsk_name: 'DSK1', scene: 'Cam' },
	}, 'dsk.toggle on payload');

	const wrcOn = mockWrc((type, data) => {
		if (type === 'CallVendorRequest' && data.requestType === 'get_downstream_keyer')
			return { responseData: { DSK1: { scene: 'Logo' } } };
		return { ok: true };
	});
	const { ctx: ctx2 } = makeCtx({ wrc: wrcOn, tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const result2 = await registry.run({ adapter: 'obs', type: 'dsk.toggle', params: { dskName: 'DSK1', scene: 'Cam' } }, ctx2);
	ok(result2.ok, 'dsk.toggle on->off ok');
	eq(wrcOn.calls[1].requestData, {
		vendorName: 'downstream-keyer',
		requestType: 'dsk_select_scene',
		requestData: { dsk_name: 'DSK1', scene: '' },
	}, 'dsk.toggle off payload');
});

test('obs: dsk.on requires scene and dsk actions validate dskName', async () => {
	const wrc = mockWrc();
	const { ctx } = makeCtx({ wrc, tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const noScene = await registry.run({ adapter: 'obs', type: 'dsk.on', params: { dskName: 'DSK1' } }, ctx);
	eq(noScene.ok, false, 'dsk.on without scene fails');
	includes(noScene.error, 'scene required', 'dsk.on scene error');
	eq(wrc.calls.length, 0, 'dsk.on missing scene makes no call');

	const noName = await registry.run({ adapter: 'obs', type: 'dsk.off', params: {} }, ctx);
	eq(noName.ok, false, 'dsk.off without dskName fails');
	includes(noName.error, 'dskName', 'dsk.off dskName error');
	eq(wrc.calls.length, 0, 'dsk.off missing name makes no call');
});

test('obs: dsk.active feedback polls vendor get_downstream_keyer', async () => {
	const wrc = mockWrc((type, data) => {
		if (type === 'CallVendorRequest' && data.requestType === 'get_downstream_keyer')
			return { responseData: { dsk_name: 'DSK1', scene: 'Logo' } };
		return {};
	});
	const active = await obsAdapter.readFeedback('dsk.active', { dskName: 'DSK1' }, { wrc });
	eq(active, true, 'dsk.active on');
	eq(wrc.calls.length, 1, 'dsk.active single call');
	eq(wrc.calls[0].requestType, 'CallVendorRequest', 'dsk.active request');
	eq(wrc.calls[0].requestData, {
		vendorName: 'downstream-keyer',
		requestType: 'get_downstream_keyer',
		requestData: { dsk_name: 'DSK1' },
	}, 'dsk.active payload');

	const wrcOff = mockWrc(() => ({ responseData: { scene: '' } }));
	eq(await obsAdapter.readFeedback('dsk.active', { dskName: 'DSK1' }, { wrc: wrcOff }), false, 'dsk.active off');
});

test('obs: studio.toggle without enabled reads then toggles', async () => {
	const wrc = mockWrc((type) => (type === 'GetStudioModeEnabled' ? { studioModeEnabled: false } : {}));
	const { ctx } = makeCtx({ wrc, tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'studio.toggle', params: {} }, ctx);
	ok(result.ok, 'studio.toggle ok');
	eq(wrc.calls.map((c) => c.requestType), ['GetStudioModeEnabled', 'SetStudioModeEnabled'], 'studio.toggle calls');
	eq(wrc.calls[1].requestData, { studioModeEnabled: true }, 'studio.toggle next state');
});

test('obs: missing target returns clear error without calling OBS', async () => {
	const { ctx, wrc, flags } = makeCtx({ tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'scene.program', params: {} }, ctx);
	eq(result.ok, false, 'missing target ok');
	includes(result.error, 'sceneUuid or sceneName', 'missing target error');
	eq(wrc.calls.length, 0, 'missing target no calls');
	eq(flags.flashed, [{ tileId: 't1', ok: false }], 'missing target flash false');
	eq(flags.toasts.length, 1, 'missing target toast');
	eq(flags.toasts[0].level, 'error', 'missing target toast level');
});

test('obs: screenshot without configured directory fails clearly', async () => {
	const { ctx } = makeCtx({ settings: { lock: false, screenshotDir: undefined }, tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'screenshot.save', params: { sourceName: 'Cam' } }, ctx);
	eq(result.ok, false, 'screenshot missing dir ok');
	includes(result.error, 'screenshotDir', 'screenshot missing dir error');
});

test('obs: unknown action type is an error result', async () => {
	const { ctx } = makeCtx({ tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'nope.nope', params: {} }, ctx);
	eq(result.ok, false, 'unknown type ok');
	includes(result.error, 'Unknown OBS action', 'unknown type error');
});

test('registry: unknown adapter reports error and flashes false', async () => {
	const { ctx, flags } = makeCtx();
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'ghost', type: 'x', params: {} }, ctx);
	eq(result.ok, false, 'unknown adapter ok');
	includes(result.error, 'Unknown adapter', 'unknown adapter error');
	eq(flags.flashed, [{ tileId: 't1', ok: false }], 'unknown adapter flash');
});

// --- reporting -----------------------------------------------------------------

test('reporting: success flashes ok and only toasts when adapter returns a message', async () => {
	const registry = new ActionRegistry();
	registry.registerAdapter({
		id: 'probe', label: 'Probe', actions: [{ type: 'quiet', label: 'Quiet', params: [], feedback: [] }, { type: 'loud', label: 'Loud', params: [], feedback: [] }],
		async run (action) {
			return action.type === 'loud' ? { ok: true, toast: 'Done' } : { ok: true };
		},
	});
	const { ctx, flags } = makeCtx();
	const quiet = await registry.run({ adapter: 'probe', type: 'quiet', params: {} }, ctx);
	ok(quiet.ok, 'quiet ok');
	eq(flags.flashed, [{ tileId: 't1', ok: true }], 'quiet flash');
	eq(flags.toasts, [], 'quiet no toast');
	const loud = await registry.run({ adapter: 'probe', type: 'loud', params: {} }, ctx);
	ok(loud.ok, 'loud ok');
	eq(flags.toasts, [{ msg: 'Done', level: 'success' }], 'loud toast');
});

test('reporting: thrown adapter error flashes false and toasts error text', async () => {
	const registry = new ActionRegistry();
	registry.registerAdapter({
		id: 'probe', label: 'Probe', actions: [{ type: 'boom', label: 'Boom', params: [], feedback: [] }],
		async run () { throw new Error('exploded'); },
	});
	const { ctx, flags } = makeCtx();
	const result = await registry.run({ adapter: 'probe', type: 'boom', params: {} }, ctx);
	eq(result.ok, false, 'thrown ok');
	eq(result.error, 'exploded', 'thrown error');
	eq(flags.flashed, [{ tileId: 't1', ok: false }], 'thrown flash');
	eq(flags.toasts, [{ msg: 'exploded', level: 'error' }], 'thrown toast');
});

// --- LOCK gate ---------------------------------------------------------------

test('lock gate: settings.lock refuses a lockable tile before the adapter runs', async () => {
	const { ctx, wrc, flags } = makeCtx({ settings: { lock: true } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'scene.program', params: { sceneName: 'Main' } }, ctx);
	eq(result.ok, false, 'locked ok');
	eq(result.refused, true, 'locked refused');
	eq(result.gate, 'lock', 'locked gate');
	includes(result.error, 'locked', 'locked error');
	eq(wrc.calls.length, 0, 'locked no adapter call');
	eq(flags.flashed, [], 'locked no flash');
	eq(flags.toasts, [], 'locked no toast');
});

test('lock gate: tile lockable:false and safety.lockable:false bypass the lock', async () => {
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'scene.program', params: { sceneName: 'Main' } };

	const a = makeCtx({ settings: { lock: true }, tile: { id: 't1', label: 'T', lockable: false } });
	const ra = await registry.run(action, a.ctx);
	ok(ra.ok, 'lockable:false executes');
	eq(a.wrc.calls.length, 1, 'lockable:false call');

	const b = makeCtx({ settings: { lock: true }, tile: { id: 't1', label: 'T', safety: { lockable: false } } });
	const rb = await registry.run(action, b.ctx);
	ok(rb.ok, 'safety.lockable:false executes');
	eq(b.wrc.calls.length, 1, 'safety.lockable:false call');

	const c = makeCtx({ settings: { lock: false } });
	const rc = await registry.run(action, c.ctx);
	ok(rc.ok, 'lock false executes');
});

async function checkLockGate (registry) {
	const { ctx } = makeCtx({ settings: { lock: true } });
	const result = await registry.run({ adapter: 'obs', type: 'scene.program', params: { sceneName: 'Main' } }, ctx);
	if (!(result.ok === false && result.refused === true && result.gate === 'lock'))
		throw new Error('lock gate did not refuse');
}

test('lock gate: mutation check — removing the lock gate makes the lock test fail', async () => {
	await checkLockGate(obsRegistry());
	let caught = false;
	const mutated = obsRegistry();
	mutated.gates.lock = false;
	try {
		await checkLockGate(mutated);
	} catch {
		caught = true;
	}
	ok(caught, 'lock mutation was not detected');
});

// --- CONFIRM gate: twoClick ---------------------------------------------------

test('twoClick: first press arms, second press within 3000 ms executes', async () => {
	const clock = createClock(1000);
	const { ctx, wrc, flags } = makeCtx({
		tile: { id: 't1', label: 'Stream' },
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'stream.toggle', params: {} };

	const first = await registry.run(action, ctx);
	eq(first.ok, true, 'first press ok');
	eq(first.pending, true, 'first press pending');
	eq(first.armed, true, 'first press armed');
	eq(first.gate, 'confirm', 'first press gate');
	eq(first.expiresInMs, CONFIRM_ARM_MS, 'arm window');
	eq(CONFIRM_ARM_MS, 3000, 'arm window ms');
	eq(wrc.calls.length, 0, 'first press does not call OBS');
	eq(flags.armed, [{ tileId: 't1', armed: true }], 'first press setArmed');
	eq(flags.flashed, [], 'first press no flash');

	await clock.advance(2000);
	const second = await registry.run(action, ctx);
	ok(second.ok, 'second press ok');
	eq(second.pending, undefined, 'second press not pending');
	eq(wrc.calls.length, 1, 'second press executes');
	eq(wrc.calls[0].requestType, 'ToggleStream', 'second press request');
	eq(flags.armed, [{ tileId: 't1', armed: true }, { tileId: 't1', armed: false }], 'second press clears arm');
	eq(flags.flashed, [{ tileId: 't1', ok: true }], 'second press flash');
	eq(clock.pending(), 0, 'auto-clear timer cleared on second press');
});

test('twoClick: clock boundary 3000 ms executes, 3001 ms re-arms', async () => {
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'stream.toggle', params: {} };

	let now = 1000;
	const makeManual = () => {
		const built = makeCtx({
			tile: { id: 'tb', label: 'Stream' },
			now: () => now,
			setTimeout: () => 'handle',
			clearTimeout: () => {},
		});
		return built;
	};

	const a = makeManual();
	await registry.run(action, a.ctx);
	now = 4000; // exactly 3000 ms later
	const boundary = await registry.run(action, a.ctx);
	ok(boundary.ok, 'boundary second press ok');
	eq(boundary.pending, undefined, 'boundary executes');
	eq(a.wrc.calls.length, 1, 'boundary executes OBS call');

	now = 5000;
	const b = makeManual();
	const first = await registry.run(action, b.ctx);
	eq(first.pending, true, 're-arm first press');
	now = 8001; // 3001 ms later
	const expired = await registry.run(action, b.ctx);
	eq(expired.pending, true, 'expired press re-arms instead of executing');
	eq(b.wrc.calls.length, 0, 'expired press does not execute');
	eq(b.flags.armed, [{ tileId: 'tb', armed: true }, { tileId: 'tb', armed: false }, { tileId: 'tb', armed: true }], 'expired press clears then re-arms');
});

test('twoClick: auto-clear timer fires after 3000 ms', async () => {
	const clock = createClock(0);
	const { ctx, flags } = makeCtx({
		tile: { id: 't1', label: 'Stream' },
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'stream.toggle', params: {} };
	const first = await registry.run(action, ctx);
	eq(first.pending, true, 'first press pending');
	await clock.advance(CONFIRM_ARM_MS);
	eq(flags.armed, [{ tileId: 't1', armed: true }, { tileId: 't1', armed: false }], 'timer auto-clears arm');
	eq(clock.pending(), 0, 'no timer left after auto-clear');
	const again = await registry.run(action, ctx);
	eq(again.pending, true, 'press after auto-clear arms again');
});

test('confirm override: tile safety none bypasses the action default twoClick', async () => {
	const { ctx, wrc } = makeCtx({ tile: { id: 't1', label: 'T', safety: { confirm: 'none' } } });
	const registry = obsRegistry();
	const result = await registry.run({ adapter: 'obs', type: 'raw', params: { requestType: 'GetVersion' } }, ctx);
	ok(result.ok, 'override ok');
	eq(wrc.calls.length, 1, 'override executes first press');
});

test('confirm: raw defaults to twoClick', async () => {
	const clock = createClock();
	const { ctx, wrc } = makeCtx({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'raw', params: { requestType: 'GetVersion' } };
	const first = await registry.run(action, ctx);
	eq(first.pending, true, 'raw default twoClick arms');
	eq(wrc.calls.length, 0, 'raw first press no call');
	const second = await registry.run(action, ctx);
	ok(second.ok, 'raw second press ok');
	eq(wrc.calls.length, 1, 'raw second press call');
});

async function checkTwoClickGate (registry) {
	const clock = createClock();
	const { ctx } = makeCtx({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	const result = await registry.run({ adapter: 'obs', type: 'stream.toggle', params: {} }, ctx);
	if (!(result.pending === true && result.armed === true && result.gate === 'confirm'))
		throw new Error('twoClick did not arm on the first press');
}

test('twoClick: mutation check — removing the confirm gate makes the twoClick test fail', async () => {
	await checkTwoClickGate(obsRegistry());
	let caught = false;
	const mutated = obsRegistry();
	mutated.gates.confirm = false;
	try {
		await checkTwoClickGate(mutated);
	} catch {
		caught = true;
	}
	ok(caught, 'twoClick mutation was not detected');
});

// --- CONFIRM gate: hold -------------------------------------------------------

test('hold: needs 600 ms using pressStartedAt and clock', async () => {
	eq(HOLD_MS, 600, 'hold window ms');
	const registry = obsRegistry();
	const action = { adapter: 'obs', type: 'stream.toggle', params: {} };
	const tile = { id: 'th', label: 'Hold', safety: { confirm: 'hold' } };

	const short = makeCtx({ tile, now: () => 1000, pressStartedAt: 401 });
	const refused = await registry.run(action, short.ctx);
	eq(refused.ok, false, 'short hold refused');
	eq(refused.refused, true, 'short hold refused flag');
	eq(refused.gate, 'confirm', 'short hold gate');
	eq(refused.confirm, 'hold', 'short hold confirm');
	eq(refused.heldMs, 599, 'short hold measured');
	eq(refused.requiredMs, 600, 'short hold required');
	includes(refused.error, '600', 'short hold error');
	eq(short.wrc.calls.length, 0, 'short hold no OBS call');

	const long = makeCtx({ tile, now: () => 1000, pressStartedAt: 400 });
	const passed = await registry.run(action, long.ctx);
	ok(passed.ok, '600 ms hold executes');
	eq(long.wrc.calls.length, 1, 'long hold calls OBS');

	const exact = makeCtx({ tile, holdMs: 600 });
	const passed2 = await registry.run(action, exact.ctx);
	ok(passed2.ok, 'holdMs 600 executes');
	const short2 = makeCtx({ tile, holdMs: 599 });
	const refused2 = await registry.run(action, short2.ctx);
	eq(refused2.ok, false, 'holdMs 599 refused');
});

async function checkHoldGate (registry) {
	const { ctx } = makeCtx({ tile: { id: 'th', label: 'Hold', safety: { confirm: 'hold' } }, holdMs: 0 });
	const result = await registry.run({ adapter: 'obs', type: 'stream.toggle', params: {} }, ctx);
	if (!(result.ok === false && result.refused === true && result.confirm === 'hold' && result.heldMs === 0))
		throw new Error('hold gate did not refuse');
}

test('hold: mutation check — removing the confirm gate makes the hold test fail', async () => {
	await checkHoldGate(obsRegistry());
	let caught = false;
	const mutated = obsRegistry();
	mutated.gates.confirm = false;
	try {
		await checkHoldGate(mutated);
	} catch {
		caught = true;
	}
	ok(caught, 'hold mutation was not detected');
});

// --- timeout ------------------------------------------------------------------

test('timeout: slow adapter is cut off at 8000 ms and reported', async () => {
	eq(ACTION_TIMEOUT_MS, 8000, 'timeout ms');
	const clock = createClock();
	const registry = new ActionRegistry();
	let adapterCalls = 0;
	registry.registerAdapter({
		id: 'slow', label: 'Slow', actions: [{ type: 'wait', label: 'Wait', params: [], feedback: [] }],
		async run () {
			adapterCalls += 1;
			await new Promise((resolve) => clock.setTimeout(resolve, 9000));
			return { ok: true, late: true };
		},
	});
	const { ctx, flags } = makeCtx({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	const pending = registry.run({ adapter: 'slow', type: 'wait', params: {} }, ctx);
	await clock.advance(9000);
	const result = await pending;
	eq(adapterCalls, 1, 'adapter started once');
	eq(result.ok, false, 'timeout ok false');
	eq(result.timeout, true, 'timeout flag');
	includes(result.error, '8000', 'timeout error text');
	eq(flags.flashed, [{ tileId: 't1', ok: false }], 'timeout flash false');
	eq(flags.toasts.length, 1, 'timeout toast');
	eq(flags.toasts[0].level, 'error', 'timeout toast level');
});

test('timeout: a fast success clears the timer', async () => {
	const clock = createClock();
	const registry = new ActionRegistry();
	registry.registerAdapter({
		id: 'fast', label: 'Fast', actions: [{ type: 'go', label: 'Go', params: [], feedback: [] }],
		async run () { return { ok: true }; },
	});
	const { ctx } = makeCtx({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	const result = await registry.run({ adapter: 'fast', type: 'go', params: {} }, ctx);
	ok(result.ok, 'fast ok');
	eq(clock.pending(), 0, 'timeout timer cleared');
});

async function checkTimeoutGate (registry) {
	const clock = createClock();
	registry.registerAdapter({
		id: 'slow', label: 'Slow', actions: [{ type: 'wait', label: 'Wait', params: [], feedback: [] }],
		async run () {
			await new Promise((resolve) => clock.setTimeout(resolve, 9000));
			return { ok: true };
		},
	});
	const { ctx } = makeCtx({ now: clock.now, setTimeout: clock.setTimeout, clearTimeout: clock.clearTimeout });
	const pending = registry.run({ adapter: 'slow', type: 'wait', params: {} }, ctx);
	await flush();
	await clock.advance(9000);
	const result = await pending;
	if (!(result.ok === false && result.timeout === true))
		throw new Error('timeout gate did not fire');
}

test('timeout: mutation check — removing the timeout gate makes the timeout test fail', async () => {
	await checkTimeoutGate(new ActionRegistry());
	let caught = false;
	const mutated = new ActionRegistry();
	mutated.gates.timeout = false;
	try {
		await checkTimeoutGate(mutated);
	} catch {
		caught = true;
	}
	ok(caught, 'timeout mutation was not detected');
});

// --- runSequence --------------------------------------------------------------

function sequenceRegistry (order, sleeps) {
	const registry = new ActionRegistry();
	registry.registerAdapter({
		id: 'seq', label: 'Seq',
		actions: [
			{ type: 'a', label: 'A', params: [], feedback: [] },
			{ type: 'b', label: 'B', params: [], feedback: [] },
			{ type: 'fail', label: 'Fail', params: [], feedback: [] },
		],
		async run (action) {
			order.push(action.type);
			if (action.type === 'fail')
				return { ok: false, error: 'nope' };
			return { ok: true };
		},
	});
	return registry;
}

test('sequence: honours delayMs between steps and returns results', async () => {
	const order = [];
	const sleeps = [];
	const registry = sequenceRegistry(order, sleeps);
	const { ctx } = makeCtx();
	ctx.sleep = async (ms) => { sleeps.push(ms); };
	const result = await registry.runSequence([
		{ adapter: 'seq', type: 'a', params: {}, delayMs: 100 },
		{ adapter: 'seq', type: 'b', params: {}, delayMs: 250 },
		{ adapter: 'seq', type: 'a', params: {} },
	], ctx);
	eq(result.ok, true, 'sequence ok');
	eq(result.results.length, 3, 'sequence result count');
	eq(order, ['a', 'b', 'a'], 'sequence order');
	eq(sleeps, [100, 250], 'delayMs after each step except the last');
	eq(result.results.every((entry) => entry.ok === true), true, 'all step results ok');
});

test('sequence: stops on first error and does not sleep after it', async () => {
	const order = [];
	const sleeps = [];
	const registry = sequenceRegistry(order, sleeps);
	const { ctx, flags } = makeCtx();
	ctx.sleep = async (ms) => { sleeps.push(ms); };
	const result = await registry.runSequence([
		{ adapter: 'seq', type: 'a', params: {}, delayMs: 50 },
		{ adapter: 'seq', type: 'fail', params: {}, delayMs: 50 },
		{ adapter: 'seq', type: 'b', params: {} },
	], ctx);
	eq(result.ok, false, 'sequence failed ok');
	eq(result.error, 'nope', 'sequence error');
	eq(result.failedIndex, 1, 'sequence failedIndex');
	eq(result.results.length, 2, 'sequence stopped results');
	eq(order, ['a', 'fail'], 'sequence stopped order');
	eq(sleeps, [50], 'sleep only after the successful first step');
	eq(flags.flashed, [{ tileId: 't1', ok: true }, { tileId: 't1', ok: false }], 'each step flashes');
});

test('sequence: a lock refusal stops the sequence with a clear error', async () => {
	const order = [];
	const registry = sequenceRegistry(order, []);
	const { ctx } = makeCtx({ settings: { lock: true } });
	const result = await registry.runSequence([
		{ adapter: 'seq', type: 'a', params: {} },
		{ adapter: 'seq', type: 'b', params: {} },
	], ctx);
	eq(result.ok, false, 'locked sequence ok');
	eq(result.failedIndex, 0, 'locked sequence failedIndex');
	includes(result.error, 'locked', 'locked sequence error');
	eq(order, [], 'locked sequence did not run');
});

// --- describe() ---------------------------------------------------------------

test('describe(): complete JSON-friendly metadata for every action and feedback type', async () => {
	const registry = obsRegistry();
	const meta = registry.describe();
	const text = JSON.stringify(meta);
	ok(typeof text === 'string' && text.length > 0, 'describe JSON serialisable');
	eq(meta.adapters.map((adapter) => adapter.id), ['obs', 'http'], 'adapter ids');
	const obs = meta.adapters.find((adapter) => adapter.id === 'obs');
	const http = meta.adapters.find((adapter) => adapter.id === 'http');
	eq(obs.label, 'OBS Studio', 'obs label');
	eq(http.label, 'HTTP', 'http label');

	const allowedTypes = new Set(['string', 'number', 'boolean', 'select', 'json', 'color']);
	const checkParam = (param, where) => {
		ok(typeof param.name === 'string' && param.name.length > 0, `${where} param name`);
		ok(typeof param.label === 'string' && param.label.length > 0, `${where} param label`);
		ok(allowedTypes.has(param.type), `${where} param type ${param.type}`);
		if (param.type === 'select')
			ok(Array.isArray(param.options), `${where} select ${param.name} options`);
	};
	for (const adapter of meta.adapters) {
		const seen = new Set();
		for (const action of adapter.actions) {
			ok(typeof action.type === 'string' && action.type, `${adapter.id} action type`);
			ok(!seen.has(action.type), `${adapter.id} duplicate action ${action.type}`);
			seen.add(action.type);
			ok(typeof action.label === 'string' && action.label, `${adapter.id}.${action.type} label`);
			ok(['none', 'twoClick', 'hold'].includes(action.confirm), `${adapter.id}.${action.type} confirm`);
			ok(Array.isArray(action.params), `${adapter.id}.${action.type} params`);
			for (const param of action.params)
				checkParam(param, `${adapter.id}.${action.type}`);
			ok(Array.isArray(action.feedback), `${adapter.id}.${action.type} feedback`);
			for (const entry of action.feedback) {
				ok(typeof entry.type === 'string' && entry.type, `${adapter.id}.${action.type} feedback type`);
				ok(typeof entry.label === 'string' && entry.label, `${adapter.id}.${action.type} feedback label`);
				ok(Array.isArray(entry.params), `${adapter.id}.${action.type} feedback params`);
				for (const param of entry.params)
					checkParam(param, `${adapter.id}.${action.type} feedback ${entry.type}`);
			}
		}
	}

	const expectedObsActions = [
		'scene.program', 'scene.preview', 'switcher.cut', 'switcher.auto', 'switcher.tbar', 'switcher.ftb',
		'studio.toggle', 'transition.set', 'transition.duration', 'stream.toggle', 'record.toggle',
		'record.pause', 'replay.save', 'vcam.toggle', 'input.mute', 'input.volume', 'input.monitorType',
		'filter.enabled', 'text.set', 'media.action', 'sceneItem.enabled', 'projector.open',
		'screenshot.save', 'hotkey.trigger', 'dsk.on', 'dsk.off', 'dsk.toggle', 'dsk.tie', 'autopilot.start',
		'autopilot.stop', 'timer.start', 'timer.stop', 'timer.reset', 'raw',
	];
	const obsTypes = new Set(obs.actions.map((action) => action.type));
	for (const type of expectedObsActions)
		ok(obsTypes.has(type), `describe missing obs action ${type}`);

	const expectedFeedback = [
		'scene.isProgram', 'scene.isPreview', 'stream.active', 'record.active', 'record.paused',
		'vcam.active', 'input.muted', 'input.volume', 'input.level', 'filter.enabled',
		'sceneItem.enabled', 'studio.enabled', 'stats.cpu', 'stats.fps', 'stats.memory',
		'stats.availableDiskSpace', 'stats.averageFrameRenderTime', 'stats.renderSkippedFrames',
		'stats.outputSkippedFrames', 'dsk.active',
	];
	const describedFeedback = new Set();
	for (const action of [...obs.actions, ...http.actions]) {
		for (const entry of action.feedback)
			describedFeedback.add(entry.type);
	}
	for (const type of expectedFeedback)
		ok(describedFeedback.has(type), `describe missing feedback ${type}`);

	const lookup = (adapter, type) => adapter.actions.find((action) => action.type === type);
	eq(lookup(obs, 'stream.toggle').confirm, 'twoClick', 'stream.toggle default confirm');
	eq(lookup(obs, 'raw').confirm, 'twoClick', 'raw default confirm');
	eq(lookup(obs, 'scene.program').confirm, 'none', 'scene.program default confirm');
	eq(lookup(obs, 'scene.program').params.map((param) => param.name), ['sceneUuid', 'sceneName'], 'scene.program params');
	eq(lookup(obs, 'raw').params.map((param) => param.name), ['requestType', 'requestData'], 'raw params');
	ok(lookup(obs, 'input.volume').params.some((param) => param.name === 'unit' && param.type === 'select'), 'input.volume unit select');
	ok(lookup(obs, 'transition.duration').params[0].required === true, 'duration required');

	const httpRequest = lookup(http, 'request');
	ok(httpRequest, 'http request action');
	eq(httpRequest.params.map((param) => param.name), ['endpoint', 'method', 'path', 'query', 'headers', 'body', 'expect'], 'http params');
	eq(httpRequest.params.find((param) => param.name === 'method').type, 'select', 'http method select');
	const poll = httpRequest.feedback.find((entry) => entry.type === 'poll');
	ok(poll, 'http poll feedback described');
	eq(poll.params.map((param) => param.name), ['endpoint', 'path', 'jsonPath', 'everyMs'], 'http poll params');
});

// --- runner -------------------------------------------------------------------

let passed = 0;
let failures = 0;

for (const { name, fn } of tests) {
	try {
		await fn();
		passed += 1;
		console.log(`ok ${name}`);
	} catch (err) {
		failures += 1;
		console.error(`FAIL ${name}: ${err && err.stack ? err.stack : err}`);
	}
}

if (failures) {
	console.error(`${failures} check(s) failed, ${passed} passed`);
	process.exit(1);
}

console.log(`actions: ${passed} checks passed`);
