/**
 * CtrlBox feedback hub.
 *
 *	import { FeedbackHub } from './js/actions/Feedback.js';
 *	const hub = new FeedbackHub({ state, fetch, wrc, endpoints, settings, origin, token, now, setTimeout, clearTimeout });
 *	const off = hub.subscribe(binding, (value) => { ... });
 *	off(); // stops polling when the last subscriber for a binding leaves
 *
 * Bindings:
 *	{ adapter: 'obs', type: '<feedback type>', params: { ... }, everyMs? }
 *		Reads the injected ObsState-like getter (see obsAdapter.js) first, then
 *		falls back to ctx.wrc.call. Polls only when everyMs / pollMs > 0; call
 *		hub.refresh() when the OBS state layer notifies a change.
 *
 *	{ adapter: 'http', type: 'poll', params: { endpoint, path, jsonPath, everyMs } }
 *		One shared poller per endpoint id + path. Each binding applies its own
 *		jsonPath to the shared response body.
 *
 * Constructor deps (all optional, injectable for Node tests):
 *	{
 *		state: ObsState-like | (() => ObsState-like),
 *		fetch: typeof fetch,
 *		wrc: { call, safeCall },
 *		endpoints: Endpoint[] | getter,
 *		settings: { endpoints?, token?, vars? },
 *		origin: string,   // proxy origin, defaults to location.origin
 *		token: string,    // CtrlBox server bearer token
 *		now, setTimeout, clearTimeout,
 *		vars: { [key]: value }
 *	}
 */

import * as obsAdapter from './obsAdapter.js';
import * as httpAdapter from './httpAdapter.js';

const DEFAULT_POLL_MS = 1000;

function stableStringify (value) {
	if (value === null || typeof value !== 'object')
		return JSON.stringify(value);
	if (Array.isArray(value))
		return `[${value.map((item) => stableStringify(item)).join(',')}]`;
	const keys = Object.keys(value).sort();
	const parts = keys
		.filter((key) => value[key] !== undefined)
		.map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
	return `{${parts.join(',')}}`;
}

function bindingKey (binding) {
	const normalized = { adapter: binding.adapter || 'obs', type: binding.type, params: binding.params || {} };
	return stableStringify(normalized);
}

function sameValue (a, b) {
	if (Object.is(a, b))
		return true;
	if (a && b && typeof a === 'object' && typeof b === 'object') {
		try { return JSON.stringify(a) === JSON.stringify(b); } catch { return false; }
	}
	return false;
}

/**
 * Mini JSONPath resolver: supports `$`, `$.a.b`, `$.a[0].b`, `$['a']`.
 * Returns undefined for missing paths or malformed expressions.
 */
export function resolveJsonPath (value, path) {
	if (path === undefined || path === null || path === '' || path === '$')
		return value;
	if (typeof path !== 'string')
		return undefined;
	const s = path.trim();
	if (s[0] !== '$')
		return undefined;
	let current = value;
	let i = 1;
	while (i < s.length) {
		const ch = s[i];
		if (ch === '.') {
			i += 1;
			const match = /^[A-Za-z0-9_$-]+/.exec(s.slice(i));
			if (!match)
				return undefined;
			const key = match[0];
			i += key.length;
			if (current === null || current === undefined)
				return undefined;
			current = current[key];
		} else if (ch === '[') {
			const end = s.indexOf(']', i + 1);
			if (end < 0)
				return undefined;
			const inner = s.slice(i + 1, end).trim();
			i = end + 1;
			if (current === null || current === undefined)
				return undefined;
			if ((inner.startsWith('"') && inner.endsWith('"')) || (inner.startsWith("'") && inner.endsWith("'"))) {
				const key = inner.slice(1, -1);
				current = current[key];
			} else {
				if (!/^-?\d+$/.test(inner))
					return undefined;
				current = current[Number(inner)];
			}
		} else {
			return undefined;
		}
	}
	return current;
}

export class FeedbackHub {
	constructor (deps = {}) {
		this.deps = deps || {};
		this.entries = new Map(); // binding key -> entry
		this.pollers = new Map(); // endpoint|path -> shared HTTP poller
	}

