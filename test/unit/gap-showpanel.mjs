import assert from 'node:assert/strict';
import {
	parseDurationInput,
	formatDurationInput,
	normalizeShowTimerConfig,
	normalizeAutopilotOptions,
	dwellSecondsFromMs,
	dwellMsFromSeconds,
	autopilotSceneList,
	autopilotSceneNames,
	formatTimerStatus,
	formatAutopilotStatus,
	buildSettingsExportText,
	parseSettingsImport,
	applySettingsImport,
	SETTINGS_EXPORT_FILENAME,
} from '../../js/views/ShowPanel.js';

// --- duration parse / format ------------------------------------------------

assert.equal(parseDurationInput('30'), 30);
assert.equal(parseDurationInput(' 30 '), 30);
assert.equal(parseDurationInput('0:30'), 30);
assert.equal(parseDurationInput('2:00'), 120);
assert.equal(parseDurationInput('1:02:03'), 3723);
assert.equal(parseDurationInput('1:02:03:04'), null);
assert.equal(parseDurationInput('1:60'), null);
assert.equal(parseDurationInput('1:60:00'), null);
assert.equal(parseDurationInput('0:30:00'), 1800);
assert.equal(parseDurationInput('-5'), null);
assert.equal(parseDurationInput('abc'), null);
assert.equal(parseDurationInput(''), null);
assert.equal(parseDurationInput(null), null);
assert.equal(parseDurationInput(45), 45);
assert.equal(parseDurationInput(12.6), 13);
assert.equal(parseDurationInput(-1), null);
assert.equal(parseDurationInput('999999999'), 359999);

assert.equal(formatDurationInput(0), '0');
assert.equal(formatDurationInput(30), '30');
assert.equal(formatDurationInput(60), '01:00');
assert.equal(formatDurationInput(90), '01:30');
assert.equal(formatDurationInput(3723), '1:02:03');

// --- show timer config ------------------------------------------------------

assert.deepEqual(normalizeShowTimerConfig({}), { enabled: false, seconds: 30, mode: 'down' });
assert.deepEqual(normalizeShowTimerConfig({ enabled: true, seconds: 90, mode: 'up' }), { enabled: true, seconds: 90, mode: 'up' });
assert.deepEqual(normalizeShowTimerConfig({ enabled: false, seconds: 0 }), { enabled: false, seconds: 0, mode: 'up' }, 'legacy zero seconds defaults to count up');
assert.deepEqual(normalizeShowTimerConfig({ seconds: 45 }), { enabled: false, seconds: 45, mode: 'down' });
assert.deepEqual(normalizeShowTimerConfig({ seconds: 'oops', mode: 'bogus' }), { enabled: false, seconds: 30, mode: 'down' });
assert.deepEqual(normalizeShowTimerConfig({ seconds: -10 }), { enabled: false, seconds: 0, mode: 'up' });
assert.deepEqual(normalizeShowTimerConfig({ seconds: 9999999 }), { enabled: false, seconds: 359999, mode: 'down' });
assert.deepEqual(normalizeShowTimerConfig(null), { enabled: false, seconds: 30, mode: 'down' });

// --- autopilot options ------------------------------------------------------

assert.deepEqual(normalizeAutopilotOptions({}), { dwellMs: 5000, waitMediaEnd: false });
assert.deepEqual(normalizeAutopilotOptions({ dwellMs: 2500, waitMediaEnd: true }), { dwellMs: 2500, waitMediaEnd: true });
assert.deepEqual(normalizeAutopilotOptions({ dwellSeconds: 12.5 }), { dwellMs: 12500, waitMediaEnd: false });
assert.deepEqual(normalizeAutopilotOptions({ dwellMs: 10 }), { dwellMs: 100, waitMediaEnd: false });
assert.deepEqual(normalizeAutopilotOptions({ dwellMs: 99999999 }), { dwellMs: 3600000, waitMediaEnd: false });
assert.deepEqual(normalizeAutopilotOptions({ dwellMs: 'bad' }), { dwellMs: 5000, waitMediaEnd: false });
assert.deepEqual(normalizeAutopilotOptions({ waitMediaEnd: 1 }), { dwellMs: 5000, waitMediaEnd: false });

assert.equal(dwellSecondsFromMs(5000), 5);
assert.equal(dwellSecondsFromMs(2500), 2.5);
assert.equal(dwellMsFromSeconds(5), 5000);
assert.equal(dwellMsFromSeconds(0.1), 100);
assert.equal(dwellMsFromSeconds(9999), 3600000);
assert.equal(dwellMsFromSeconds('bad', 7000), 7000);
assert.equal(dwellMsFromSeconds(0.01), 100);

// --- autopilot scene list ---------------------------------------------------

const rawScenes = [
	'Intro',
	{ sceneName: 'Main', sceneUuid: 'u-main' },
	{ name: 'Alt' },
	{ sceneUuid: 'u-only' },
	{},
	null,
	'  ',
];
assert.deepEqual(autopilotSceneNames(rawScenes), ['Intro', 'Main', 'Alt']);
const list = autopilotSceneList(rawScenes);
assert.deepEqual(list, [
	'Intro',
	{ sceneName: 'Main', sceneUuid: 'u-main' },
	{ sceneName: 'Alt', sceneUuid: null },
	{ sceneName: '', sceneUuid: 'u-only' },
]);
assert.deepEqual(autopilotSceneList(null), []);

// --- status text ------------------------------------------------------------

