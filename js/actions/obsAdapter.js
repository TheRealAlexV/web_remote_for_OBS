/**
 * OBS adapter for the CtrlBox action registry.
 *
 * Every action maps onto an obs-websocket v5 request through ctx.wrc.call.
 * Scene / input / source targets prefer the UUID field when supplied and fall
 * back to the name field. Feedback reads an injected ObsState-like getter from
 * ctx.state when present, otherwise falls back to OBS requests.
 *
 * ObsState-like shape (all methods return values or Promises):
 *	getProgram()  -> { sceneName?, sceneUuid? } | string
 *	getPreview()  -> { sceneName?, sceneUuid? } | string
 *	getOutput(kind) // 'stream' | 'record' | 'vcam' | 'replay'
 *	              -> { active?, paused? } | boolean
 *	getInput(params)     -> { muted?, volumeMul?, volumeDb?, monitorType?, level? } | boolean
 *	getFilter(params)    -> { enabled? } | boolean
 *	getSceneItem(params) -> { enabled? } | boolean
 *	getStudio()          -> { enabled? } | boolean
 *	getStats()           -> GetStats response object
 *	getDsk(params)       -> { active? } | boolean
 * params is the binding's params object carrying inputUuid/inputName,
 * sourceUuid/sourceName, sceneUuid/sceneName, filterName, sceneItemId, etc.
 */

export const id = 'obs';
export const label = 'OBS Studio';

// obs-downstream-keyer plugin vendor (matches js/obs/Dsk.js).
const DSK_VENDOR = 'downstream-keyer';

const p = (name, type, label, extra = {}) => ({ name, type, label, ...extra });

const SCENE_PARAMS = [
	p('sceneUuid', 'string', 'Scene UUID', { help: 'Preferred when set.' }),
	p('sceneName', 'string', 'Scene name', { help: 'Fallback when no UUID is set.' }),
];

const SOURCE_PARAMS = [
	p('sourceUuid', 'string', 'Source UUID', { help: 'Preferred when set.' }),
	p('sourceName', 'string', 'Source name', { help: 'Fallback when no UUID is set.' }),
];

const INPUT_PARAMS = [
	p('inputUuid', 'string', 'Input UUID', { help: 'Preferred when set.' }),
	p('inputName', 'string', 'Input name', { help: 'Fallback when no UUID is set.' }),
];

const SCENE_ITEM_PARAMS = [
	...SCENE_PARAMS,
	p('sceneItemId', 'number', 'Scene item ID', { required: true, help: 'Numeric item id inside the scene (GetSceneItemId).' }),
];

const DSK_NAME_PARAM = p('dskName', 'string', 'DSK name', {
	required: true,
	help: 'downstream-keyer keyer name, e.g. DSK1.',
});

const DSK_PARAMS = [
	DSK_NAME_PARAM,
	p('scene', 'string', 'Scene', {
		help: 'Scene to show on the keyer. Required for dsk.on; leave empty to turn it off.',
	}),
];

const HOTKEY_NAME_PARAM = p('hotkeyName', 'string', 'Hotkey name', { help: 'From GetHotkeyList.' });
const HOTKEY_CONTEXT_PARAM = p('contextName', 'string', 'Hotkey context', { help: 'Optional context name.' });

const MEDIA_ACTION_OPTIONS = [
	{ value: 'play', label: 'Play' },
	{ value: 'pause', label: 'Pause' },
	{ value: 'restart', label: 'Restart' },
	{ value: 'stop', label: 'Stop' },
	{ value: 'next', label: 'Next' },
	{ value: 'previous', label: 'Previous' },
];

const MONITOR_TYPE_OPTIONS = [
	{ value: 'none', label: 'None' },
	{ value: 'monitorOnly', label: 'Monitor only' },
	{ value: 'monitorAndOutput', label: 'Monitor and output' },
];

const PROJECTOR_OPTIONS = [
	{ value: 'source', label: 'Source' },
	{ value: 'program', label: 'Program mix' },
	{ value: 'preview', label: 'Preview mix' },
	{ value: 'multiview', label: 'Multiview' },
];

const SCREENSHOT_FORMAT_OPTIONS = [
	{ value: 'png', label: 'PNG' },
	{ value: 'jpg', label: 'JPG' },
	{ value: 'jpeg', label: 'JPEG' },
	{ value: 'bmp', label: 'BMP' },
	{ value: 'tga', label: 'TGA' },
];

const STAT_FEEDBACK = [
	{ type: 'stats.cpu', label: 'OBS CPU usage', params: [] },
	{ type: 'stats.fps', label: 'OBS active FPS', params: [] },
	{ type: 'stats.memory', label: 'OBS memory usage', params: [] },
	{ type: 'stats.availableDiskSpace', label: 'Available disk space', params: [] },
	{ type: 'stats.averageFrameRenderTime', label: 'Average frame render time', params: [] },
	{ type: 'stats.renderSkippedFrames', label: 'Render skipped frames', params: [] },
	{ type: 'stats.outputSkippedFrames', label: 'Output skipped frames', params: [] },
];