	subscribe (binding, callback) {
		if (!binding || typeof binding !== 'object')
			throw new TypeError('binding must be an object');
		if (typeof binding.type !== 'string' || !binding.type)
			throw new TypeError('binding.type must be a non-empty string');
		if (typeof callback !== 'function')
			throw new TypeError('callback must be a function');
		const adapterId = binding.adapter || 'obs';
		if (adapterId !== 'obs' && adapterId !== 'http')
			throw new Error(`Unknown feedback adapter: ${adapterId}`);
		if (adapterId === 'http') {
			if (binding.type !== 'poll')
				throw new Error(`Unknown HTTP feedback type: ${binding.type}`);
			const params = binding.params || {};
			if (!params.endpoint)
				throw new Error('HTTP poll binding needs params.endpoint');
		}

		const key = bindingKey(binding);
		let entry = this.entries.get(key);
		if (!entry) {
			entry = {
				key,
				binding,
				adapterId,
				callbacks: new Set(),
				value: undefined,
				hasValue: false,
				stopped: false,
				pollerKey: null,
				obsTimer: null,
			};
			this.entries.set(key, entry);
			entry.callbacks.add(callback);
			this._startEntry(entry);
		} else {
			entry.callbacks.add(callback);
			if (entry.hasValue) {
				try { callback(entry.value); } catch { /* subscriber-owned */ }
			}
		}

		let active = true;
		return () => {
			if (!active)
				return;
			active = false;
			const current = this.entries.get(key);
			if (!current)
				return;
			current.callbacks.delete(callback);
			if (current.callbacks.size > 0)
				return;
			current.stopped = true;
			this._stopEntry(current);
			this.entries.delete(key);
		};
	}

	async refresh () {
		const pending = [];
		for (const entry of [...this.entries.values()]) {
			if (entry.adapterId === 'obs' && !entry.stopped)
				pending.push(this._readObs(entry));
		}
		await Promise.all(pending);
	}

	close () {
		for (const entry of [...this.entries.values()]) {
			entry.stopped = true;
			this._stopEntry(entry);
		}
		this.entries.clear();
		for (const poller of [...this.pollers.values()]) {
			poller.stopped = true;
			this._clearTimer(poller.timer);
			poller.timer = null;
		}
		this.pollers.clear();
	}

	_endpoints () {
		const source = this.deps.endpoints !== undefined ? this.deps.endpoints : (this.deps.settings && this.deps.settings.endpoints);
		if (typeof source === 'function') {
			try { return source(); } catch { return undefined; }
		}
		return source;
	}

	_setTimeout (fn, ms) {
		if (typeof this.deps.setTimeout === 'function')
			return this.deps.setTimeout(fn, ms);
		return globalThis.setTimeout(fn, ms);
	}

	_clearTimer (handle) {
		if (handle === undefined || handle === null)
			return;
		if (typeof this.deps.clearTimeout === 'function')
			this.deps.clearTimeout(handle);
		else
			globalThis.clearTimeout(handle);
	}

	_startEntry (entry) {
		if (entry.adapterId === 'http') {
			this._startHttp(entry);
			return;
		}
		this._startObs(entry);
	}

	_startObs (entry) {
		this._readObs(entry);
		const every = Number((entry.binding.params && entry.binding.params.everyMs) ?? entry.binding.pollMs ?? 0);
		if (Number.isFinite(every) && every > 0)
			this._scheduleObs(entry, every);
	}

	_scheduleObs (entry, every) {
		if (entry.stopped)
			return;
		entry.obsTimer = this._setTimeout(async () => {
			entry.obsTimer = null;
			if (entry.stopped || !this.entries.has(entry.key))
				return;
			await this._readObs(entry);
			if (!entry.stopped && this.entries.has(entry.key))
				this._scheduleObs(entry, every);
		}, every);
	}

	async _readObs (entry) {
		if (entry.stopped)
			return;
		const state = typeof this.deps.state === 'function' ? this.deps.state() : this.deps.state;
		try {
			const value = await obsAdapter.readFeedback(entry.binding.type, entry.binding.params || {}, {
				state,
				wrc: this.deps.wrc,
			});
			this._setValue(entry, value);
		} catch {
			// Keep the last known value; the next refresh/poll retries.
		}
	}