assert.equal(formatTimerStatus({ running: true, finished: false, formatted: () => '01:23' }), '01:23 · running');
assert.equal(formatTimerStatus({ running: false, finished: false, formatted: () => '00:10' }), '00:10 · paused');
assert.equal(formatTimerStatus({ running: false, finished: true, formatted: () => '00:00' }), '00:00 · finished');
assert.equal(formatTimerStatus(null), '00:00 · paused');

assert.match(formatAutopilotStatus({ active: false }, false), /Disconnected/);
assert.match(formatAutopilotStatus({ active: false, lastError: null }, true, 3), /Stopped.*3 scenes available/);
assert.match(formatAutopilotStatus({ active: false, lastError: new Error('nope') }, true, 1), /Stopped.*1 scene available.*nope/);
const running = formatAutopilotStatus({
	active: true,
	scene: 'Main',
	index: 1,
	sceneCount: 4,
	scenes: ['A', 'B', 'C', 'D'],
	dwellMs: 5000,
	waitingMedia: false,
	lastError: null,
}, true, 4);
assert.equal(running, 'Running · scene Main · 2/4 · dwell 5s');
const waiting = formatAutopilotStatus({
	active: true,
	scene: 'Main',
	index: 0,
	sceneCount: 2,
	scenes: ['A', 'B'],
	dwellMs: 5000,
	waitingMedia: true,
}, true, 2);
assert.equal(waiting, 'Running · scene Main · 1/2 · waiting for media end');

// --- settings export / import ------------------------------------------------

assert.equal(SETTINGS_EXPORT_FILENAME, 'ctrlbox-settings.json');

const exportedDoc = {
	endpoints: [{ id: 'e1', name: 'Local', baseUrl: 'http://10.0.0.5:8080', via: 'direct' }],
	monitor: { fps: 4, width: 800 },
	ftbScene: 'Black',
	tallyName: 'Main',
	screenshotDir: 'C:/shots',
	dskScenes: { DSK1: 'Lower Thirds' },
	lock: true,
	activeMode: 'remote',
	showTimer: { enabled: false, seconds: 30, mode: 'down' },
	autopilot: { dwellMs: 5000, waitMediaEnd: false },
};
const exportedText = buildSettingsExportText(exportedDoc);
assert.equal(JSON.parse(exportedText).tallyName, 'Main');
assert.equal(buildSettingsExportText(null), '{}\n');

// Import validation: non-JSON, arrays, empty object and files with no known
// settings key are rejected with a message, never applied.
assert.equal(parseSettingsImport('').ok, false);
assert.equal(parseSettingsImport('   ').ok, false);
assert.equal(parseSettingsImport('not json').ok, false);
assert.equal(parseSettingsImport('[]').ok, false);
assert.equal(parseSettingsImport('"string"').ok, false);
assert.equal(parseSettingsImport('{}').ok, false);
assert.equal(parseSettingsImport('{"unrelated":1}').ok, false);

// Round trip: exported JSON imports back to the same normalised settings doc.
const parsed = parseSettingsImport(exportedText);
assert.equal(parsed.ok, true);
assert.equal(parsed.doc.tallyName, 'Main');
assert.equal(parsed.doc.screenshotDir, 'C:/shots');
assert.equal(parsed.doc.ftbScene, 'Black');
assert.deepEqual(parsed.doc.dskScenes, { DSK1: 'Lower Thirds' });
assert.equal(parsed.doc.lock, true);
assert.deepEqual(parsed.doc.monitor, { fps: 4, width: 800 });

// Wrapper form { settings: {...} } is accepted; unknown keys are dropped and
// missing fields get defaults.
const wrapped = parseSettingsImport(JSON.stringify({
	settings: { tallyName: '  Cam  ' , screenshotDir: ' D:/caps ', dskScenes: { A: 'One', '': 'x' }, bogus: 'drop' },
}));
assert.equal(wrapped.ok, true);
assert.equal(wrapped.doc.tallyName, 'Cam');
assert.equal(wrapped.doc.screenshotDir, 'D:/caps');
assert.deepEqual(wrapped.doc.dskScenes, { A: 'One' });
assert.equal('bogus' in wrapped.doc, false);
assert.deepEqual(wrapped.doc.monitor, { fps: 8, width: 320 });
assert.equal(wrapped.doc.activeMode, 'remote');

// Apply replaces the whole stored doc through settings.update.
{
	let doc = { endpoints: [], monitor: { fps: 0, width: 640 }, ftbScene: null, tallyName: 'Old', screenshotDir: '', dskScenes: {}, lock: false, activeMode: 'remote', showTimer: { enabled: false, seconds: 30, mode: 'down' }, autopilot: { dwellMs: 5000, waitMediaEnd: false }, stale: 1 };
	const fakeSettings = {
		get doc () { return doc; },
		update (fn) {
			const draft = structuredClone(doc);
			fn(draft);
			doc = draft;
		},
	};
	const res = applySettingsImport(fakeSettings, parsed.doc);
	assert.equal(res.ok, true);
	assert.equal(doc.tallyName, 'Main');
	assert.equal(doc.screenshotDir, 'C:/shots');
	assert.equal(doc.ftbScene, 'Black');
	assert.equal(doc.lock, true);
	assert.deepEqual(doc.monitor, { fps: 4, width: 800 });
	assert.equal('stale' in doc, false);
	assert.equal(fakeSettings.update, fakeSettings.update);
	assert.equal(applySettingsImport(null, parsed.doc).ok, false);
	assert.equal(applySettingsImport(fakeSettings, []).ok, false);
}

console.log('gap-showpanel: ok');
