/**
 * Settings: app-level configuration, one versioned blob under ctrlbox.settings.
 *
 * Endpoints: [{ id, name, baseUrl, via: 'direct' | 'proxy', healthPath?, pollMs? }]
 * monitor:   { fps: 8, width: 320 } (fps 0 = monitors off)
 * ftbScene:  string | null
 * tallyName: string (scene name for Tally mode; '' = both bus scenes)
 * screenshotDir: string ('' = OBS default)
 * dskScenes: { [dsk keyer name]: scene name }
 * lock:      boolean
 * activeMode:'remote' | 'surface' | 'tally'
 * showTimer: { enabled: false, seconds: 30, mode: 'down' | 'up' }
 * autopilot: { dwellMs: 5000, waitMediaEnd: false }
 */
import { VersionedStore } from './Store.js';

export const SETTINGS_KEY     = 'ctrlbox.settings';
export const SETTINGS_VERSION = 1;

function defaults () {
	return {
		endpoints : [],
		monitor   : { fps: 8, width: 320 },
		ftbScene     : null,
		tallyName    : '',
		screenshotDir: '',
		dskScenes    : {},
		lock         : false,
		activeMode   : 'remote',
		showTimer    : { enabled: false, seconds: 30, mode: 'down' },
		autopilot    : { dwellMs: 5000, waitMediaEnd: false },
	};
}

function clamp (n, lo, hi, fallback) {
	const v = Number(n);

	if (!Number.isFinite(v))
		return fallback;

	return Math.min(hi, Math.max(lo, v));
}

function normalizeEndpoint (raw, index, seen) {
	if (!raw || typeof raw !== 'object')
		return null;

	let id = typeof raw.id === 'string' && raw.id !== '' ? raw.id : 'endpoint-' + (index + 1);

	while (seen.has(id))
		id = id + '-' + (index + 1);

	seen.add(id);

	const via = raw.via === 'proxy' ? 'proxy' : 'direct';
	const ep  = {
		id     : id,
		name   : typeof raw.name === 'string' && raw.name !== '' ? raw.name : id,
		baseUrl: typeof raw.baseUrl === 'string' ? raw.baseUrl : '',
		via    : via,
	};

	if (typeof raw.healthPath === 'string' && raw.healthPath !== '')
		ep.healthPath = raw.healthPath;

	if (Number.isFinite(Number(raw.pollMs)) && Number(raw.pollMs) > 0)
		ep.pollMs = Number(raw.pollMs);

	return ep;
}

/** Clean a DSK keyer -> default scene map (drops empty/non-string entries). */
export function normalizeDskScenes (raw) {
	const out = {};
	if (!raw || typeof raw !== 'object' || Array.isArray(raw))
		return out;
	for (const [key, value] of Object.entries(raw)) {
		const name = typeof key === 'string' ? key.trim() : '';
		const scene = typeof value === 'string' ? value.trim() : '';
		if (name && scene)
			out[name] = scene;
	}
	return out;
}

function migrate (oldDoc) {
	const d = defaults();

	if (!oldDoc || typeof oldDoc !== 'object' || Array.isArray(oldDoc))
		return d;

	if (Array.isArray(oldDoc.endpoints)) {
		const seen = new Set();
		d.endpoints = oldDoc.endpoints
			.map((ep, i) => normalizeEndpoint(ep, i, seen))
			.filter(Boolean);
	}

	if (oldDoc.monitor && typeof oldDoc.monitor === 'object') {
		d.monitor = {
			fps  : Math.round(clamp(oldDoc.monitor.fps, 0, 60, 8)),
			width: Math.round(clamp(oldDoc.monitor.width, 80, 1920, 320)),
		};
	}

	if (typeof oldDoc.ftbScene === 'string' && oldDoc.ftbScene.trim() !== '')
		d.ftbScene = oldDoc.ftbScene.trim();

	if (typeof oldDoc.tallyName === 'string')
		d.tallyName = oldDoc.tallyName.trim();

	if (typeof oldDoc.screenshotDir === 'string')
		d.screenshotDir = oldDoc.screenshotDir.trim();

	if (oldDoc.dskScenes !== undefined)
		d.dskScenes = normalizeDskScenes(oldDoc.dskScenes);

	if (typeof oldDoc.lock === 'boolean')
		d.lock = oldDoc.lock;

	if (typeof oldDoc.activeMode === 'string' && oldDoc.activeMode !== '')
		d.activeMode = oldDoc.activeMode;

	if (oldDoc.showTimer && typeof oldDoc.showTimer === 'object') {
		const seconds = Math.max(0, Number.isFinite(Number(oldDoc.showTimer.seconds)) ? Number(oldDoc.showTimer.seconds) : 30);
		d.showTimer = {
			enabled: oldDoc.showTimer.enabled === true,
			seconds,
			mode   : oldDoc.showTimer.mode === 'up' ? 'up'
				: oldDoc.showTimer.mode === 'down' ? 'down'
					: (seconds > 0 ? 'down' : 'up'),
		};
	}

	if (oldDoc.autopilot && typeof oldDoc.autopilot === 'object') {
		d.autopilot = {
			dwellMs     : Math.round(clamp(oldDoc.autopilot.dwellMs, 100, 3600000, 5000)),
			waitMediaEnd: oldDoc.autopilot.waitMediaEnd === true,
		};
	}

	return d;
}

export class Settings extends VersionedStore {
	constructor (opts = {}) {
		super(SETTINGS_KEY, SETTINGS_VERSION, defaults, migrate, opts);
	}
}

/**
 * Normalise any imported/old settings document into a complete settings doc.
 * Pure and Node-safe: used by migrate() and by the Show dialog import.
 */
export function normalizeSettingsDoc (raw) {
	return migrate(raw);
}

export default Settings;