	_startHttp (entry) {
		const params = entry.binding.params || {};
		const endpointId = params.endpoint;
		const path = params.path || '/';
		const pollKey = `${endpointId}\u0000${path}`;
		let poller = this.pollers.get(pollKey);
		if (!poller) {
			poller = {
				key: pollKey,
				endpointId,
				path,
				method: params.method || 'GET',
				watchers: new Set(),
				timer: null,
				stopped: false,
				lastData: undefined,
				hasData: false,
			};
			this.pollers.set(pollKey, poller);
			poller.watchers.add(entry);
			entry.pollerKey = pollKey;
			this._pollOnce(poller);
			return;
		}

		poller.watchers.add(entry);
		entry.pollerKey = pollKey;
		if (poller.hasData) {
			const jsonPath = params.jsonPath === undefined || params.jsonPath === null || params.jsonPath === ''
				? '$'
				: params.jsonPath;
			this._setValue(entry, resolveJsonPath(poller.lastData, jsonPath));
		}
	}

	_everyMs (poller) {
		let min = Infinity;
		for (const entry of poller.watchers) {
			const params = entry.binding.params || {};
			const raw = Number(params.everyMs ?? entry.binding.everyMs ?? DEFAULT_POLL_MS);
			if (Number.isFinite(raw) && raw > 0)
				min = Math.min(min, raw);
		}
		return Number.isFinite(min) ? min : DEFAULT_POLL_MS;
	}

	_schedulePoll (poller) {
		if (poller.stopped)
			return;
		this._clearTimer(poller.timer);
		poller.timer = this._setTimeout(() => {
			poller.timer = null;
			this._pollOnce(poller);
		}, this._everyMs(poller));
	}

	async _pollOnce (poller) {
		if (poller.stopped)
			return;
		const action = {
			adapter: 'http',
			type: 'request',
			params: {
				endpoint: poller.endpointId,
				method: poller.method || 'GET',
				path: poller.path,
			},
		};
		const ctx = {
			endpoints: this._endpoints(),
			fetch: this.deps.fetch,
			origin: this.deps.origin,
			settings: this.deps.settings,
			token: this.deps.token,
			vars: this.deps.vars,
		};
		let data;
		let ok = false;
		try {
			const result = await httpAdapter.run(action, ctx);
			if (result && result.ok) {
				data = result.data;
				ok = true;
			}
		} catch {
			ok = false;
		}
		if (poller.stopped || poller.watchers.size === 0)
			return;
		if (ok) {
			poller.lastData = data;
			poller.hasData = true;
			for (const entry of [...poller.watchers]) {
				if (entry.stopped)
					continue;
				const params = entry.binding.params || {};
				const jsonPath = params.jsonPath === undefined || params.jsonPath === null || params.jsonPath === ''
					? '$'
					: params.jsonPath;
				this._setValue(entry, resolveJsonPath(data, jsonPath));
			}
		}
		this._schedulePoll(poller);
	}

	_setValue (entry, value) {
		if (entry.stopped)
			return;
		const changed = !entry.hasValue || !sameValue(entry.value, value);
		entry.value = value;
		entry.hasValue = true;
		if (!changed)
			return;
		for (const callback of [...entry.callbacks]) {
			if (entry.stopped)
				break;
			try { callback(value); } catch { /* subscriber-owned */ }
		}
	}

	_stopEntry (entry) {
		this._clearTimer(entry.obsTimer);
		entry.obsTimer = null;
		if (!entry.pollerKey)
			return;
		const poller = this.pollers.get(entry.pollerKey);
		entry.pollerKey = null;
		if (!poller)
			return;
		poller.watchers.delete(entry);
		if (poller.watchers.size > 0)
			return;
		poller.stopped = true;
		this._clearTimer(poller.timer);
		poller.timer = null;
		this.pollers.delete(poller.key);
	}
}

export default FeedbackHub;