export const FEEDBACK = [
	{ type: 'scene.isProgram', label: 'Scene is program', params: SCENE_PARAMS },
	{ type: 'scene.isPreview', label: 'Scene is preview', params: SCENE_PARAMS },
	{ type: 'stream.active', label: 'Stream active', params: [] },
	{ type: 'record.active', label: 'Recording active', params: [] },
	{ type: 'record.paused', label: 'Recording paused', params: [] },
	{ type: 'vcam.active', label: 'Virtual camera active', params: [] },
	{ type: 'input.muted', label: 'Input muted', params: INPUT_PARAMS },
	{
		type: 'input.volume',
		label: 'Input volume',
		params: [
			...INPUT_PARAMS,
			p('unit', 'select', 'Unit', {
				default: 'db',
				options: [{ value: 'db', label: 'Decibels' }, { value: 'mul', label: 'Multiplier' }],
			}),
		],
	},
	{ type: 'input.level', label: 'Input audio level', params: INPUT_PARAMS },
	{
		type: 'filter.enabled',
		label: 'Filter enabled',
		params: [
			...SOURCE_PARAMS,
			p('filterName', 'string', 'Filter name', { required: true }),
		],
	},
	{ type: 'sceneItem.enabled', label: 'Scene item visible', params: SCENE_ITEM_PARAMS },
	{ type: 'studio.enabled', label: 'Studio mode enabled', params: [] },
	...STAT_FEEDBACK,
	{ type: 'dsk.active', label: 'DSK active', params: [DSK_NAME_PARAM] },
];

const ALL_FEEDBACK_TYPES = FEEDBACK.map((entry) => entry.type);

