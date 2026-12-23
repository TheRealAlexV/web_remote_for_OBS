/**
 * Show panel: one dialog for the three show-time controls.
 *
 *   Monitors   settings.monitor.fps (0-10, 0 = off) + width (80-1280)
 *   Show timer settings.showTimer { enabled, seconds, mode: 'up'|'down' }
 *   Autopilot  settings.autopilot { dwellMs, waitMediaEnd } + Start/Stop
 *
 * Pure helpers (normalize/parse/format) are Node-safe and unit-tested;
 * setupShowPanel() needs a DOM and is called once from base.js.
 */
import { formatTime } from '../obs/ShowTimer.js';
import { clampMonitorFps, clampMonitorWidth } from '../surface/tiles/MonitorTile.js';
import { normalizeSettingsDoc } from '../core/Settings.js';

export const TIMER_SECONDS_MAX = 359999;
export const AUTOPILOT_DWELL_MS_MIN = 100;
export const AUTOPILOT_OPTIONS_MAX_MS = 3600000;
export const AUTOPILOT_DWELL_MS_MAX = 3600000;
export const SETTINGS_EXPORT_FILENAME = 'ctrlbox-settings.json';

const SETTINGS_IMPORT_KEYS = [
	'endpoints', 'monitor', 'ftbScene', 'lock', 'activeMode',
	'tallyName', 'screenshotDir', 'dskScenes', 'showTimer', 'autopilot',
];

/** Serialise the Settings document for export (whole doc, pretty JSON). */
export function buildSettingsExportText (doc) {
	const src = doc && typeof doc === 'object' && !Array.isArray(doc) ? doc : {};
	return JSON.stringify(src, null, 2) + '\n';
}

/**
 * Parse an imported settings file. Accepts either a raw settings doc or a
 * wrapper `{ settings: {...} }`. Returns { ok, doc } or { ok: false, error }.
 * Only known settings fields are imported; the rest are dropped.
 */
export function parseSettingsImport (text) {
	if (typeof text !== 'string' || text.trim() === '')
		return { ok: false, error: 'Empty settings file' };
	let raw;
	try {
		raw = JSON.parse(text);
	} catch (e) {
		return { ok: false, error: 'Not valid JSON: ' + (e && e.message ? e.message : 'parse error') };
	}
	if (!raw || typeof raw !== 'object' || Array.isArray(raw))
		return { ok: false, error: 'Settings file must contain a JSON object' };
	const inner = (raw.settings && typeof raw.settings === 'object' && !Array.isArray(raw.settings))
		? raw.settings
		: raw;
	if (!SETTINGS_IMPORT_KEYS.some((key) => Object.prototype.hasOwnProperty.call(inner, key)))
		return { ok: false, error: 'No CtrlBox settings found in file' };
	return { ok: true, doc: normalizeSettingsDoc(inner) };
}

/** Replace the stored settings doc with a normalised imported one. */
export function applySettingsImport (settings, doc) {
	if (!settings || typeof settings.update !== 'function')
		return { ok: false, error: 'Settings store unavailable' };
	if (!doc || typeof doc !== 'object' || Array.isArray(doc))
		return { ok: false, error: 'Invalid settings document' };
	const clean = normalizeSettingsDoc(doc);
	settings.update((d) => {
		for (const key of Object.keys(d))
			delete d[key];
		for (const key of Object.keys(clean))
			d[key] = clean[key];
	});
	return { ok: true, doc: clean };
}

function clampInt (value, lo, hi, fallback) {
	if (value === '' || value === null || value === undefined)
		return fallback;
	const n = Number(value);
	if (!Number.isFinite(n))
		return fallback;
	return Math.min(hi, Math.max(lo, Math.round(n)));
}

/** Parse "30", "0:30", "1:02:03" or a number into whole seconds (null = invalid). */
export function parseDurationInput (value) {
	if (typeof value === 'number') {
		if (!Number.isFinite(value) || value < 0)
			return null;
		return Math.min(TIMER_SECONDS_MAX, Math.round(value));
	}
	if (typeof value !== 'string')
		return null;
	const text = value.trim();
	if (!text)
		return null;
	if (/^\d+$/.test(text))
		return Math.min(TIMER_SECONDS_MAX, Number(text));
	const parts = text.split(':');
	if (parts.length !== 2 && parts.length !== 3)
		return null;
	if (!parts.every((part) => /^\d+$/.test(part.trim())))
		return null;
	const nums = parts.map((part) => Number(part.trim()));
	let h = 0;
	let m = 0;
	let s = 0;
	if (nums.length === 2) {
		m = nums[0];
		s = nums[1];
		if (s >= 60)
			return null;
	} else {
		h = nums[0];
		m = nums[1];
		s = nums[2];
		if (m >= 60 || s >= 60)
			return null;
	}
	return Math.min(TIMER_SECONDS_MAX, h * 3600 + m * 60 + s);
}

/** Format seconds as the duration input value ("30" / "1:30" / "1:02:03"). */
export function formatDurationInput (seconds) {
	const total = clampInt(seconds, 0, TIMER_SECONDS_MAX, 30);
	return total < 60 ? String(total) : formatTime(total);
}

