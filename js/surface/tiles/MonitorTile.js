/**
 * MonitorTile: live preview image with a name strip.
 *
 * Source binding (tile.style):
 *   source: 'program' | 'preview' | '<scene or source name>'
 *   monitorSource / tile.monitor.source / tile.source are accepted aliases.
 * A bare monitor tile (no style.src static image) defaults to 'program'.
 * Static preview URLs (derived.url / derived.preview / style.src) still render
 * when no live poller is running or the tile has no bound source.
 *
 * Live frames come from ctx.monitors (SurfaceApp's MonitorPool), which owns one
 * MonitorPoller per visible monitor tile. Without ctx.monitors the tile keeps
 * its placeholder/static behaviour.
 */
import { createShell, applyShell } from './base.js';

export const MONITOR_FPS_MAX = 10;
export const MONITOR_WIDTH_MIN = 80;
export const MONITOR_WIDTH_MAX = 1280;

function clampNumber (value, lo, hi, fallback) {
	if (value === '' || value === null || value === undefined)
		return fallback;
	const n = Number(value);
	if (!Number.isFinite(n))
		return fallback;
	return Math.min(hi, Math.max(lo, Math.round(n)));
}

export function clampMonitorFps (value, fallback = 8) {
	return clampNumber(value, 0, MONITOR_FPS_MAX, fallback);
}

export function clampMonitorWidth (value, fallback = 320) {
	return clampNumber(value, MONITOR_WIDTH_MIN, MONITOR_WIDTH_MAX, fallback);
}

/** Resolve a tile's monitor binding to an OBS source/scene name ('' = none). */
export function resolveMonitorSource (tile, state) {
	if (!tile || typeof tile !== 'object')
		return '';
	const style = (tile.style && typeof tile.style === 'object') ? tile.style : {};
	let raw = style.source;
	if (raw === undefined)
		raw = style.monitorSource;
	if (raw === undefined && tile.monitor && typeof tile.monitor === 'object')
		raw = tile.monitor.source;
	if (raw === undefined)
		raw = tile.source;
	if (raw && typeof raw === 'object')
		raw = raw.sourceName || raw.name || '';
	if (typeof raw !== 'string')
		raw = '';
	raw = raw.trim();
	if (!raw) {
		// A static preview URL means the tile is not live-bound.
		if (typeof style.src === 'string' && style.src.trim() !== '')
			return '';
		raw = 'program';
	}
	const key = raw.toLowerCase();
	if (key === 'program' || key === 'preview') {
		const slot = state && typeof state === 'object' ? state[key] : null;
		return (slot && typeof slot.name === 'string' && slot.name) ? slot.name : '';
	}
	return raw;
}

function callSafely (fn, ...args) {
	if (typeof fn !== 'function')
		return;
	try { fn(...args); } catch (e) { /* handlers must not break polling */ }
}

/**
 * MonitorPool: lifecycle controller for monitor tile pollers.
 *
 * One poller per tile id, created through the injected factory and started with
 * the current source/fps/width. Pollers run only while active (active page,
 * mounted, RUN mode), while fps > 0 (0 = monitors off) and while a source
 * resolves. Changing source/fps/width restarts that tile's poller; leaving the
 * page (detach) or becoming inactive stops it. No DOM or timer access here, so
 * the lifecycle is unit-testable in Node with a fake poller.
 */
export class MonitorPool {
	constructor (options = {}) {
		this.createPoller = typeof options.createPoller === 'function' ? options.createPoller : null;
		this.getFps = typeof options.getFps === 'function' ? options.getFps : (() => 8);
		this.getWidth = typeof options.getWidth === 'function' ? options.getWidth : (() => 320);
		this.getSource = typeof options.getSource === 'function'
			? options.getSource
			: (tile) => resolveMonitorSource(tile, {});
		this._entries = new Map();
		this._active = false;
	}

	get active () { return this._active; }

	setActive (active) {
		const next = !!active;
		if (next !== this._active) {
			this._active = next;
			this._syncAll();
		} else {
			this._syncAll();
		}
	}

