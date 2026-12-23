import assert from 'node:assert/strict';
import MediaPane, {
	MEDIA_ACTIONS,
	MEDIA_ACTION_ENUM,
	isMediaKind,
	filterMediaInputs,
	mediaInputsFromResponse,
	mediaActionRequest,
	normalizeMediaState,
	mediaStateLabel,
} from '../../js/views/MediaPane.js';

// --- kind detection ---------------------------------------------------------

assert.equal(isMediaKind('ffmpeg_source'), true);
assert.equal(isMediaKind('vlc_source'), true);
assert.equal(isMediaKind('media_source'), true);
assert.equal(isMediaKind('custom_media_source'), true);
assert.equal(isMediaKind('Browser_Source'), false);
assert.equal(isMediaKind('obs_image_source'), false);
assert.equal(isMediaKind('text_ft2_source_v2'), false);
assert.equal(isMediaKind(''), false);
assert.equal(isMediaKind(null), false);
assert.equal(isMediaKind(42), false);

// --- input list filtering ---------------------------------------------------

assert.deepEqual(mediaInputsFromResponse(null), []);
assert.deepEqual(mediaInputsFromResponse({ inputs: [] }), []);
assert.deepEqual(mediaInputsFromResponse([{ inputName: 'x' }]), [{ inputName: 'x' }]);

const getInputList = {
	inputs: [
		{ inputName: 'Video Loop', inputKind: 'ffmpeg_source', inputUuid: 'u1' },
		{ inputName: 'Mic', inputKind: 'wasapi_input_capture', inputUuid: 'u2' },
		{ inputName: 'VLC', inputKind: 'vlc_source', inputUuid: 'u3' },
		{ inputName: 'Browser', inputKind: 'browser_source' },
		{ inputName: '', inputKind: 'ffmpeg_source' },
		{ inputKind: 'ffmpeg_source' },
		null,
	],
};
assert.deepEqual(filterMediaInputs(getInputList), [
	{ inputName: 'Video Loop', inputKind: 'ffmpeg_source', inputUuid: 'u1' },
	{ inputName: 'VLC', inputKind: 'vlc_source', inputUuid: 'u3' },
]);
assert.deepEqual(filterMediaInputs(null), []);

// --- transport actions ------------------------------------------------------

assert.deepEqual(MEDIA_ACTIONS, ['play', 'pause', 'stop', 'restart']);
assert.equal(MEDIA_ACTION_ENUM.play, 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY');
assert.equal(MEDIA_ACTION_ENUM.pause, 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE');
assert.equal(MEDIA_ACTION_ENUM.stop, 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP');
assert.equal(MEDIA_ACTION_ENUM.restart, 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART');

assert.deepEqual(mediaActionRequest('Video Loop', 'play'), {
	requestType: 'TriggerMediaInputAction',
	requestData: {
		inputName: 'Video Loop',
		mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY',
	},
});
assert.deepEqual(mediaActionRequest('Video Loop', ' RESTART '), {
	requestType: 'TriggerMediaInputAction',
	requestData: {
		inputName: 'Video Loop',
		mediaAction: 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART',
	},
});
assert.equal(mediaActionRequest('', 'play'), null);
assert.equal(mediaActionRequest(null, 'play'), null);
assert.equal(mediaActionRequest('Video Loop', 'bogus'), null);
assert.equal(mediaActionRequest('Video Loop', null), null);

// --- state normalisation ----------------------------------------------------

assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_PLAYING'), 'playing');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_PAUSED'), 'paused');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_STOPPED'), 'stopped');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_ENDED'), 'ended');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_ERROR'), 'error');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_STATE_NONE'), 'unknown');
assert.equal(normalizeMediaState('playing'), 'playing');
assert.equal(normalizeMediaState(''), 'unknown');
assert.equal(normalizeMediaState(null), 'unknown');
assert.equal(normalizeMediaState('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY'), 'unknown');

assert.equal(mediaStateLabel('playing'), 'playing');
assert.equal(mediaStateLabel('OBS_WEBSOCKET_MEDIA_INPUT_STATE_ENDED'), 'ended');
assert.equal(mediaStateLabel('weird'), 'weird');
assert.equal(mediaStateLabel(null), 'unknown');

// --- constructor is DOM-free ------------------------------------------------

assert.equal(typeof MediaPane, 'function');
{
	const pane = new MediaPane({ wrc: null, state: null });
	assert.equal(pane.connected, false);
	assert.equal(pane.setConnected(false), pane);
	assert.equal(pane.connected, false);
	pane.destroy();
}

console.log('views-media: ok');