export function normalizeShowTimerConfig (raw) {
	const src = (raw && typeof raw === 'object') ? raw : {};
	const seconds = clampInt(src.seconds, 0, TIMER_SECONDS_MAX, 30);
	let mode;
	if (src.mode === 'up' || src.mode === 'down')
		mode = src.mode;
	else
		mode = seconds > 0 ? 'down' : 'up';
	return {
		enabled: src.enabled === true,
		seconds,
		mode,
	};
}

export function normalizeAutopilotOptions (raw) {
	const src = (raw && typeof raw === 'object') ? raw : {};
	let dwellMs;
	if (src.dwellMs !== undefined && src.dwellMs !== null && src.dwellMs !== '') {
		dwellMs = clampInt(src.dwellMs, AUTOPILOT_DWELL_MS_MIN, AUTOPILOT_DWELL_MS_MAX, 5000);
	} else if (src.dwellSeconds !== undefined) {
		const sec = Number(src.dwellSeconds);
		dwellMs = Number.isFinite(sec)
			? clampInt(sec * 1000, AUTOPILOT_DWELL_MS_MIN, AUTOPILOT_DWELL_MS_MAX, 5000)
			: 5000;
	} else {
		dwellMs = 5000;
	}
	return {
		dwellMs,
		waitMediaEnd: src.waitMediaEnd === true,
	};
}

export function dwellSecondsFromMs (ms) {
	const value = clampInt(ms, AUTOPILOT_DWELL_MS_MIN, AUTOPILOT_DWELL_MS_MAX, 5000);
	const tenths = Math.round(value / 100) / 10;
	return tenths;
}

export function dwellMsFromSeconds (seconds, fallback = 5000) {
	const n = Number(seconds);
	if (!Number.isFinite(n))
		return fallback;
	return clampInt(n * 1000, AUTOPILOT_DWELL_MS_MIN, AUTOPILOT_DWELL_MS_MAX, fallback);
}

/** Filter raw OBS scenes to usable autopilot entries in display order. */
export function autopilotSceneList (scenes) {
	const out = [];
	for (const item of Array.isArray(scenes) ? scenes : []) {
		if (typeof item === 'string') {
			const name = item.trim();
			if (name)
				out.push(name);
			continue;
		}
		if (!item || typeof item !== 'object')
			continue;
		const name = typeof item.sceneName === 'string' ? item.sceneName
			: (typeof item.name === 'string' ? item.name : '');
		const uuid = typeof item.sceneUuid === 'string' ? item.sceneUuid
			: (typeof item.uuid === 'string' ? item.uuid : '');
		if (name || uuid)
			out.push(name ? { sceneName: name, sceneUuid: uuid || null } : { sceneName: '', sceneUuid: uuid });
	}
	return out;
}

export function autopilotSceneNames (scenes) {
	return autopilotSceneList(scenes).map((item) => (typeof item === 'string' ? item : item.sceneName)).filter(Boolean);
}

export function formatTimerStatus (timer) {
	let text = '00:00';
	let state = 'stopped';
	if (timer && typeof timer.formatted === 'function') {
		try { text = timer.formatted(); } catch { text = '00:00'; }
	}
	if (timer && timer.running) state = 'running';
	else if (timer && timer.finished) state = 'finished';
	else state = 'paused';
	return text + ' · ' + state;
}

export function formatAutopilotStatus (status, connected, availableScenes = 0) {
	if (!connected)
		return 'Disconnected — autopilot unavailable';
	const snap = (status && typeof status === 'object') ? status : {};
	const scenes = Array.isArray(snap.scenes) ? snap.scenes.length : 0;
	const total = scenes || snap.sceneCount || availableScenes || 0;
	const parts = [];
	if (!snap.active) {
		parts.push('Stopped');
		parts.push(total ? total + ' scene' + (total === 1 ? '' : 's') + ' available' : 'no scenes available');
		if (snap.lastError)
			parts.push('last error: ' + (snap.lastError.message || String(snap.lastError)));
		return parts.join(' · ');
	}
	parts.push('Running');
	parts.push('scene ' + (snap.scene || '—'));
	if (total > 0) {
		const pos = Math.max(0, Number.isFinite(snap.index) ? snap.index : 0) + 1;
		parts.push(Math.min(pos, total) + '/' + total);
	}
	if (snap.waitingMedia)
		parts.push('waiting for media end');
	else if (Number.isFinite(snap.dwellMs))
		parts.push('dwell ' + dwellSecondsFromMs(snap.dwellMs) + 's');
	if (snap.lastError)
		parts.push('error: ' + (snap.lastError.message || String(snap.lastError)));
	return parts.join(' · ');
}