const ACTIONS = [
	{
		type: 'scene.program',
		label: 'Switch program scene',
		params: SCENE_PARAMS,
		feedback: ['scene.isProgram', 'scene.isPreview'],
	},
	{
		type: 'scene.preview',
		label: 'Set preview scene',
		params: SCENE_PARAMS,
		feedback: ['scene.isProgram', 'scene.isPreview'],
	},
	{
		type: 'switcher.cut',
		label: 'Cut (stock quick transition 1)',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'OBSBasic.QuickTransition.1',
				help: 'OBS stock quick transition #1 is Cut; override if reordered.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'switcher.auto',
		label: 'Take (studio mode transition)',
		params: [],
		feedback: ['studio.enabled'],
	},
	{
		type: 'switcher.tbar',
		label: 'T-Bar position',
		params: [
			p('position', 'number', 'Position (0..1)', { required: true, default: 1 }),
			p('release', 'boolean', 'Release T-Bar', { default: true }),
		],
		feedback: [],
	},
	{
		type: 'switcher.ftb',
		label: 'Fade to black (stock quick transition 3)',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'OBSBasic.QuickTransition.3',
				help: 'OBS stock quick transition #3 is Fade to Black; override if reordered.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'studio.toggle',
		label: 'Toggle studio mode',
		params: [
			p('enabled', 'boolean', 'Enabled', { help: 'Omit to read the current state and toggle it.' }),
		],
		feedback: ['studio.enabled'],
	},
	{
		type: 'transition.set',
		label: 'Set transition',
		params: [p('transitionName', 'string', 'Transition name', { required: true })],
		feedback: [],
	},
	{
		type: 'transition.duration',
		label: 'Set transition duration',
		params: [
			p('durationMs', 'number', 'Duration (ms)', {
				required: true,
				default: 300,
				help: 'OBS accepts 50 to 20000 ms.',
			}),
		],
		feedback: [],
	},
	{
		type: 'stream.toggle',
		label: 'Start/stop streaming',
		confirm: 'twoClick',
		params: [],
		feedback: ['stream.active'],
	},
	{
		type: 'record.toggle',
		label: 'Start/stop recording',
		params: [],
		feedback: ['record.active', 'record.paused'],
	},
	{
		type: 'record.pause',
		label: 'Pause/resume recording',
		params: [],
		feedback: ['record.active', 'record.paused'],
	},
	{
		type: 'replay.save',
		label: 'Save replay',
		params: [],
		feedback: [],
	},
	{
		type: 'vcam.toggle',
		label: 'Toggle virtual camera',
		params: [],
		feedback: ['vcam.active'],
	},
	{
		type: 'input.mute',
		label: 'Mute/unmute input',
		params: [
			...INPUT_PARAMS,
			p('muted', 'boolean', 'Muted', { help: 'Omit to toggle the current state.' }),
		],
		feedback: ['input.muted', 'input.volume', 'input.level'],
	},
	{
		type: 'input.volume',
		label: 'Set input volume',
		params: [
			...INPUT_PARAMS,
			p('volume', 'number', 'Volume', { required: true }),
			p('unit', 'select', 'Unit', {
				default: 'mul',
				options: [
					{ value: 'mul', label: 'Multiplier' },
					{ value: 'db', label: 'Decibels' },
				],
			}),
		],
		feedback: ['input.volume', 'input.level'],
	},
	{
		type: 'input.monitorType',
		label: 'Set input monitor type',
		params: [
			...INPUT_PARAMS,
			p('monitorType', 'select', 'Monitor type', {
				required: true,
				default: 'none',
				options: MONITOR_TYPE_OPTIONS,
			}),
		],
		feedback: [],
	},
	{
		type: 'filter.enabled',
		label: 'Enable/disable filter',
		params: [
			...SOURCE_PARAMS,
			p('filterName', 'string', 'Filter name', { required: true }),
			p('enabled', 'boolean', 'Enabled', { required: true }),
		],
		feedback: ['filter.enabled'],
	},
	{
		type: 'text.set',
		label: 'Set text source',
		params: [
			...INPUT_PARAMS,
			p('text', 'string', 'Text', { required: true }),
		],
		feedback: [],
	},
	{
		type: 'media.action',
		label: 'Media input action',
		params: [
			...INPUT_PARAMS,
			p('action', 'select', 'Action', {
				required: true,
				default: 'play',
				options: MEDIA_ACTION_OPTIONS,
			}),
		],
		feedback: [],
	},
	{
		type: 'sceneItem.enabled',
		label: 'Show/hide scene item',
		params: [
			...SCENE_ITEM_PARAMS,
			p('enabled', 'boolean', 'Visible', { required: true }),
		],
		feedback: ['sceneItem.enabled'],
	},
	{
		type: 'projector.open',
		label: 'Open projector',
		params: [
			p('kind', 'select', 'Target', { default: 'source', options: PROJECTOR_OPTIONS }),
			...SOURCE_PARAMS,
			p('monitorIndex', 'number', 'Monitor index', { help: 'Omit or -1 for a windowed projector.' }),
		],
		feedback: [],
	},
	{
		type: 'screenshot.save',
		label: 'Save source screenshot',
		params: [
			...SOURCE_PARAMS,
			p('format', 'select', 'Format', { default: 'png', options: SCREENSHOT_FORMAT_OPTIONS }),
			p('filename', 'string', 'File name', { help: 'Generated when omitted.' }),
			p('directory', 'string', 'Directory', { help: 'Overrides settings.screenshotDir.' }),
		],
		feedback: [],
	},
	{
		type: 'hotkey.trigger',
		label: 'Trigger hotkey',
		params: [HOTKEY_NAME_PARAM, HOTKEY_CONTEXT_PARAM],
		feedback: [],
	},
	{
		type: 'dsk.on',
		label: 'DSK on (show scene)',
		params: DSK_PARAMS,
		feedback: ['dsk.active'],
	},
	{
		type: 'dsk.off',
		label: 'DSK off',
		params: [DSK_NAME_PARAM],
		feedback: ['dsk.active'],
	},
	{
		type: 'dsk.toggle',
		label: 'DSK toggle',
		params: DSK_PARAMS,
		feedback: ['dsk.active'],
	},
	{
		type: 'dsk.tie',
		label: 'DSK tie to transition',
		params: [
			DSK_NAME_PARAM,
			p('tie', 'boolean', 'Tie to transition', {
				required: true,
				default: true,
				help: 'true takes the DSK with the transition; false keeps it independent.',
			}),
		],
		feedback: [],
	},
	{
		type: 'autopilot.start',
		label: 'Start autopilot',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'CtrlBox.Autopilot.Start',
				help: 'OBS hotkey bound to your autopilot start macro.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'autopilot.stop',
		label: 'Stop autopilot',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'CtrlBox.Autopilot.Stop',
				help: 'OBS hotkey bound to your autopilot stop macro.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'timer.start',
		label: 'Start timer',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'CtrlBox.Timer.Start',
				help: 'OBS hotkey bound to your timer start macro.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'timer.stop',
		label: 'Stop timer',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'CtrlBox.Timer.Stop',
				help: 'OBS hotkey bound to your timer stop macro.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'timer.reset',
		label: 'Reset timer',
		params: [
			p('hotkeyName', 'string', 'Hotkey name', {
				default: 'CtrlBox.Timer.Reset',
				help: 'OBS hotkey bound to your timer reset macro.',
			}),
			HOTKEY_CONTEXT_PARAM,
		],
		feedback: [],
	},
	{
		type: 'raw',
		label: 'Raw OBS request',
		confirm: 'twoClick',
		params: [
			p('requestType', 'string', 'Request type', { required: true, help: 'Any obs-websocket v5 request type.' }),
			p('requestData', 'json', 'Request data', { default: {} }),
		],
		feedback: ALL_FEEDBACK_TYPES,
	},
];

