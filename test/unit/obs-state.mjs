import assert from 'node:assert/strict';
import ObsState from '../../js/obs/ObsState.js';

function mockWrc (responses = {}) {
	const handlers = new Map();
	const calls = [];
	return {
		calls,
		handlers,
		on (type, fn) {
			if (!handlers.has(type)) handlers.set(type, new Set());
			handlers.get(type).add(fn);
		},
		off (type, fn) {
			const set = handlers.get(type);
			if (set) set.delete(fn);
		},
		emit (type, data) {
			for (const fn of [...(handlers.get(type) || [])]) fn(data);
		},
		async call (type, data) {
			calls.push({ type, data });
			if (Object.prototype.hasOwnProperty.call(responses, type)) {
				const r = responses[type];
				return typeof r === 'function' ? r(data) : r;
			}
			throw new Error('no mock for ' + type);
		},
	};
}

// event feeding through an attached wrc
{
	const wrc = mockWrc();
	const state = new ObsState(wrc);
	const changes = [];
	const unsub = state.on('change', (e) => changes.push(e.type));

	wrc.emit('CurrentProgramSceneChanged', { sceneName: 'Main', sceneUuid: 'u-main' });
	wrc.emit('CurrentPreviewSceneChanged', { sceneName: 'Cam2', sceneUuid: 'u-cam2' });
	assert.equal(state.isProgram('Main'), true);
	assert.equal(state.isProgram('u-main'), true);
	assert.equal(state.isProgram('Cam2'), false);
	assert.equal(state.isPreview('Cam2'), true);
	assert.equal(state.isPreview('u-cam2'), true);
	assert.equal(state.isPreview('Main'), false);

	wrc.emit('StudioModeStateChanged', { studioModeEnabled: true });
	assert.equal(state.studioMode, true);
	wrc.emit('StudioModeStateChanged', { studioModeEnabled: false });
	assert.equal(state.studioMode, false);

	wrc.emit('StreamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
	wrc.emit('RecordStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
	wrc.emit('VirtualCamStateChanged', { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' });
	wrc.emit('ReplayBufferStateChanged', { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' });
	assert.equal(state.stream.active, true);
	assert.equal(state.record.active, true);
	assert.equal(state.virtualcam.active, true);
	assert.equal(state.replay.active, false);

	// inputs: create, mute, volume, rename, remove
	wrc.emit('InputCreated', { inputName: 'Mic', inputUuid: 'u-mic', inputKind: 'wasapi_input_capture' });
	wrc.emit('InputMuteStateChanged', { inputName: 'Mic', inputUuid: 'u-mic', inputMuted: true });
	wrc.emit('InputVolumeChanged', { inputName: 'Mic', inputUuid: 'u-mic', inputVolumeMul: 0.5, inputVolumeDb: -6.02 });
	assert.equal(state.inputMuted('Mic'), true);
	assert.equal(state.inputMuted('u-mic'), true);
	assert.equal(state.inputMuted('Other'), null);
	assert.equal(state.inputVolume('Mic'), 0.5);
	assert.equal(state.inputVolumeDb('u-mic'), -6.02);

	wrc.emit('InputNameChanged', { inputUuid: 'u-mic', oldInputName: 'Mic', inputName: 'Mic 2' });
	assert.equal(state.inputMuted('Mic 2'), true);
	assert.equal(state.inputMuted('Mic'), null);

	wrc.emit('InputRemoved', { inputName: 'Mic 2', inputUuid: 'u-mic' });
	assert.equal(state.inputMuted('Mic 2'), null);

	// filters + scene items
	wrc.emit('SourceFilterEnableStateChanged', { sourceName: 'Cam1', filterName: 'Color', filterEnabled: true });
	assert.equal(state.filterEnabled('Cam1', 'Color'), true);
	assert.equal(state.filterEnabled('Cam1', 'Missing'), null);

	wrc.emit('SceneItemCreated', { sceneName: 'Main', sceneUuid: 'u-main', sourceName: 'Logo', sceneItemId: 7, sceneItemIndex: 2 });
	wrc.emit('SceneItemEnableStateChanged', { sceneName: 'Main', sceneUuid: 'u-main', sceneItemId: 7, sceneItemEnabled: false });
	assert.equal(state.sceneItemEnabled('Main', 7), false);
	assert.equal(state.sceneItemEnabled('u-main', 7), false);
	wrc.emit('SceneItemRemoved', { sceneName: 'Main', sceneUuid: 'u-main', sceneItemId: 7 });
	assert.equal(state.sceneItemEnabled('Main', 7), null);

	// transitions
	wrc.emit('CurrentSceneTransitionChanged', { transitionName: 'Fade', transitionUuid: 'u-fade' });
	wrc.emit('CurrentSceneTransitionDurationChanged', { transitionDuration: 500 });
	wrc.emit('SceneTransitionStarted', { transitionName: 'Fade' });
	assert.equal(state.transition.currentName, 'Fade');
	assert.equal(state.transition.durationMs, 500);
	assert.equal(state.transition.inProgress, true);
	wrc.emit('SceneTransitionEnded', { transitionName: 'Fade' });
	assert.equal(state.transition.inProgress, false);

	// vendor event: downstream keyer
	wrc.emit('VendorEvent', {
		vendorName: 'downstream-keyer',
		eventType: 'dsk_scene_changed',
		eventData: { dsk_name: 'DSK1', dsk_channel: 1, new_scene: 'Score', old_scene: 'Logo' },
	});
	assert.equal(state.dskScene('DSK1'), 'Score');
	assert.equal(state.dskScenes.get('DSK1').channel, 1);
	// other vendors ignored
	wrc.emit('VendorEvent', { vendorName: 'other', eventType: 'x', eventData: {} });

	// media playback ended
	wrc.emit('MediaInputPlaybackEnded', { inputName: 'Clip', inputUuid: 'u-clip' });
	assert.deepEqual(state.lastMediaEnded, { inputName: 'Clip', inputUuid: 'u-clip' });

	assert.ok(changes.includes('CurrentProgramSceneChanged'));
	assert.ok(changes.includes('VendorEvent'));
	assert.ok(changes.includes('MediaInputPlaybackEnded'));

	unsub();
	const before = changes.length;
	wrc.emit('StudioModeStateChanged', { studioModeEnabled: true });
	assert.equal(changes.length, before, 'unsubscribed change listener not called');

	state.detach();
	assert.equal(wrc.handlers.get('CurrentProgramSceneChanged').size, 0);
}

// direct ingest (no wrc)
{
	const state = new ObsState();
	state.handleEvent('InputMuteStateChanged', { inputName: 'Speaker', inputMuted: true });
	assert.equal(state.inputMuted('Speaker'), true);
	// name-only input rename without uuid still moves the record
	state.handleEvent('InputNameChanged', { oldInputName: 'Speaker', inputName: 'Speakers' });
	assert.equal(state.inputMuted('Speakers'), true);
	assert.equal(state.inputMuted('Speaker'), null);
}

// hydrate against a wrc with partial failures
{
	const wrc = mockWrc({
		GetSceneList: {
			currentProgramSceneName: 'Program',
			currentPreviewSceneName: 'Preview',
			scenes: [
				{ sceneName: 'Program', sceneUuid: 'u-p' },
				{ sceneName: 'Preview', sceneUuid: 'u-pv' },
			],
		},
		GetStudioModeEnabled: { studioModeEnabled: true },
		GetStreamStatus: { outputActive: true, outputState: 'OBS_WEBSOCKET_OUTPUT_STARTED' },
		GetRecordStatus: { outputActive: false, outputState: 'OBS_WEBSOCKET_OUTPUT_STOPPED' },
		// GetVirtualCamStatus intentionally missing -> rejects, must be tolerated
		GetReplayBufferStatus: { outputActive: false },
		GetCurrentSceneTransition: { transitionName: 'Cut', transitionUuid: 'u-cut', transitionDuration: 300 },
		GetInputList: { inputs: [{ inputName: 'Mic', inputUuid: 'u-mic', inputKind: 'wasapi_input_capture' }] },
		GetInputMute: { inputMuted: true },
		GetInputVolume: { inputVolumeMul: 0.8, inputVolumeDb: -1.9 },
	});
	const state = await new ObsState(wrc).hydrate();
	assert.equal(state.isProgram('Program'), true);
	assert.equal(state.isProgram('u-p'), true);
	assert.equal(state.isPreview('Preview'), true);
	assert.equal(state.isPreview('u-pv'), true);
	assert.equal(state.studioMode, true);
	assert.equal(state.stream.active, true);
	assert.equal(state.record.active, false);
	assert.equal(state.virtualcam.active, false);
	assert.equal(state.inputMuted('Mic'), true);
	assert.equal(state.inputVolume('u-mic'), 0.8);
	assert.equal(state.transition.currentName, 'Cut');
	assert.equal(state.transition.durationMs, 300);

	const blank = new ObsState();
	await blank.hydrate();
	assert.equal(blank.isProgram('x'), false);
}

console.log('obs-state: ok');