export function setupShowPanel (deps = {}) {
	const doc = typeof document !== 'undefined' ? document : null;
	if (!doc)
		return null;
	const btn = doc.getElementById('cb_show_btn');
	const panel = doc.getElementById('cb_show_panel');
	if (!btn || !panel)
		return null;

	const settings = deps.settings;
	const showTimer = deps.showTimer || null;
	const autopilot = deps.autopilot || null;
	const wr = deps.wr || null;
	const toast = typeof deps.toast === 'function' ? deps.toast : () => {};
	const getScenes = typeof deps.getScenes === 'function' ? deps.getScenes : () => [];
	const isConnected = typeof deps.isConnected === 'function' ? deps.isConnected : () => false;
	const syncTimerBar = typeof deps.syncTimer === 'function' ? deps.syncTimer : () => {};
	const getDskKeyers = typeof deps.getDskKeyers === 'function' ? deps.getDskKeyers : () => [];
	const dsk = deps.dsk || null;

	let open = false;
	let autopilotOff = null;

	const make = (tag, className, text) => {
		const el = doc.createElement(tag);
		if (className) el.className = className;
		if (text !== undefined) el.textContent = text;
		return el;
	};

	const readMonitor = () => {
		const m = settings && settings.doc && settings.doc.monitor;
		return {
			fps  : clampMonitorFps(m && m.fps, 8),
			width: clampMonitorWidth(m && m.width, 320),
		};
	};
	const readTimer = () => normalizeShowTimerConfig(settings && settings.doc ? settings.doc.showTimer : {});
	const readAuto = () => normalizeAutopilotOptions(settings && settings.doc ? settings.doc.autopilot : {});

	const saveTimer = (patch) => {
		const next = normalizeShowTimerConfig({ ...readTimer(), ...patch });
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.showTimer = { ...next }; });
		return next;
	};
	const saveAuto = (opts) => {
		const next = normalizeAutopilotOptions(opts);
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.autopilot = { ...next }; });
		return next;
	};

	// --- DOM scaffold ---------------------------------------------------------

	panel.textContent = '';
	panel.setAttribute('role', 'dialog');
	panel.setAttribute('aria-modal', 'false');
	panel.setAttribute('aria-labelledby', 'cb_show_title');

	const header = make('div', 'cb-show-header');
	const title = make('h2', 'cb-show-title', 'Show');
	title.id = 'cb_show_title';
	const closeBtn = make('button', 'cb-show-close', 'Close');
	closeBtn.id = 'cb_show_close';
	closeBtn.type = 'button';
	header.appendChild(title);
	header.appendChild(closeBtn);
	panel.appendChild(header);

	const section = (id, heading) => {
		const sec = make('section', 'cb-show-section');
		sec.id = id;
		sec.setAttribute('aria-label', heading);
		const h = make('h3', 'cb-show-section__title', heading);
		sec.appendChild(h);
		return sec;
	};
	const field = (id, labelText, control, hint) => {
		const wrap = make('div', 'cb-show-field');
		const label = make('label', 'cb-show-field__label', labelText);
		label.htmlFor = id;
		wrap.appendChild(label);
		wrap.appendChild(control);
		if (hint) {
			const h = make('span', 'cb-show-field__hint', hint);
			h.id = id + '_hint';
			wrap.appendChild(h);
			control.setAttribute('aria-describedby', h.id);
		}
		return wrap;
	};

	// --- Monitors -------------------------------------------------------------

	const monSec = section('cb_show_monitors', 'Monitors');
	const monHint = make('p', 'cb-show-hint', 'Live preview refresh rate in Surface mode. 0 fps turns monitors off; width caps the screenshot width.');
	monSec.appendChild(monHint);

	const fpsInput = make('input', 'cb-show-input');
	fpsInput.id = 'cb_show_mon_fps';
	fpsInput.type = 'number';
	fpsInput.min = '0';
	fpsInput.max = '10';
	fpsInput.step = '1';
	fpsInput.inputMode = 'numeric';
	const widthInput = make('input', 'cb-show-input');
	widthInput.id = 'cb_show_mon_width';
	widthInput.type = 'number';
	widthInput.min = '80';
	widthInput.max = '1280';
	widthInput.step = '10';
	widthInput.inputMode = 'numeric';

	const monRow = make('div', 'cb-show-row');
	monRow.appendChild(field('cb_show_mon_fps', 'Frames per second (0 = off)', fpsInput, '0–10'));
	monRow.appendChild(field('cb_show_mon_width', 'Preview width (px)', widthInput, '80–1280'));
	monSec.appendChild(monRow);
	panel.appendChild(monSec);

	const applyMonitor = () => {
		const current = readMonitor();
		const fps = clampMonitorFps(fpsInput.value, current.fps);
		const width = clampMonitorWidth(widthInput.value, current.width);
		fpsInput.value = String(fps);
		widthInput.value = String(width);
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.monitor = { fps, width }; });
		if (typeof deps.onMonitorChange === 'function') {
			try { deps.onMonitorChange({ fps, width }); } catch { /* ignore */ }
		}
	};
	fpsInput.addEventListener('change', applyMonitor, false);
	widthInput.addEventListener('change', applyMonitor, false);

	// --- Show timer -----------------------------------------------------------

	const timerSec = section('cb_show_timer_section', 'Show timer');
	const timerEnabled = make('input');
	timerEnabled.id = 'cb_show_timer_enabled';
	timerEnabled.type = 'checkbox';
	const timerEnabledWrap = make('label', 'cb-show-check');
	timerEnabledWrap.htmlFor = timerEnabled.id;
	timerEnabledWrap.appendChild(timerEnabled);
	timerEnabledWrap.appendChild(make('span', '', 'Show timer in the status bar'));
	timerSec.appendChild(timerEnabledWrap);

	const timerRow = make('div', 'cb-show-row');
	const timerMode = make('select', 'cb-show-input');
	timerMode.id = 'cb_show_timer_mode';
	for (const [value, label] of [['down', 'Count down'], ['up', 'Count up']]) {
		const opt = make('option', '', label);
		opt.value = value;
		timerMode.appendChild(opt);
	}
	const timerDuration = make('input', 'cb-show-input');
	timerDuration.id = 'cb_show_timer_duration';
	timerDuration.type = 'text';
	timerDuration.inputMode = 'decimal';
	timerDuration.placeholder = '30 or 0:30';
	timerRow.appendChild(field('cb_show_timer_mode', 'Mode', timerMode));
	timerRow.appendChild(field('cb_show_timer_duration', 'Duration (seconds or m:ss)', timerDuration, 'Used for count down'));
	timerSec.appendChild(timerRow);

	const timerActions = make('div', 'cb-show-actions');
	const timerToggle = make('button', 'cb-show-btn cb-show-btn--primary', 'Start');
	timerToggle.id = 'cb_show_timer_toggle';
	timerToggle.type = 'button';
	timerToggle.setAttribute('aria-pressed', 'false');
	const timerReset = make('button', 'cb-show-btn', 'Reset');
	timerReset.id = 'cb_show_timer_reset';
	timerReset.type = 'button';
	timerActions.appendChild(timerToggle);
	timerActions.appendChild(timerReset);
	timerSec.appendChild(timerActions);

	const timerStatus = make('p', 'cb-show-status', '00:00 · paused');
	timerStatus.id = 'cb_show_timer_status';
	timerStatus.setAttribute('role', 'status');
	timerSec.appendChild(timerStatus);
	const timerError = make('p', 'cb-show-error', '');
	timerError.id = 'cb_show_timer_error';
	timerError.setAttribute('role', 'alert');
	timerError.hidden = true;
	timerSec.appendChild(timerError);
	panel.appendChild(timerSec);

	const setTimerError = (message) => {
		if (message) {
			timerError.textContent = message;
			timerError.hidden = false;
			timerDuration.setAttribute('aria-invalid', 'true');
		} else {
			timerError.textContent = '';
			timerError.hidden = true;
			timerDuration.removeAttribute('aria-invalid');
		}
	};

	const applyTimerConfig = (cfg, restartRunning) => {
		if (!showTimer)
			return;
		const wasRunning = showTimer.running;
		showTimer.countDown = cfg.mode !== 'up';
		showTimer.reset(cfg.seconds);
		if (restartRunning && wasRunning) {
			try { showTimer.start(); } catch (err) {
				toast('Show timer: ' + (err && err.message ? err.message : 'could not start'), 'error');
			}
		}
	};

	const syncTimerInputs = () => {
		const cfg = readTimer();
		timerEnabled.checked = cfg.enabled;
		timerMode.value = cfg.mode;
		if (doc.activeElement !== timerDuration)
			timerDuration.value = formatDurationInput(cfg.seconds);
		timerDuration.disabled = cfg.mode === 'up';
		syncTimerBar();
		renderTimerState();
	};

	const renderTimerState = () => {
		const cfg = readTimer();
		if (showTimer) {
			const running = !!showTimer.running;
			timerToggle.textContent = running ? 'Pause' : 'Start';
			timerToggle.setAttribute('aria-pressed', running ? 'true' : 'false');
			timerStatus.textContent = formatTimerStatus(showTimer);
		} else {
			timerToggle.disabled = true;
			timerReset.disabled = true;
			timerStatus.textContent = 'Show timer unavailable';
		}
		timerDuration.disabled = !showTimer || cfg.mode === 'up';
	};

	timerEnabled.addEventListener('change', () => {
		const enabled = timerEnabled.checked;
		const prev = readTimer();
		saveTimer({ enabled });
		if (!enabled && showTimer && showTimer.running) {
			try { showTimer.stop(); } catch { /* ignore */ }
		}
		syncTimerBar();
		renderTimerState();
	}, false);

	timerMode.addEventListener('change', () => {
		const prev = readTimer();
		const mode = timerMode.value === 'up' ? 'up' : 'down';
		const cfg = saveTimer({ mode, seconds: prev.seconds });
		setTimerError('');
		applyTimerConfig(cfg, true);
		timerDuration.value = formatDurationInput(cfg.seconds);
		timerDuration.disabled = cfg.mode === 'up';
		syncTimerBar();
		renderTimerState();
	}, false);

	timerDuration.addEventListener('change', () => {
		const parsed = parseDurationInput(timerDuration.value);
		if (parsed === null) {
			setTimerError('Enter seconds (30) or m:ss (0:30).');
			return;
		}
		setTimerError('');
		const cfg = saveTimer({ seconds: parsed });
		timerDuration.value = formatDurationInput(cfg.seconds);
		applyTimerConfig(cfg, true);
		timerDuration.disabled = cfg.mode === 'up';
		syncTimerBar();
		renderTimerState();
	}, false);

	timerToggle.addEventListener('click', () => {
		if (!showTimer) return;
		try {
			if (!showTimer.running) {
				const cfg = readTimer();
				showTimer.countDown = cfg.mode !== 'up';
				if (showTimer.countDown && showTimer.remainingSeconds() <= 0)
					showTimer.reset(cfg.seconds);
				showTimer.start();
			} else {
				showTimer.stop();
			}
		} catch (err) {
			toast('Show timer: ' + (err && err.message ? err.message : 'could not start'), 'error');
		}
		syncTimerBar();
		renderTimerState();
	}, false);

	timerReset.addEventListener('click', () => {
		if (!showTimer) return;
		const parsed = parseDurationInput(timerDuration.value);
		if (parsed === null) {
			setTimerError('Enter seconds (30) or m:ss (0:30).');
			return;
		}
		setTimerError('');
		const cfg = saveTimer({ seconds: parsed });
		timerDuration.value = formatDurationInput(cfg.seconds);
		applyTimerConfig(cfg, false);
		syncTimerBar();
		renderTimerState();
	}, false);

	// --- Autopilot ------------------------------------------------------------

	const autoSec = section('cb_show_autopilot', 'Autopilot');
	const autoHint = make('p', 'cb-show-hint', 'Cycles the program scene through the visible scene list in display order (all scenes when none are visible).');
	autoSec.appendChild(autoHint);

	const autoRow = make('div', 'cb-show-row');
	const dwellInput = make('input', 'cb-show-input');
	dwellInput.id = 'cb_show_auto_dwell';
	dwellInput.type = 'number';
	dwellInput.min = '0.1';
	dwellInput.max = '3600';
	dwellInput.step = '0.1';
	dwellInput.inputMode = 'decimal';
	const autoWait = make('input');
	autoWait.id = 'cb_show_auto_wait';
	autoWait.type = 'checkbox';
	const autoWaitWrap = make('label', 'cb-show-check');
	autoWaitWrap.htmlFor = autoWait.id;
	autoWaitWrap.appendChild(autoWait);
	autoWaitWrap.appendChild(make('span', '', 'Wait for media end'));
	autoRow.appendChild(field('cb_show_auto_dwell', 'Dwell (seconds)', dwellInput));
	autoRow.appendChild(autoWaitWrap);
	autoSec.appendChild(autoRow);

	const autoActions = make('div', 'cb-show-actions');
	const autoToggle = make('button', 'cb-show-btn cb-show-btn--primary', 'Start autopilot');
	autoToggle.id = 'cb_show_auto_toggle';
	autoToggle.type = 'button';
	autoActions.appendChild(autoToggle);
	autoSec.appendChild(autoActions);

	const autoStatus = make('p', 'cb-show-status', 'Disconnected — autopilot unavailable');
	autoStatus.id = 'cb_show_auto_status';
	autoStatus.setAttribute('role', 'status');
	autoSec.appendChild(autoStatus);
	const autoScenes = make('p', 'cb-show-hint', '');
	autoScenes.id = 'cb_show_auto_scenes';
	autoSec.appendChild(autoScenes);
	panel.appendChild(autoSec);

	// --- Tally mode scene name ------------------------------------------------
	const tallySec = section('cb_show_section_tally', 'Tally');
	const tallyInput = make('input', 'cb-show-input');
	tallyInput.type = 'text';
	tallyInput.id = 'cb_show_tally_name';
	tallyInput.placeholder = 'Scene name (empty = both buses)';
	tallySec.appendChild(field('cb_show_tally_name', 'Tally scene name', tallyInput,
		'Tally mode tab or ?tally=NAME in the URL; a URL ?tally overrides this setting.'));
	panel.appendChild(tallySec);

	// --- Fade-to-black scene --------------------------------------------------
	const ftbSec = section('cb_show_section_ftb', 'Fade to black');
	const ftbInput = make('input', 'cb-show-input');
	ftbInput.type = 'text';
	ftbInput.id = 'cb_show_ftb_scene';
	ftbInput.placeholder = 'Black';
	ftbInput.setAttribute('list', 'cb_show_ftb_scenes');
	const ftbScenes = make('datalist');
	ftbScenes.id = 'cb_show_ftb_scenes';
	ftbSec.appendChild(field('cb_show_ftb_scene', 'FTB scene', ftbInput,
		'Scene switched to on FTB; empty uses "Black". Applies to the next FTB.'));
	ftbSec.appendChild(ftbScenes);
	panel.appendChild(ftbSec);

	// --- Screenshot save directory --------------------------------------------
	const shotSec = section('cb_show_section_screenshot', 'Screenshots');
	const shotInput = make('input', 'cb-show-input');
	shotInput.type = 'text';
	shotInput.id = 'cb_show_screenshot_dir';
	shotInput.placeholder = 'OBS default when empty';
	shotSec.appendChild(field('cb_show_screenshot_dir', 'Screenshot directory', shotInput,
		'Used by STILL (screenshot.save) tiles; OBS default when empty.'));
	panel.appendChild(shotSec);

	// --- DSK default scenes ----------------------------------------------------
	const dskSec = section('cb_show_section_dsk', 'DSK default scenes');
	const dskNote = make('p', 'cb-show-hint', '');
	dskNote.id = 'cb_show_dsk_note';
	dskSec.appendChild(dskNote);
	const dskRows = make('div', 'cb-show-dsk-rows');
	dskRows.id = 'cb_show_dsk_rows';
	dskSec.appendChild(dskRows);
	panel.appendChild(dskSec);

	// --- Settings export / import -----------------------------------------------
	const settingsSec = section('cb_show_section_settings', 'Settings');
	const settingsActions = make('div', 'cb-show-actions');
	const exportBtn = make('button', 'cb-show-btn', 'Export settings');
	exportBtn.type = 'button';
	exportBtn.id = 'cb_show_settings_export';
	const importBtn = make('button', 'cb-show-btn', 'Import settings');
	importBtn.type = 'button';
	importBtn.id = 'cb_show_settings_import';
	const fileInput = make('input');
	fileInput.type = 'file';
	fileInput.id = 'cb_show_settings_file';
	fileInput.accept = '.json,application/json';
	fileInput.hidden = true;
	settingsActions.appendChild(exportBtn);
	settingsActions.appendChild(importBtn);
	settingsActions.appendChild(fileInput);
	settingsSec.appendChild(settingsActions);
	settingsSec.appendChild(make('p', 'cb-show-hint',
		'Exports only the CtrlBox settings document (JSON); import validates the object and replaces the stored settings.'));
	const settingsStatus = make('p', 'cb-show-status', '');
	settingsStatus.id = 'cb_show_settings_status';
	settingsStatus.setAttribute('role', 'status');
	settingsSec.appendChild(settingsStatus);
	panel.appendChild(settingsSec);

	const readGeneral = () => {
		const d = (settings && settings.doc) || {};
		return {
			tallyName    : typeof d.tallyName === 'string' ? d.tallyName : '',
			ftbScene     : typeof d.ftbScene === 'string' ? d.ftbScene : '',
			screenshotDir: typeof d.screenshotDir === 'string' ? d.screenshotDir : '',
			dskScenes    : (d.dskScenes && typeof d.dskScenes === 'object') ? d.dskScenes : {},
		};
	};

	const saveDskScene = (keyer, scene) => {
		const name = String(keyer || '').trim();
		if (!name || !settings || typeof settings.update !== 'function')
			return;
		const value = typeof scene === 'string' ? scene.trim() : '';
		settings.update((d) => {
			const map = (d.dskScenes && typeof d.dskScenes === 'object' && !Array.isArray(d.dskScenes))
				? { ...d.dskScenes }
				: {};
			if (value)
				map[name] = value;
			else
				delete map[name];
			d.dskScenes = map;
		});
	};

	const sceneNames = () => autopilotSceneNames(getScenes());

	const renderDsk = () => {
		if (!dskRows)
			return;
		dskRows.textContent = '';
		const keyers = [];
		let raw = [];
		try { raw = getDskKeyers(); } catch { raw = []; }
		for (const item of Array.isArray(raw) ? raw : []) {
			const name = typeof item === 'string'
				? item.trim()
				: (item && typeof item === 'object' ? String(item.name || item.dsk_name || '').trim() : '');
			if (name && !keyers.includes(name))
				keyers.push(name);
		}
		if (!keyers.length) {
			dskNote.textContent = 'No downstream keyers available — connect OBS with the obs-downstream-keyer plugin to pick default scenes.';
			return;
		}
		dskNote.textContent = 'Scene a DSK switches to when its keyer is enabled without a prior scene.';
		const scenes = sceneNames();
		const current = readGeneral().dskScenes;
		for (const keyer of keyers) {
			const sel = make('select', 'cb-show-select');
			sel.id = 'cb_show_dsk_scene_' + keyer.replace(/[^a-z0-9_-]/gi, '_');
			sel.dataset.dskKeyer = keyer;
			const none = make('option', '', 'No default');
			none.value = '';
			sel.appendChild(none);
			const seen = new Set(['']);
			for (const name of scenes) {
				if (seen.has(name))
					continue;
				seen.add(name);
				const opt = make('option', '', name);
				opt.value = name;
				sel.appendChild(opt);
			}
			const selected = typeof current[keyer] === 'string' ? current[keyer] : '';
			if (selected && !seen.has(selected)) {
				const opt = make('option', '', selected);
				opt.value = selected;
				sel.appendChild(opt);
			}
			sel.value = selected;
			sel.addEventListener('change', () => saveDskScene(keyer, sel.value), false);
			dskRows.appendChild(field(sel.id, keyer, sel, ''));
		}
	};

	const syncGeneralInputs = () => {
		const g = readGeneral();
		if (doc.activeElement !== tallyInput)
			tallyInput.value = g.tallyName;
		if (doc.activeElement !== ftbInput)
			ftbInput.value = g.ftbScene;
		if (doc.activeElement !== shotInput)
			shotInput.value = g.screenshotDir;
		ftbScenes.textContent = '';
		const sceneSet = new Set();
		for (const name of sceneNames()) {
			if (sceneSet.has(name))
				continue;
			sceneSet.add(name);
			const opt = make('option');
			opt.value = name;
			ftbScenes.appendChild(opt);
		}
		renderDsk();
	};

	tallyInput.addEventListener('change', () => {
		const value = tallyInput.value.trim();
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.tallyName = value; });
		tallyInput.value = value;
		if (typeof deps.onTallyName === 'function')
			deps.onTallyName(value);
	}, false);

	ftbInput.addEventListener('change', () => {
		const value = ftbInput.value.trim();
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.ftbScene = value ? value : null; });
		ftbInput.value = value;
		if (typeof deps.onFtbScene === 'function')
			deps.onFtbScene(value ? value : null);
	}, false);

	shotInput.addEventListener('change', () => {
		const value = shotInput.value.trim();
		if (settings && typeof settings.update === 'function')
			settings.update((d) => { d.screenshotDir = value; });
		shotInput.value = value;
	}, false);

	const setSettingsStatus = (message, isError) => {
		settingsStatus.textContent = message || '';
		settingsStatus.classList.toggle('cb-show-status--error', isError === true);
	};

	exportBtn.addEventListener('click', () => {
		try {
			const text = buildSettingsExportText(settings && settings.doc ? settings.doc : {});
			const blob = new Blob([text], { type: 'application/json' });
			const url = URL.createObjectURL(blob);
			const a = doc.createElement('a');
			a.href = url;
			a.download = SETTINGS_EXPORT_FILENAME;
			a.style.display = 'none';
			doc.body.appendChild(a);
			a.click();
			doc.body.removeChild(a);
			window.setTimeout(() => { try { URL.revokeObjectURL(url); } catch { /* ignore */ } }, 1000);
			setSettingsStatus('Exported ' + SETTINGS_EXPORT_FILENAME, false);
		} catch (err) {
			const message = 'Export failed: ' + (err && err.message ? err.message : String(err));
			setSettingsStatus(message, true);
			toast(message, 'error');
		}
	}, false);

	importBtn.addEventListener('click', () => {
		fileInput.value = '';
		if (typeof fileInput.click === 'function')
			fileInput.click();
	}, false);

	fileInput.addEventListener('change', () => {
		const file = fileInput.files && fileInput.files[0];
		if (!file)
			return;
		Promise.resolve(typeof file.text === 'function' ? file.text() : '').then((text) => {
			const parsed = parseSettingsImport(text);
			if (!parsed.ok) {
				setSettingsStatus(parsed.error, true);
				toast('Settings import: ' + parsed.error, 'error');
				return;
			}
			const applied = applySettingsImport(settings, parsed.doc);
			if (!applied.ok) {
				setSettingsStatus(applied.error, true);
				toast('Settings import: ' + applied.error, 'error');
				return;
			}
			setSettingsStatus('Imported settings', false);
			toast('Settings imported', 'info');
			if (typeof deps.onSettingsApplied === 'function') {
				try { deps.onSettingsApplied(applied.doc); } catch (e) { /* ignore */ }
			}
			syncGeneralInputs();
			renderAuto();
			renderTimerState();
		}).catch((err) => {
			const message = 'Import failed: ' + (err && err.message ? err.message : String(err));
			setSettingsStatus(message, true);
			toast(message, 'error');
		});
	}, false);

	const dskListener = dsk && typeof dsk.on === 'function'
		? dsk.on('change', () => { if (open) renderDsk(); })
		: null;

	const applyAutoOptionsToInstance = (opts) => {
		if (!autopilot) return;
		autopilot.dwellMs = opts.dwellMs;
		autopilot.waitMediaEnd = opts.waitMediaEnd;
	};

	const renderAuto = () => {
		const connected = !!isConnected();
		const opts = readAuto();
		if (doc.activeElement !== dwellInput)
			dwellInput.value = String(dwellSecondsFromMs(opts.dwellMs));
		autoWait.checked = opts.waitMediaEnd === true;
		const status = autopilot && typeof autopilot.status === 'function'
			? autopilot.status()
			: { active: false, index: 0, scene: '', sceneCount: 0, scenes: [], dwellMs: opts.dwellMs, waitMediaEnd: opts.waitMediaEnd, waitingMedia: false, lastError: null };
		const sceneList = autopilotSceneList(getScenes());
		const names = autopilotSceneNames(sceneList);
		autoScenes.textContent = names.length ? 'Scenes: ' + names.join(' → ') : 'Scenes: none available';
		autoStatus.textContent = formatAutopilotStatus(status, connected, names.length);
		const active = !!status.active;
		autoToggle.textContent = active ? 'Stop autopilot' : 'Start autopilot';
		autoToggle.setAttribute('aria-pressed', active ? 'true' : 'false');
		autoToggle.disabled = !autopilot || (!connected && !active);
		if (!connected && !active)
			autoToggle.title = 'Disconnected from OBS';
		else if (!names.length && !active)
			autoToggle.title = 'No scenes available';
		else
			autoToggle.removeAttribute('title');
	};

	dwellInput.addEventListener('change', () => {
		const parsed = parseFloat(dwellInput.value);
		if (!Number.isFinite(parsed) || parsed <= 0) {
			dwellInput.value = String(dwellSecondsFromMs(readAuto().dwellMs));
			dwellInput.setAttribute('aria-invalid', 'true');
			toast('Autopilot dwell must be between 0.1 and 3600 seconds', 'error');
			return;
		}
		dwellInput.removeAttribute('aria-invalid');
		const opts = saveAuto({ dwellMs: dwellMsFromSeconds(parsed), waitMediaEnd: autoWait.checked });
		dwellInput.value = String(dwellSecondsFromMs(opts.dwellMs));
		applyAutoOptionsToInstance(opts);
		renderAuto();
	}, false);

	autoWait.addEventListener('change', () => {
		const opts = saveAuto({ dwellMs: readAuto().dwellMs, waitMediaEnd: autoWait.checked });
		applyAutoOptionsToInstance(opts);
		renderAuto();
	}, false);

	autoToggle.addEventListener('click', () => {
		if (!autopilot) return;
		const status = typeof autopilot.status === 'function' ? autopilot.status() : {};
		if (status.active) {
			try { autopilot.stop(); } catch (err) {
				toast('Autopilot: ' + (err && err.message ? err.message : 'could not stop'), 'error');
			}
			renderAuto();
			return;
		}
		if (!isConnected()) {
			renderAuto();
			toast('Autopilot: not connected to OBS', 'error');
			return;
		}
		// Apply the option inputs before starting so the first dwell uses them.
		const parsed = parseFloat(dwellInput.value);
		const dwellMs = Number.isFinite(parsed) && parsed > 0
			? dwellMsFromSeconds(parsed, readAuto().dwellMs)
			: readAuto().dwellMs;
		const opts = saveAuto({ dwellMs, waitMediaEnd: autoWait.checked });
		applyAutoOptionsToInstance(opts);
		const scenes = autopilotSceneList(getScenes());
		if (!scenes.length) {
			renderAuto();
			toast('Autopilot: no scenes available', 'error');
			return;
		}
		try {
			autopilot.start(scenes, { dwellMs: opts.dwellMs, waitMediaEnd: opts.waitMediaEnd });
			renderAuto();
		} catch (err) {
			renderAuto();
			toast('Autopilot: ' + (err && err.message ? err.message : 'could not start'), 'error');
		}
	}, false);

	if (autopilot && typeof autopilot.on === 'function') {
		try {
			const off = autopilot.on('change', () => renderAuto());
			if (typeof off === 'function') autopilotOff = off;
		} catch { /* status updates stay best-effort */ }
	}

	// --- open/close + shared refresh ------------------------------------------

	const render = () => {
		const mon = readMonitor();
		fpsInput.value = String(mon.fps);
		widthInput.value = String(mon.width);
		syncTimerInputs();
		syncGeneralInputs();
		renderAuto();
	};

	const setOpen = (next) => {
		open = !!next;
		panel.hidden = !open;
		btn.setAttribute('aria-expanded', open ? 'true' : 'false');
		if (open) {
			if (typeof deps.onOpen === 'function') {
				try { deps.onOpen(); } catch { /* ignore */ }
			}
			render();
			if (typeof closeBtn.focus === 'function') closeBtn.focus();
		}
	};

	btn.addEventListener('click', () => {
		if (!open && typeof deps.onOpen === 'function') {
			try { deps.onOpen(); } catch { /* ignore */ }
		}
		setOpen(!open);
	}, false);
	closeBtn.addEventListener('click', () => {
		setOpen(false);
		if (typeof btn.focus === 'function') btn.focus();
	}, false);

	doc.addEventListener('keydown', (ev) => {
		if (ev.key === 'Escape' && open) {
			setOpen(false);
			if (typeof btn.focus === 'function') btn.focus();
		}
	}, false);

	// Keep the timer status text current on every ShowTimer tick (wired by
	// WebRemote.init_ctrlbox -> on_timer_tick).
	if (wr) {
		wr.on_timer_tick = () => {
			renderTimerState();
		};
	}

	renderAuto();
	render();

	return {
		open: () => setOpen(true),
		close: () => setOpen(false),
		isOpen: () => open,
		refresh: () => { if (open) render(); else renderAuto(); },
		syncConnection: () => renderAuto(),
		destroy: () => {
			if (typeof autopilotOff === 'function') {
				try { autopilotOff(); } catch { /* ignore */ }
				autopilotOff = null;
			}
			if (typeof dskListener === 'function') {
				try { dskListener(); } catch { /* ignore */ }
			}
		},
	};
}

export default { setupShowPanel };
