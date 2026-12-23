/**
 * EventDemand: ref-counted demand for obs-websocket event subscription flags.
 *
 * Base mask is EventSubscription.All WITHOUT the high-volume events
 * (InputVolumeMeters = 1<<16, not part of All). A high-volume flag is added
 * only while something holds a demand on it. Every change re-identifies the
 * websocket session via reidentify({eventSubscriptions: mask}) (op 3,
 * obs-websocket-js 5.0.8).
 *
 * Uses the library's exported EventSubscription enum when present
 * (globalThis.OBSWebSocket.EventSubscription), else falls back to the enum
 * values from the vendored 5.0.8 bundle. All therefore follows the enum
 * (4095 on 5.0.8, which includes Canvases) instead of a hardcoded number.
 */

export const FALLBACK_BITS = Object.freeze({
	None: 0,
	General: 1,
	Config: 2,
	Scenes: 4,
	Inputs: 8,
	Transitions: 16,
	Filters: 32,
	Outputs: 64,
	SceneItems: 128,
	MediaInputs: 256,
	Vendors: 512,
	Ui: 1024,
	Canvases: 2048,
	All: 4095,
	InputVolumeMeters: 1 << 16,
	InputActiveStateChanged: 1 << 17,
	InputShowStateChanged: 1 << 18,
	SceneItemTransformChanged: 1 << 19,
});

function resolveEnum (explicit) {
	if (explicit && typeof explicit === 'object')
		return explicit;
	const holder = typeof globalThis !== 'undefined' ? globalThis.OBSWebSocket : null;
	if (holder && typeof holder.EventSubscription === 'object')
		return holder.EventSubscription;
	return null;
}

export default class EventDemand {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.enum = resolveEnum(options.enum) || FALLBACK_BITS;
		const all = Number(this.enum.All);
		this.allMask = Number.isFinite(all) ? all : FALLBACK_BITS.All;
		const meters = Number(this.enum.InputVolumeMeters);
		this.metersBit = Number.isFinite(meters) ? meters : FALLBACK_BITS.InputVolumeMeters;
		// All without high-volume events (defensive: mask meters out even if All had it)
		this.baseMask = this.allMask & ~this.metersBit;
		this._counts = new Map(); // bit -> refcount
		this._sent = null;
		this._pending = null;
		this.lastError = null;
		this.supported = !!(wrc && (typeof wrc.reidentify === 'function'
			|| (wrc.obs && typeof wrc.obs.reidentify === 'function')));
	}

	bitFor (flag) {
		if (typeof flag === 'number') {
			if (!Number.isFinite(flag) || flag < 0)
				throw new RangeError(`EventDemand: invalid flag ${flag}`);
			return flag;
		}
		if (typeof flag === 'string') {
			if (typeof this.enum[flag] === 'number')
				return this.enum[flag];
			if (typeof FALLBACK_BITS[flag] === 'number')
				return FALLBACK_BITS[flag];
		}
		throw new Error(`EventDemand: unknown subscription flag "${flag}"`);
	}

	get mask () {
		let mask = this.baseMask;
		for (const [bit, count] of this._counts) {
			if (count > 0)
				mask |= bit;
		}
		return mask;
	}

	want (flag) {
		const bit = this.bitFor(flag);
		const prev = this._counts.get(bit) || 0;
		this._counts.set(bit, prev + 1);
		if (prev === 0)
			this._apply();
		let released = false;
		return () => {
			if (released)
				return;
			released = true;
			const cur = this._counts.get(bit) || 0;
			if (cur <= 1) {
				this._counts.delete(bit);
				if (cur === 1)
					this._apply();
			} else {
				this._counts.set(bit, cur - 1);
			}
		};
	}

	releaseAll () {
		if (!this._counts.size)
			return;
		this._counts.clear();
		this._apply();
	}

	_identifyFn () {
		if (this.wrc && typeof this.wrc.reidentify === 'function')
			return (opts) => this.wrc.reidentify(opts);
		if (this.wrc && this.wrc.obs && typeof this.wrc.obs.reidentify === 'function')
			return (opts) => this.wrc.obs.reidentify(opts);
		return null;
	}

	_apply () {
		const mask = this.mask;
		if (mask === this._sent)
			return this._pending || Promise.resolve(null);
		const fn = this._identifyFn();
		if (!fn) {
			this.supported = false;
			this._sent = null;
			return Promise.resolve(null);
		}
		const prev = this._sent;
		this._sent = mask;
		let p;
		try {
			p = Promise.resolve(fn({ eventSubscriptions: mask }));
		} catch (e) {
			p = Promise.reject(e);
		}
		const next = p.then(() => {
			this.lastError = null;
			return mask;
		}, (e) => {
			this.lastError = e;
			this._sent = prev;
			const set = this._listeners && this._listeners.get('error');
			if (set) {
				for (const cb of [...set]) {
					try { cb(e); } catch (err) { /* ignore */ }
				}
			}
			return null;
		});
		this._pending = next;
		return next;
	}

	flush () {
		return this._pending || Promise.resolve(null);
	}

	on (event, cb) {
		if (!this._listeners)
			this._listeners = new Map();
		if (!this._listeners.has(event))
			this._listeners.set(event, new Set());
		this._listeners.get(event).add(cb);
		return () => {
			const set = this._listeners.get(event);
			if (set) set.delete(cb);
		};
	}
}
