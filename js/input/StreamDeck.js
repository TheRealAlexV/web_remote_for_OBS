/**
 * Elgato Stream Deck over WebHID.
 *
 * Primary path: the vendored ESM bundle vendor/streamdeck-webhid.mjs
 * (@elgato-stream-deck/webhid@7.9.0): requestStreamDecks() opens the device
 * picker and must be called from a user gesture; getStreamDecks() reopens
 * previously granted devices on load.
 *
 * Fallback path (bundle missing/broken): direct navigator.hid. Only common gen2
 * key reports are decoded (report id 1, data[0] == 0x00 button state, key k =
 * data[3 + k]); gen1 15-key devices are not decoded by the fallback.
 *
 * Node-safe: no top-level navigator access; the bundle is imported lazily.
 */

export const STREAMDECK_VENDOR_ID = 0x0fd9;

export function sortTilesRowMajor (tiles) {
	return (Array.isArray(tiles) ? tiles.slice() : [])
		.filter((tile) => tile && typeof tile === 'object')
		.sort((a, b) => {
			const dy = (Number(a.y) || 0) - (Number(b.y) || 0);
			if (dy !== 0) return dy;
			const dx = (Number(a.x) || 0) - (Number(b.x) || 0);
			if (dx !== 0) return dx;
			return String(a.id || '').localeCompare(String(b.id || ''));
		});
}

export function tileIndexForKey (tiles, keyIndex) {
	const index = Number(keyIndex);
	if (!Number.isInteger(index) || index < 0)
		return null;
	const sorted = sortTilesRowMajor(tiles);
	return sorted[index] || null;
}

/** Decode a gen2 fallback HID input report into pressed key indexes. */
export function decodeFallbackReport (reportId, data) {
	const out = [];
	if (Number(reportId) !== 1 || !data || typeof data.length !== 'number' || data.length < 4)
		return out;
	if ((Number(data[0]) & 0xff) !== 0x00)
		return out;
	for (let k = 0; k + 3 < data.length; k++) {
		if ((Number(data[3 + k]) & 0xff) !== 0)
			out.push(k);
	}
	return out;
}

function keyIndexOf (key) {
	if (key && typeof key === 'object') {
		const index = key.index !== undefined ? key.index : key.keyIndex;
		const n = Number(index);
		return Number.isInteger(n) && n >= 0 ? n : null;
	}
	const n = Number(key);
	return Number.isInteger(n) && n >= 0 ? n : null;
}

export class StreamDeck {
	constructor (opts = {}) {
		this._nav = opts.navigator !== undefined
			? opts.navigator
			: (typeof navigator !== 'undefined' ? navigator : null);
		this._loadLibrary = typeof opts.loadLibrary === 'function'
			? opts.loadLibrary
			: () => import('../../vendor/streamdeck-webhid.mjs');
		this._lib = null;
		this._libChecked = false;
		this._devices = [];
		this._fallbackDevices = [];
		this._keyListeners = new Set();
		this._changeListeners = new Set();
		this._onReport = this._onReport.bind(this);
	}

	isSupported () {
		return !!(this._nav && this._nav.hid);
	}

	_reason () {
		if (!this.isSupported())
			return 'WebHID is not available (requires Chromium and a secure context, localhost is fine)';
		return '';
	}

	async _library () {
		if (this._libChecked)
			return this._lib;
		this._libChecked = true;
		try {
			const mod = await this._loadLibrary();
			if (mod && typeof mod.requestStreamDecks === 'function' && typeof mod.getStreamDecks === 'function')
				this._lib = mod;
			else
				this._lib = null;
		} catch (err) {
			console.warn('StreamDeck: vendored WebHID bundle unavailable, using direct WebHID fallback', err);
			this._lib = null;
		}
		return this._lib;
	}

	async connect () {
		if (!this.isSupported())
			throw new Error(this._reason());

		const lib = await this._library();
		if (lib) {
			const devices = await lib.requestStreamDecks();
			this._setDevices(Array.isArray(devices) ? devices : []);
			return this.listDevices();
		}

		const selected = await this._nav.hid.requestDevice({
			filters: [{ vendorId: STREAMDECK_VENDOR_ID }],
		});
		await this._openFallback(selected || []);
		return this.listDevices();
	}