	attach (tile, handlers = {}) {
		if (!tile || (typeof tile.id !== 'string' && typeof tile.id !== 'number'))
			throw new TypeError('MonitorPool.attach: tile with id required');
		const id = tile.id;
		let entry = this._entries.get(id);
		if (!entry) {
			entry = {
				id,
				tile,
				poller     : null,
				key        : '',
				source     : '',
				fps        : 0,
				width      : 0,
				frame      : null,
				error      : null,
				status     : 'idle',
				handlers   : new Set(),
			};
			this._entries.set(id, entry);
		} else {
			entry.tile = tile;
		}
		const handler = {
			onFrame : handlers.onFrame,
			onError : handlers.onError,
			onStatus: handlers.onStatus,
		};
		entry.handlers.add(handler);
		this._syncEntry(entry);
		this._deliver(entry, handler);

		return {
			id,
			detach: () => this._detach(entry, handler),
			update: (nextTile) => {
				if (!nextTile) return;
				entry.tile = nextTile;
				this._syncEntry(entry);
			},
		};
	}

	sync () {
		this._syncAll();
	}

	destroy () {
		for (const entry of this._entries.values())
			this._stopPoller(entry);
		this._entries.clear();
		this._active = false;
	}

	_syncAll () {
		for (const entry of Array.from(this._entries.values()))
			this._syncEntry(entry);
	}

	_detach (entry, handler) {
		entry.handlers.delete(handler);
		if (entry.handlers.size === 0) {
			this._stopPoller(entry);
			this._entries.delete(entry.id);
		}
	}

	_syncEntry (entry) {
		const fps = clampMonitorFps(this.getFps(), 8);
		const width = clampMonitorWidth(this.getWidth(), 320);
		let source = '';
		let status;

		if (!this._active)
			status = 'idle';
		else if (fps <= 0)
			status = 'off';
		else {
			try { source = this.getSource(entry.tile) || ''; } catch { source = ''; }
			status = source ? 'live' : 'no-source';
		}

		const wantKey = status === 'live' ? source + '\u0000' + fps + '\u0000' + width : '';

		if (!wantKey) {
			if (entry.poller)
				this._stopPoller(entry);
			entry.key = '';
			entry.source = '';
			entry.fps = fps;
			entry.width = width;
			entry.frame = null;
			entry.error = null;
			if (entry.status !== status)
				this._emitStatus(entry, status);
			return;
		}

		if (entry.poller && entry.key === wantKey)
			return;

		const sourceChanged = entry.source !== source;
		if (entry.poller)
			this._stopPoller(entry);
		if (sourceChanged) {
			entry.frame = null;
			entry.error = null;
		}
		entry.source = source;
		entry.fps = fps;
		entry.width = width;
		entry.key = wantKey;

		if (!this.createPoller) {
			this._failEntry(entry, new Error('Monitor factory unavailable'));
			return;
		}

		let poller = null;
		try {
			poller = this.createPoller({
				fps,
				width,
				onFrame: (url) => this._onFrame(entry, poller, url),
				onError: (err) => this._onError(entry, poller, err),
			});
		} catch (err) {
			this._failEntry(entry, err);
			return;
		}
		if (!poller || typeof poller.start !== 'function') {
			this._failEntry(entry, new Error('Monitor factory returned no poller'));
			return;
		}
		entry.poller = poller;
		try {
			poller.start(source, { fps, width });
		} catch (err) {
			entry.poller = null;
			entry.key = '';
			this._failEntry(entry, err);
			return;
		}
		if (entry.error) {
			entry.error = null;
		}
		if (entry.status !== 'live')
			this._emitStatus(entry, 'live');
	}

	_failEntry (entry, err) {
		entry.error = err || new Error('Preview error');
		entry.frame = null;
		entry.key = '';
		this._stopPoller(entry);
		this._emitStatus(entry, 'error');
		for (const handler of entry.handlers)
			callSafely(handler.onError, entry.error);
	}

	_stopPoller (entry) {
		const poller = entry.poller;
		entry.poller = null;
		entry.key = '';
		if (poller && typeof poller.stop === 'function') {
			try { poller.stop(); } catch (e) { /* ignore */ }
		}
	}

	_emitStatus (entry, status) {
		entry.status = status;
		for (const handler of entry.handlers)
			callSafely(handler.onStatus, status, entry.error);
	}

	_deliver (entry, handler) {
		callSafely(handler.onStatus, entry.status, entry.error);
		if (entry.frame)
			callSafely(handler.onFrame, entry.frame);
		else if (entry.status === 'error' && entry.error)
			callSafely(handler.onError, entry.error);
	}

	_onFrame (entry, poller, url) {
		if (!this._active || this._entries.get(entry.id) !== entry || entry.poller !== poller)
			return;
		if (typeof url !== 'string' || url === '')
			return;
		entry.frame = url;
		entry.error = null;
		if (entry.status !== 'live')
			this._emitStatus(entry, 'live');
		for (const handler of entry.handlers)
			callSafely(handler.onFrame, url);
	}

