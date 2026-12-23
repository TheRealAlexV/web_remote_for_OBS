/**
 * Settings: app-level configuration, one versioned blob under ctrlbox.settings.
 *
 * Endpoints: [{ id, name, baseUrl, via: 'direct' | 'proxy', healthPath?, pollMs? }]
 * monitor:   { fps: 8, width: 320 }
 * ftbScene:  string | null
 * lock:      boolean
 * activeMode:'remote'
 * showTimer: { enabled: false, seconds: 30 }
 */
import { VersionedStore } from './Store.js';

export const SETTINGS_KEY     = 'ctrlbox.settings';
export const SETTINGS_VERSION = 1;

function defaults () {
	return {
		endpoints : [],
		monitor   : { fps: 8, width: 320 },
		ftbScene  : null,
		lock      : false,
		activeMode: 'remote',
		showTimer : { enabled: false, seconds: 30 },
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

function migrate (oldDoc, oldV) {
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
			fps  : Math.round(clamp(oldDoc.monitor.fps, 1, 60, 8)),
			width: Math.round(clamp(oldDoc.monitor.width, 80, 1920, 320)),
		};
	}

	if (typeof oldDoc.ftbScene === 'string' && oldDoc.ftbScene !== '')
		d.ftbScene = oldDoc.ftbScene;

	if (typeof oldDoc.lock === 'boolean')
		d.lock = oldDoc.lock;

	if (typeof oldDoc.activeMode === 'string' && oldDoc.activeMode !== '')
		d.activeMode = oldDoc.activeMode;

	if (oldDoc.showTimer && typeof oldDoc.showTimer === 'object') {
		d.showTimer = {
			enabled: oldDoc.showTimer.enabled === true,
			seconds: Math.max(0, Number.isFinite(Number(oldDoc.showTimer.seconds)) ? Number(oldDoc.showTimer.seconds) : 30),
		};
	}

	return d;
}

export class Settings extends VersionedStore {
	constructor (opts = {}) {
		super(SETTINGS_KEY, SETTINGS_VERSION, defaults, migrate, opts);
	}
}

export default Settings;
