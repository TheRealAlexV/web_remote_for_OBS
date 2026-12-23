/**
 * Dsk: downstream-keyer control through CallVendorRequest.
 *
 * Vendor name `downstream-keyer` (obs-downstream-keyer plugin), verified:
 *   requestTypes: get_downstream_keyers (no requestData),
 *                 get_downstream_keyer {dsk_name},
 *                 dsk_select_scene {dsk_name, scene}  // scene:"" turns keyer off
 *                 dsk_set_tie {dsk_name, tie:boolean}
 *                 dsk_get_scene (fields unconfirmed, unused here)
 *   event: VendorEvent {vendorName:'downstream-keyer',
 *                       eventType:'dsk_scene_changed',
 *                       eventData:{dsk_name, dsk_channel, new_scene, old_scene}}
 *
 * get_* response field shapes are unconfirmed, so responses are parsed
 * defensively (array, nested object with an array, or name->object map).
 * If probe() fails, available becomes false and no further calls are made.
 */

const DEFAULT_VENDOR = 'downstream-keyer';

function unwrap (res) {
	if (!res || typeof res !== 'object')
		return res;
	if ('responseData' in res)
		return res.responseData;
	return res;
}

function normalizeEntries (res) {
	const inner = unwrap(res);
	let arr = null;
	if (Array.isArray(inner)) {
		arr = inner;
	} else if (inner && typeof inner === 'object') {
		const vals = Object.values(inner);
		arr = vals.find((v) => Array.isArray(v)) || null;
		if (!arr) {
			const pairs = Object.entries(inner).filter(([, v]) => v !== null && typeof v === 'object');
			if (pairs.length)
				arr = pairs.map(([k, v]) => ({ dsk_name: v.dsk_name || v.name || k, ...v }));
		}
	}
	if (!Array.isArray(arr))
		arr = [];

	const entries = [];
	for (const item of arr) {
		if (typeof item === 'string') {
			entries.push({ name: item, scene: '', tie: false, raw: item });
			continue;
		}
		if (!item || typeof item !== 'object')
			continue;
		const name = item.dsk_name ?? item.name ?? item.key ?? '';
		if (!name)
			continue;
		const scene = item.scene ?? item.current_scene ?? item.currentScene ?? item.new_scene ?? item.source ?? '';
		entries.push({
			name: String(name),
			scene: typeof scene === 'string' ? scene : '',
			tie: !!item.tie,
			raw: item,
		});
	}
	return entries;
}

export default class Dsk {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.vendorName = options.vendorName || DEFAULT_VENDOR;
		this.available = null; // null = not probed, true = ok, false = unavailable
		this.dskers = new Map(); // name -> {name, scene, tie, channel, oldScene, raw}
		this.rawResponse = null;
		this.lastError = null;
		this.probeTimeoutMs = Number.isFinite(options.probeTimeoutMs) && options.probeTimeoutMs > 0
			? Number(options.probeTimeoutMs)
			: 5000;
		this._setTimeout = typeof options.setTimeout === 'function' ? options.setTimeout : null;
		this._clearTimeout = typeof options.clearTimeout === 'function' ? options.clearTimeout : null;
		this._listeners = new Map();
		this._eventHandler = null;