export const actions = ACTIONS;

// --- target helpers ----------------------------------------------------------

function sceneTarget (params) {
	if (params.sceneUuid)
		return { sceneUuid: params.sceneUuid };
	if (params.sceneName)
		return { sceneName: params.sceneName };
	throw new Error('sceneUuid or sceneName is required');
}

function sourceTarget (params) {
	if (params.sourceUuid)
		return { sourceUuid: params.sourceUuid };
	if (params.sourceName)
		return { sourceName: params.sourceName };
	throw new Error('sourceUuid or sourceName is required');
}

function inputTarget (params) {
	if (params.inputUuid)
		return { inputUuid: params.inputUuid };
	if (params.inputName)
		return { inputName: params.inputName };
	throw new Error('inputUuid or inputName is required');
}

function sceneItemTarget (params) {
	const scene = sceneTarget(params);
	if (params.sceneItemId === undefined || params.sceneItemId === null || params.sceneItemId === '')
		throw new Error('sceneItemId is required');
	const sceneItemId = Number(params.sceneItemId);
	if (!Number.isFinite(sceneItemId))
		throw new Error('sceneItemId must be a number');
	return { ...scene, sceneItemId };
}

function requiredNumber (value, name) {
	if (value === undefined || value === null || value === '')
		throw new Error(`${name} is required`);
	const number = Number(value);
	if (!Number.isFinite(number))
		throw new Error(`${name} must be a number`);
	return number;
}

function requiredString (value, name) {
	if (typeof value !== 'string' || !value)
		throw new Error(`${name} is required`);
	return value;
}

function monitorTypeValue (value) {
	if (!value)
		return 'OBS_MONITORING_TYPE_NONE';
	const raw = String(value);
	if (raw.toUpperCase().startsWith('OBS_MONITORING_TYPE_'))
		return raw.toUpperCase();
	const key = raw.replace(/[^a-z]/gi, '').toLowerCase();
	if (key === 'none')
		return 'OBS_MONITORING_TYPE_NONE';
	if (key === 'monitoronly')
		return 'OBS_MONITORING_TYPE_MONITOR_ONLY';
	if (key === 'monitorandoutput')
		return 'OBS_MONITORING_TYPE_MONITOR_AND_OUTPUT';
	return raw;
}

function mediaActionValue (value) {
	const raw = String(value || '').trim();
	if (!raw)
		throw new Error('action is required');
	if (raw.toUpperCase().startsWith('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_'))
		return raw.toUpperCase();
	const key = raw.replace(/[^a-z]/gi, '').toLowerCase();
	const known = new Set(['play', 'pause', 'restart', 'stop', 'next', 'previous']);
	if (!known.has(key))
		throw new Error(`unknown media action: ${raw}`);
	return `OBS_WEBSOCKET_MEDIA_INPUT_ACTION_${key.toUpperCase()}`;
}

function dskSceneRequired (value) {
	if (typeof value !== 'string' || !value)
		throw new Error('scene required');
	return value;
}

function unwrapVendorResponse (res) {
	let inner = res;
	for (let depth = 0; depth < 3 && inner && typeof inner === 'object' && 'responseData' in inner; depth++)
		inner = inner.responseData;
	return inner;
}

/**
 * Defensively read a downstream-keyer scene name from get_downstream_keyer /
 * get_downstream_keyers shapes (plain object, nested, array, name->object map).
 */
function dskSceneFromResponse (res, dskName) {
	const inner = unwrapVendorResponse(res);
	const objects = [];
	const consider = (value, preferred = false) => {
		if (!value || typeof value !== 'object')
			return;
		if (preferred)
			objects.unshift(value);
		else
			objects.push(value);
	};
	if (Array.isArray(inner)) {
		for (const item of inner)
			consider(item);
	} else if (inner && typeof inner === 'object') {
		if (dskName && inner.dsk_name === dskName)
			consider(inner, true);
		else
			consider(inner);
		for (const [key, value] of Object.entries(inner)) {
			if (!value || typeof value !== 'object')
				continue;
			const name = value.dsk_name ?? value.name ?? key;
			consider(value, !!dskName && name === dskName);
		}
	}
	for (const item of objects) {
		const scene = item.scene ?? item.current_scene ?? item.currentScene ?? item.new_scene ?? item.source;
		if (typeof scene === 'string' && scene)
			return scene;
	}
	return '';
}