	async reconnectGranted () {
		if (!this.isSupported())
			return [];

		const lib = await this._library();
		if (lib) {
			let devices = [];
			try { devices = await lib.getStreamDecks(); } catch (err) {
				console.warn('StreamDeck: getStreamDecks failed', err);
				return [];
			}
			this._setDevices(Array.isArray(devices) ? devices : []);
			return this.listDevices();
		}

		const all = await this._nav.hid.getDevices();
		const granted = (all || []).filter((device) => device && device.vendorId === STREAMDECK_VENDOR_ID);
		await this._openFallback(granted);
		return this.listDevices();
	}

	async _openFallback (list) {
		const opened = [];
		for (const device of list || []) {
			if (!device) continue;
			try {
				if (typeof device.open === 'function' && !device.opened)
					await device.open();
				opened.push(device);
			} catch (err) {
				console.warn('StreamDeck: could not open HID device', err);
			}
		}
		for (const device of opened) {
			if (typeof device.addEventListener === 'function')
				device.addEventListener('inputreport', this._onReport);
			else
				device.oninputreport = this._onReport;
		}
		this._setDevices(opened);
		this._fallbackDevices = opened;
	}

	_onReport (ev) {
		if (!ev) return;
		let bytes;
		if (ev.data && typeof ev.data.getUint8 === 'function') {
			bytes = [];
			for (let i = 0; i < ev.data.byteLength; i++)
				bytes.push(ev.data.getUint8(i));
		} else if (ev.data && typeof ev.data.length === 'number') {
			bytes = ev.data;
		} else {
			return;
		}
		for (const keyIndex of decodeFallbackReport(ev.reportId, bytes))
			this._emitKeyDown(keyIndex, ev.device || null);
	}

	_wireLibraryDevice (device) {
		if (!device || typeof device.on !== 'function') return;
		device.on('down', (key) => {
			const index = keyIndexOf(key);
			if (index !== null)
				this._emitKeyDown(index, device);
		});
	}

	_setDevices (devices) {
		this._devices = [];
		this._fallbackDevices = [];
		for (const device of devices || []) {
			if (!device) continue;
			this._devices.push(device);
			this._wireLibraryDevice(device);
		}
		this._emitDevicesChanged();
	}

	_emitDevicesChanged () {
		const summary = this.listDevices();
		for (const cb of [...this._changeListeners]) {
			try { cb(summary); } catch { /* listener error must not stop */ }
		}
	}

	_emitKeyDown (keyIndex, device) {
		for (const cb of [...this._keyListeners]) {
			try { cb(keyIndex, device); } catch { /* listener error must not stop */ }
		}
	}

	listDevices () {
		return this._devices.map((device, index) => {
			let name = '';
			try {
				const info = typeof device.getDeviceInfo === 'function' ? device.getDeviceInfo() : null;
				name = (info && (info.productName || info.name)) || device.productName || device.id || '';
			} catch {
				name = device.productName || device.id || '';
			}
			return { index, id: device.id || device.serialNumber || '', name: String(name || 'Stream Deck') };
		});
	}

	deviceCount () {
		return this._devices.length;
	}

	onKeyDown (cb) {
		if (typeof cb !== 'function') return () => {};
		this._keyListeners.add(cb);
		return () => this._keyListeners.delete(cb);
	}

	onDevicesChanged (cb) {
		if (typeof cb !== 'function') return () => {};
		this._changeListeners.add(cb);
		return () => this._changeListeners.delete(cb);
	}

	async setBrightness (percent) {
		const value = Math.max(0, Math.min(100, Number(percent)));
		if (!Number.isFinite(value)) return false;
		let any = false;
		for (const device of this._devices) {
			if (device && typeof device.setBrightness === 'function') {
				try { await device.setBrightness(value); any = true; } catch { /* best effort */ }
			}
		}
		return any;
	}

	async disconnect () {
		const devices = this._devices.slice();
		const fallback = this._fallbackDevices.slice();
		this._devices = [];
		this._fallbackDevices = [];

		for (const device of fallback) {
			if (typeof device.removeEventListener === 'function')
				device.removeEventListener('inputreport', this._onReport);
			else if (device && device.oninputreport === this._onReport)
				device.oninputreport = null;
			try { if (typeof device.close === 'function') await device.close(); } catch { /* noop */ }
		}
		for (const device of devices) {
			if (typeof device.close === 'function') {
				try { await device.close(); } catch { /* noop */ }
			}
		}
		this._emitDevicesChanged();
	}

	destroy () {
		this._keyListeners.clear();
		this._changeListeners.clear();
		return this.disconnect();
	}
}

export default StreamDeck;