		if (wrc && typeof wrc.on === 'function') {
			this._eventHandler = (evt) => this._onVendorEvent(evt);
			wrc.on('VendorEvent', this._eventHandler);
		}
	}

	on (event, cb) {
		if (!this._listeners.has(event))
			this._listeners.set(event, new Set());
		this._listeners.get(event).add(cb);
		return () => {
			const set = this._listeners.get(event);
			if (set) set.delete(cb);
		};
	}

	_emit (event, payload) {
		const set = this._listeners.get(event);
		if (set) {
			for (const cb of [...set]) {
				try { cb(payload); } catch (e) { /* ignore */ }
			}
		}
	}

	dispose () {
		if (this._eventHandler && this.wrc && typeof this.wrc.off === 'function')
			this.wrc.off('VendorEvent', this._eventHandler);
		this._eventHandler = null;
	}

	/**
	 * Bound a call: if wrc.call never settles (e.g. socket not yet identified),
	 * reject after probeTimeoutMs so available never stays null forever.
	 */
	async _callWithTimeout (fn, ms) {
		const setT = this._setTimeout || setTimeout;
		const clearT = this._clearTimeout || clearTimeout;
		let timer = null;
		try {
			const work = Promise.resolve().then(fn);
			const timeout = new Promise((_, reject) => {
				timer = setT(
					() => reject(new Error(`downstream-keyer probe timed out after ${ms}ms`)),
					ms,
				);
			});
			return await Promise.race([work, timeout]);
		} finally {
			if (timer !== null && timer !== undefined)
				clearT(timer);
		}
	}

	async probe () {
		try {
			const res = await this._callWithTimeout(() => this.wrc.call('CallVendorRequest', {
				vendorName: this.vendorName,
				requestType: 'get_downstream_keyers',
			}), this.probeTimeoutMs);
			this.rawResponse = res;
			const entries = normalizeEntries(res && 'responseData' in res ? res.responseData : res);
			this.dskers.clear();
			for (const e of entries) {
				this.dskers.set(e.name, {
					name: e.name,
					scene: e.scene,
					tie: e.tie,
					channel: null,
					oldScene: null,
					raw: e.raw,
				});
			}
			this.available = true;
			this.lastError = null;
			this._emit('change', this.list());
			return true;
		} catch (e) {
			this.available = false;
			this.lastError = e;
			this._emit('error', e);
			return false;
		}
	}

	/** Returns cached keyers; the raw probe response stays in this.rawResponse. */
	list () {
		return [...this.dskers.values()].map((d) => ({ ...d }));
	}

	_guard (op) {
		if (this.available === false) {
			const err = new Error(`Dsk.${op}: downstream-keyer unavailable (probe failed)`);
			this.lastError = err;
			return err;
		}
		return null;
	}

	async _vendorCall (requestType, requestData) {
		return await this.wrc.call('CallVendorRequest', {
			vendorName: this.vendorName,
			requestType,
			...(requestData !== undefined ? { requestData } : {}),
		});
	}

	/**
	 * Select the scene for a keyer. scene === '' turns the keyer off.
	 * Returns the vendor response, or false if unavailable (no call is made).
	 */
	async setScene (name, scene = '') {
		const guard = this._guard('setScene');
		if (guard) { this.lastError = guard; return false; }
		if (!name)
			throw new TypeError('Dsk.setScene: dsk name required');
		const value = scene === null || scene === undefined ? '' : String(scene);
		try {
			const res = await this._vendorCall('dsk_select_scene', { dsk_name: name, scene: value });
			const prev = this.dskers.get(name) || { name, scene: '', tie: false, channel: null, oldScene: null, raw: null };
			this.dskers.set(name, { ...prev, oldScene: prev.scene, scene: value });
			this.lastError = null;
			this._emit('change', this.list());
			return res;
		} catch (e) {
			this.lastError = e;
			throw e;
		}
	}

	/** Toggle the keyer: on -> '' (off); off -> scene. */
	async toggle (name, scene) {
		const guard = this._guard('toggle');
		if (guard) { this.lastError = guard; return false; }
		const cur = this.dskers.get(name);
		const current = cur ? cur.scene : '';
		if (current) {
			return await this.setScene(name, '');
		}
		if (!scene) {
			const err = new Error(`Dsk.toggle: no scene given to turn "${name}" on`);
			this.lastError = err;
			throw err;
		}
		return await this.setScene(name, scene);
	}

	async setTie (name, tie) {
		const guard = this._guard('setTie');
		if (guard) { this.lastError = guard; return false; }
		if (!name)
			throw new TypeError('Dsk.setTie: dsk name required');
		try {
			const res = await this._vendorCall('dsk_set_tie', { dsk_name: name, tie: !!tie });
			const prev = this.dskers.get(name) || { name, scene: '', tie: false, channel: null, oldScene: null, raw: null };
			this.dskers.set(name, { ...prev, tie: !!tie });
			this.lastError = null;
			this._emit('change', this.list());
			return res;
		} catch (e) {
			this.lastError = e;
			throw e;
		}
	}

	async getScene (name) {
		const guard = this._guard('getScene');
		if (guard) { this.lastError = guard; return false; }
		try {
			return await this._vendorCall('dsk_get_scene', { dsk_name: name });
		} catch (e) {
			this.lastError = e;
			throw e;
		}
	}

	_onVendorEvent (evt) {
		if (!evt || evt.vendorName !== this.vendorName)
			return;
		if (evt.eventType !== 'dsk_scene_changed')
			return;
		const d = evt.eventData || {};
		const name = d.dsk_name;
		if (!name)
			return;
		const prev = this.dskers.get(name) || { name, scene: '', tie: false, channel: null, oldScene: null, raw: null };
		this.dskers.set(name, {
			...prev,
			channel: d.dsk_channel ?? prev.channel,
			scene: d.new_scene ?? '',
			oldScene: d.old_scene ?? prev.scene,
		});
		this._emit('change', this.list());
		this._emit('dsk_scene_changed', d);
	}
}