function hotkeyData (params, fallbackName) {
	const hotkeyName = params.hotkeyName || fallbackName;
	if (!hotkeyName)
		throw new Error('hotkeyName is required');
	const data = { hotkeyName };
	if (params.contextName)
		data.contextName = params.contextName;
	return data;
}

function isoStamp (ctx) {
	const now = typeof ctx.now === 'function' ? ctx.now() : Date.now();
	const date = new Date(now);
	if (Number.isNaN(date.getTime()))
		return 'shot';
	return date.toISOString().replace(/[:.]/g, '-');
}

function parseRequestData (value) {
	if (value === undefined || value === null || value === '')
		return {};
	if (typeof value === 'string') {
		try {
			const parsed = JSON.parse(value);
			return parsed && typeof parsed === 'object' ? parsed : {};
		} catch {
			throw new Error('requestData is not valid JSON');
		}
	}
	if (typeof value === 'object')
		return value;
	throw new Error('requestData must be a JSON object');
}

async function callObs (wrc, requestType, data) {
	const response = await wrc.call(requestType, data || {});
	return { ok: true, requestType, response };
}

// --- action execution --------------------------------------------------------

export async function run (action, ctx = {}) {
	const params = (action && action.params) || {};
	const type = action ? action.type : undefined;
	const wrc = ctx ? ctx.wrc : null;
	if (!wrc || typeof wrc.call !== 'function')
		return { ok: false, error: 'OBS connection is not available' };

	try {
		switch (type) {
			case 'scene.program':
				return await callObs(wrc, 'SetCurrentProgramScene', sceneTarget(params));
			case 'scene.preview':
				return await callObs(wrc, 'SetCurrentPreviewScene', sceneTarget(params));
			case 'switcher.cut':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'OBSBasic.QuickTransition.1'));
			case 'switcher.auto':
				return await callObs(wrc, 'TriggerStudioModeTransition', {});
			case 'switcher.tbar':
				return await callObs(wrc, 'SetTBarPosition', {
					position: requiredNumber(params.position, 'position'),
					release: params.release !== false,
				});
			case 'switcher.ftb':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'OBSBasic.QuickTransition.3'));
			case 'studio.toggle': {
				if (typeof params.enabled === 'boolean')
					return await callObs(wrc, 'SetStudioModeEnabled', { studioModeEnabled: params.enabled });
				const current = await wrc.call('GetStudioModeEnabled', {});
				const next = !(current && current.studioModeEnabled);
				return await callObs(wrc, 'SetStudioModeEnabled', { studioModeEnabled: next });
			}
			case 'transition.set':
				return await callObs(wrc, 'SetCurrentSceneTransition', {
					transitionName: requiredString(params.transitionName, 'transitionName'),
				});
			case 'transition.duration':
				return await callObs(wrc, 'SetCurrentSceneTransitionDuration', {
					transitionDuration: requiredNumber(params.durationMs, 'durationMs'),
				});
			case 'stream.toggle':
				return await callObs(wrc, 'ToggleStream', {});
			case 'record.toggle':
				return await callObs(wrc, 'ToggleRecord', {});
			case 'record.pause':
				return await callObs(wrc, 'ToggleRecordPause', {});
			case 'replay.save':
				return await callObs(wrc, 'SaveReplayBuffer', {});
			case 'vcam.toggle':
				return await callObs(wrc, 'ToggleVirtualCam', {});
			case 'input.mute': {
				const target = inputTarget(params);
				if (typeof params.muted === 'boolean')
					return await callObs(wrc, 'SetInputMute', { ...target, inputMuted: params.muted });
				return await callObs(wrc, 'ToggleInputMute', target);
			}
			case 'input.volume': {
				const target = inputTarget(params);
				const volume = requiredNumber(params.volume, 'volume');
				const data = params.unit === 'db'
					? { ...target, inputVolumeDb: volume }
					: { ...target, inputVolumeMul: volume };
				return await callObs(wrc, 'SetInputVolume', data);
			}
			case 'input.monitorType': {
				const target = inputTarget(params);
				return await callObs(wrc, 'SetInputAudioMonitorType', {
					...target,
					monitorType: monitorTypeValue(params.monitorType),
				});
			}
			case 'filter.enabled': {
				const target = sourceTarget(params);
				const filterName = requiredString(params.filterName, 'filterName');
				return await callObs(wrc, 'SetSourceFilterEnabled', {
					...target,
					filterName,
					filterEnabled: !!params.enabled,
				});
			}
			case 'text.set': {
				const target = inputTarget(params);
				const text = params.text === undefined || params.text === null ? '' : String(params.text);
				return await callObs(wrc, 'SetInputSettings', {
					...target,
					inputSettings: { text },
					overlay: true,
				});
			}
			case 'media.action': {
				const target = inputTarget(params);
				return await callObs(wrc, 'TriggerMediaInputAction', {
					...target,
					mediaAction: mediaActionValue(params.action || 'play'),
				});
			}
			case 'sceneItem.enabled': {
				const target = sceneItemTarget(params);
				return await callObs(wrc, 'SetSceneItemEnabled', {
					...target,
					sceneItemEnabled: !!params.enabled,
				});
			}
			case 'projector.open': {
				const kind = params.kind || 'source';
				const mixMap = {
					program: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_PROGRAM',
					preview: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_PREVIEW',
					multiview: 'OBS_WEBSOCKET_VIDEO_MIX_TYPE_MULTIVIEW',
				};
				const monitorIndex = params.monitorIndex === undefined || params.monitorIndex === null || params.monitorIndex === ''
					? undefined
					: Number(params.monitorIndex);
				if (kind === 'source' || kind === 'OBS_WEBSOCKET_PROJECTOR_TYPE_SOURCE') {
					const data = sourceTarget(params);
					if (monitorIndex !== undefined)
						data.monitorIndex = monitorIndex;
					return await callObs(wrc, 'OpenSourceProjector', data);
				}
				const videoMixType = mixMap[kind] || mixMap[String(kind).toLowerCase()] || String(kind);
				const data = { videoMixType };
				if (monitorIndex !== undefined)
					data.monitorIndex = monitorIndex;
				return await callObs(wrc, 'OpenVideoMixProjector', data);
			}
			case 'screenshot.save': {
				const target = sourceTarget(params);
				const dir = params.directory || (ctx.settings && ctx.settings.screenshotDir);
				if (!dir)
					throw new Error('screenshotDir is not configured');
				const format = params.format || 'png';
				const filename = params.filename || `ctrlbox-${isoStamp(ctx)}.${format}`;
				const imageFilePath = `${String(dir).replace(/\/+$/, '')}/${filename}`;
				return await callObs(wrc, 'SaveSourceScreenshot', {
					...target,
					imageFilePath,
					imageFormat: format,
				});
			}
			case 'hotkey.trigger':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, null));
			case 'dsk.on': {
				const dskName = requiredString(params.dskName, 'dskName');
				const scene = dskSceneRequired(params.scene);
				return await callObs(wrc, 'CallVendorRequest', {
					vendorName: DSK_VENDOR,
					requestType: 'dsk_select_scene',
					requestData: { dsk_name: dskName, scene },
				});
			}
			case 'dsk.off': {
				const dskName = requiredString(params.dskName, 'dskName');
				return await callObs(wrc, 'CallVendorRequest', {
					vendorName: DSK_VENDOR,
					requestType: 'dsk_select_scene',
					requestData: { dsk_name: dskName, scene: '' },
				});
			}
			case 'dsk.toggle': {
				const dskName = requiredString(params.dskName, 'dskName');
				const current = await wrc.call('CallVendorRequest', {
					vendorName: DSK_VENDOR,
					requestType: 'get_downstream_keyer',
					requestData: { dsk_name: dskName },
				});
				const currentScene = dskSceneFromResponse(current, dskName);
				const scene = currentScene ? '' : dskSceneRequired(params.scene);
				return await callObs(wrc, 'CallVendorRequest', {
					vendorName: DSK_VENDOR,
					requestType: 'dsk_select_scene',
					requestData: { dsk_name: dskName, scene },
				});
			}
			case 'dsk.tie': {
				const dskName = requiredString(params.dskName, 'dskName');
				const raw = params.tie;
				const tie = raw === true || raw === 'true' || raw === 1 || raw === 'on' ? true
					: (raw === false || raw === 'false' || raw === 0 || raw === 'off' ? false : Boolean(raw));
				return await callObs(wrc, 'CallVendorRequest', {
					vendorName: DSK_VENDOR,
					requestType: 'dsk_set_tie',
					requestData: { dsk_name: dskName, tie },
				});
			}
			case 'autopilot.start':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'CtrlBox.Autopilot.Start'));
			case 'autopilot.stop':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'CtrlBox.Autopilot.Stop'));
			case 'timer.start':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'CtrlBox.Timer.Start'));
			case 'timer.stop':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'CtrlBox.Timer.Stop'));
			case 'timer.reset':
				return await callObs(wrc, 'TriggerHotkeyByName', hotkeyData(params, 'CtrlBox.Timer.Reset'));
			case 'raw': {
				const requestType = requiredString(params.requestType, 'requestType');
				const requestData = parseRequestData(params.requestData);
				const response = await wrc.call(requestType, requestData);
				return { ok: true, requestType, response };
			}
			default:
				return { ok: false, error: `Unknown OBS action: ${type}` };
		}
	} catch (err) {
		return { ok: false, error: err && err.message ? err.message : String(err) };
	}
}