	_onError (entry, poller, err) {
		if (!this._active || this._entries.get(entry.id) !== entry || entry.poller !== poller)
			return;
		const error = err || new Error('Preview error');
		entry.error = error;
		entry.frame = null;
		if (entry.status !== 'error')
			this._emitStatus(entry, 'error');
		for (const handler of entry.handlers)
			callSafely(handler.onError, error);
	}
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const clickable = Array.isArray(tile.actions && tile.actions.press) && tile.actions.press.length > 0;
	const shell = createShell(tile, ctx, { interactive: clickable });
	const img = doc.createElement('img');
	const strip = doc.createElement('span');
	const placeholder = doc.createElement('span');

	img.className = 'cb-monitor__img';
	img.alt = '';
	img.hidden = true;
	strip.className = 'cb-monitor__name';
	placeholder.className = 'cb-monitor__placeholder';
	placeholder.textContent = 'No preview';

	shell.parts.labelEl.remove();
	shell.parts.content.textContent = '';
	shell.parts.content.appendChild(img);
	shell.parts.content.appendChild(placeholder);
	shell.parts.content.appendChild(strip);

	const pool = (ctx && ctx.monitors && typeof ctx.monitors.attach === 'function') ? ctx.monitors : null;
	let currentTile = tile;
	let baseUrl = '';
	let liveFrame = '';
	let liveStatus = 'idle';
	let liveError = null;
	let token = null;

	const render = () => {
		const label = (currentTile && currentTile.label) || 'Monitor';
		let url = liveFrame;
		let text = '';
		if (!url) {
			if (liveStatus === 'off')
				text = 'Monitors off';
			else if (liveStatus === 'error')
				text = 'Preview error';
			else if (liveStatus === 'live')
				text = 'Loading preview…';
			else if (baseUrl && (!pool || liveStatus === 'idle' || liveStatus === 'no-source'))
				url = baseUrl;
			else
				text = 'No preview';
		}
		if (url) {
			img.hidden = false;
			placeholder.hidden = true;
			if (img.getAttribute('src') !== url) img.setAttribute('src', url);
			shell.root.dataset.available = 'true';
		} else {
			img.hidden = true;
			img.removeAttribute('src');
			placeholder.hidden = false;
			placeholder.textContent = text || 'No preview';
			shell.root.dataset.available = 'false';
		}
		shell.root.dataset.monitorStatus = pool ? liveStatus : 'static';
		if (liveStatus === 'error' && liveError) {
			shell.root.dataset.monitorError = 'true';
			shell.root.setAttribute('title', 'Preview error: ' + (liveError.message || String(liveError)));
		} else {
			delete shell.root.dataset.monitorError;
			shell.root.removeAttribute('title');
		}
		shell.root.setAttribute('role', 'img');
		const suffix = url ? ' preview'
			: liveStatus === 'off' ? ' (monitors off)'
				: liveStatus === 'error' ? ' (preview error)'
					: ' (no preview)';
		shell.root.setAttribute('aria-label', label + suffix);
	};

	const handlers = {
		onStatus (status) {
			liveStatus = status || 'idle';
			if (liveStatus !== 'error')
				liveError = null;
			if (liveStatus === 'off' || liveStatus === 'idle' || liveStatus === 'no-source')
				liveFrame = '';
			render();
		},
		onFrame (url) {
			if (typeof url !== 'string' || url === '')
				return;
			liveFrame = url;
			liveError = null;
			if (liveStatus !== 'live')
				liveStatus = 'live';
			render();
		},
		onError (err) {
			liveError = err || new Error('Preview error');
			liveFrame = '';
			liveStatus = 'error';
			render();
		},
	};

	const ctrl = {
		type: 'monitor',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			currentTile = nextTile;
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			const d = derived || {};
			baseUrl = (typeof d.url === 'string' && d.url)
				|| (typeof d.preview === 'string' && d.preview)
				|| (nextTile.style && typeof nextTile.style.src === 'string' ? nextTile.style.src : '');
			strip.textContent = nextTile.label || '';
			if (token) token.update(nextTile);
			render();
		},
		destroy () {
			if (token) {
				try { token.detach(); } catch { /* ignore */ }
				token = null;
			}
			shell.root.remove();
		},
	};

	if (pool)
		token = pool.attach(tile, handlers);

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