// --- feedback ----------------------------------------------------------------

const STAT_FIELDS = {
	cpu: 'cpuUsage',
	fps: 'activeFps',
	memory: 'memoryUsage',
	disk: 'availableDiskSpace',
	availableDiskSpace: 'availableDiskSpace',
	averageFrameRenderTime: 'averageFrameRenderTime',
	renderSkippedFrames: 'renderSkippedFrames',
	renderTotalFrames: 'renderTotalFrames',
	outputSkippedFrames: 'outputSkippedFrames',
	outputTotalFrames: 'outputTotalFrames',
	droppedFrames: 'outputSkippedFrames',
};

function resolveState (ctx) {
	const source = ctx ? ctx.state : undefined;
	if (typeof source === 'function') {
		try { return source(); } catch { return undefined; }
	}
	return source || undefined;
}

async function stateCall (state, names, args) {
	if (!state)
		return undefined;
	for (const name of names) {
		if (typeof state[name] === 'function') {
			const value = await state[name](...args);
			if (value !== undefined)
				return value;
		}
	}
	if (typeof state.get === 'function') {
		for (const name of names) {
			const value = await state.get(name, ...args);
			if (value !== undefined)
				return value;
		}
	}
	return undefined;
}

function boolOf (value) {
	if (typeof value === 'boolean')
		return value;
	if (value && typeof value === 'object') {
		if ('active' in value)
			return !!value.active;
		if ('enabled' in value)
			return !!value.enabled;
		if ('paused' in value)
			return !!value.paused;
		if ('muted' in value)
			return !!value.muted;
	}
	return Boolean(value);
}

function matchScene (params, current) {
	if (current === undefined || current === null)
		return false;
	if (typeof current === 'string') {
		if (params.sceneUuid)
			return current === params.sceneUuid;
		if (params.sceneName)
			return current === params.sceneName;
		return false;
	}
	if (typeof current === 'object') {
		const uuid = current.sceneUuid ?? current.currentProgramSceneUuid ?? current.currentPreviewSceneUuid;
		const name = current.sceneName ?? current.currentProgramSceneName ?? current.currentPreviewSceneName;
		if (params.sceneUuid)
			return uuid === params.sceneUuid;
		if (params.sceneName)
			return name === params.sceneName;
		return false;
	}
	return false;
}

function dbToMul (db) {
	return Math.pow(10, db / 20);
}

function mulToDb (mul) {
	return mul <= 0 ? -100 : 20 * Math.log10(mul);
}

function volumeNumber (input, unit) {
	const wantMul = unit === 'mul';
	if (typeof input === 'number')
		return wantMul ? input : mulToDb(input);
	if (!input || typeof input !== 'object')
		return undefined;
	const rawMul = typeof input.volumeMul === 'number' ? input.volumeMul : input.inputVolumeMul;
	const rawDb = typeof input.volumeDb === 'number' ? input.volumeDb : input.inputVolumeDb;
	if (wantMul) {
		if (typeof rawMul === 'number')
			return rawMul;
		if (typeof rawDb === 'number')
			return dbToMul(rawDb);
		return undefined;
	}
	if (typeof rawDb === 'number')
		return rawDb;
	if (typeof rawMul === 'number')
		return mulToDb(rawMul);
	return undefined;
}

async function obsCall (ctx, requestType, data) {
	const wrc = ctx ? ctx.wrc : null;
	if (!wrc || typeof wrc.call !== 'function')
		return undefined;
	return await wrc.call(requestType, data || {});
}

/**
 * Read one feedback binding and return its current value.
 *
 *	readFeedback(type, params, ctx) -> Promise<value>
 *
 * ctx needs { state?, wrc? }. State wins when it returns a value; OBS requests
 * are the fallback.
 */
export async function readFeedback (type, params = {}, ctx = {}) {
	const state = resolveState(ctx);
	params = params || {};

	if (type === 'scene.isProgram') {
		const current = await stateCall(state, ['getProgram', 'programScene', 'getProgramScene', 'currentProgramScene'], []);
		if (current !== undefined)
			return matchScene(params, current);
		const response = await obsCall(ctx, 'GetCurrentProgramScene', {});
		return matchScene(params, response);
	}

	if (type === 'scene.isPreview') {
		const current = await stateCall(state, ['getPreview', 'previewScene', 'getPreviewScene', 'currentPreviewScene'], []);
		if (current !== undefined)
			return matchScene(params, current);
		const response = await obsCall(ctx, 'GetCurrentPreviewScene', {});
		return matchScene(params, response);
	}

	if (type === 'stream.active') {
		const output = await stateCall(state, ['getOutput'], ['stream']);
		if (output !== undefined)
			return boolOf(output);
		const response = await obsCall(ctx, 'GetStreamStatus', {});
		return !!(response && (response.outputActive ?? response.streamActive));
	}

	if (type === 'record.active') {
		const output = await stateCall(state, ['getOutput'], ['record']);
		if (output !== undefined)
			return boolOf(output);
		const response = await obsCall(ctx, 'GetRecordStatus', {});
		return !!(response && (response.outputActive ?? response.recordActive));
	}

	if (type === 'record.paused') {
		const output = await stateCall(state, ['getOutput'], ['record']);
		if (output && typeof output === 'object' && 'paused' in output)
			return !!output.paused;
		const response = await obsCall(ctx, 'GetRecordStatus', {});
		return !!(response && (response.outputPaused ?? response.recordPaused));
	}

	if (type === 'vcam.active') {
		const output = await stateCall(state, ['getOutput'], ['vcam']);
		if (output !== undefined)
			return boolOf(output);
		const response = await obsCall(ctx, 'GetVirtualCamStatus', {});
		return !!(response && (response.outputActive ?? response.virtualCamActive));
	}

	if (type === 'input.muted') {
		const input = await stateCall(state, ['getInput'], [params]);
		if (input !== undefined)
			return typeof input === 'boolean' ? input : !!(input && (input.muted ?? input.inputMuted));
		const response = await obsCall(ctx, 'GetInputMute', inputTarget(params));
		return !!(response && (response.inputMuted ?? response.muted));
	}

	if (type === 'input.volume') {
		const unit = params.unit === 'mul' ? 'mul' : 'db';
		const input = await stateCall(state, ['getInput'], [params]);
		if (input !== undefined) {
			const value = volumeNumber(input, unit);
			if (value !== undefined)
				return value;
		}
		const response = await obsCall(ctx, 'GetInputVolume', inputTarget(params));
		return volumeNumber(response, unit);
	}

	if (type === 'input.level') {
		const input = await stateCall(state, ['getInput'], [params]);
		if (input && typeof input === 'object') {
			if (typeof input.level === 'number')
				return input.level;
			if (typeof input.inputLevel === 'number')
				return input.inputLevel;
		}
		const level = await stateCall(state, ['getInputLevel', 'inputLevel'], [params]);
		if (typeof level === 'number')
			return level;
		return 0;
	}

	if (type === 'filter.enabled') {
		const filter = await stateCall(state, ['getFilter'], [params]);
		if (filter !== undefined)
			return typeof filter === 'boolean' ? filter : boolOf(filter && { enabled: filter.enabled ?? filter.filterEnabled });
		const response = await obsCall(ctx, 'GetSourceFilter', {
			...sourceTarget(params),
			filterName: requiredString(params.filterName, 'filterName'),
		});
		return !!(response && response.filterEnabled);
	}

	if (type === 'sceneItem.enabled') {
		const target = sceneItemTarget(params);
		const item = await stateCall(state, ['getSceneItem'], [params]);
		if (item !== undefined) {
			if (typeof item === 'boolean')
				return item;
			if (typeof item.enabled === 'boolean')
				return item.enabled;
			if (typeof item.sceneItemEnabled === 'boolean')
				return item.sceneItemEnabled;
		}
		const response = await obsCall(ctx, 'GetSceneItemEnabled', target);
		return !!(response && response.sceneItemEnabled);
	}

	if (type === 'studio.enabled') {
		const studio = await stateCall(state, ['getStudio', 'getStudioMode'], []);
		if (studio !== undefined)
			return boolOf(studio);
		const response = await obsCall(ctx, 'GetStudioModeEnabled', {});
		return !!(response && response.studioModeEnabled);
	}

	if (typeof type === 'string' && type.startsWith('stats.')) {
		const metric = type.slice('stats.'.length);
		const stats = await stateCall(state, ['getStats'], []) ?? await obsCall(ctx, 'GetStats', {});
		if (!stats || typeof stats !== 'object')
			return undefined;
		const field = STAT_FIELDS[metric] || metric;
		return stats[field];
	}

	if (type === 'dsk.active') {
		const dskName = requiredString(params.dskName, 'dskName');
		const dsk = await stateCall(state, ['getDsk'], [params]);
		if (dsk !== undefined)
			return typeof dsk === 'boolean' ? dsk : boolOf(dsk);
		const response = await obsCall(ctx, 'CallVendorRequest', {
			vendorName: DSK_VENDOR,
			requestType: 'get_downstream_keyer',
			requestData: { dsk_name: dskName },
		});
		return dskSceneFromResponse(response, dskName) !== '';
	}

	throw new Error(`Unknown OBS feedback: ${type}`);
}

export default { id, label, actions, feedback: FEEDBACK, run, readFeedback };
