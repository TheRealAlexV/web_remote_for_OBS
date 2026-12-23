/**
 * MonitorPoller: low-rate program/preview thumbnail screenshots.
 *
 * Uses GetSourceScreenshot. Guarantees:
 *  - at most ONE request in flight per poller; ticks while pending are skipped
 *  - fps capped at 10
 *  - pauses while the page is hidden and resumes when visible
 *  - stop() cancels scheduling and late results are ignored (generation guard)
 * Injectable wrc ({call}) and timers/visibility for tests.
 */

export const MAX_MONITOR_FPS = 10;

function defaultVisibility () {
	return (typeof document !== 'undefined') ? document : null;
}

export default class MonitorPoller {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.onFrame = options.onFrame || null;
		this.onError = options.onError || null;
		this.visibility = options.visibility !== undefined ? options.visibility : defaultVisibility();
		this.setTimeout = options.setTimeout || ((fn, ms) => globalThis.setTimeout(fn, ms));
		this.clearTimeout = options.clearTimeout || ((id) => globalThis.clearTimeout(id));

		this.defaultFps = options.fps !== undefined ? options.fps : 8;
		this.defaultWidth = options.width !== undefined ? options.width : 320;
		this.defaultHeight = options.height;
		this.defaultFormat = options.format || 'jpg';

		this._active = false;
		this._timer = null;
		this._inFlight = false;
		this._gen = 0;
		this._source = null;
		this._opts = null;
		this._visHandler = null;
	}

	get running () { return this._active; }
	get inFlight () { return this._inFlight; }
	get hidden () { return this._isHidden(); }
	get options () { return this._opts ? { ...this._opts } : null; }

	_isHidden () {
		const v = this.visibility;
		if (!v)
			return false;
		if (typeof v === 'function')
			return !!v();
		if (typeof v.hidden === 'boolean')
			return v.hidden;
		if (v.visibilityState === 'hidden')
			return true;
		if (typeof v.visibilityState === 'string')
			return false;
		return false;
	}

	_listenVisibility () {
		const v = this.visibility;
		if (!v || typeof v.addEventListener !== 'function')
			return;
		this._visHandler = () => {
			if (!this._active)
				return;
			if (this._isHidden()) {
				this._clearTimer();
			} else if (this._timer === null && !this._inFlight) {
				this._schedule(0);
			}
		};
		v.addEventListener('visibilitychange', this._visHandler);
	}

	_unlistenVisibility () {
		const v = this.visibility;
		if (v && this._visHandler && typeof v.removeEventListener === 'function')
			v.removeEventListener('visibilitychange', this._visHandler);
		this._visHandler = null;
	}

	start (sourceRef, options = {}) {
		this.stop();

		const rawFps = Number(options.fps ?? this.defaultFps);
		const fps = Math.min(MAX_MONITOR_FPS, Math.max(1, Number.isFinite(rawFps) && rawFps > 0 ? rawFps : 8));
		this._opts = {
			fps,
			intervalMs: Math.round(1000 / fps),
			width: options.width !== undefined ? options.width : this.defaultWidth,
			height: options.height !== undefined ? options.height : this.defaultHeight,
			format: options.format || this.defaultFormat,
			compression: options.compression,
		};

		if (typeof sourceRef === 'string')
			this._source = { sourceName: sourceRef };
		else if (sourceRef && typeof sourceRef === 'object')
			this._source = { ...sourceRef };
		else
			throw new TypeError('MonitorPoller.start: sourceRef must be a source name or request object');

		this._active = true;
		this._inFlight = false;
		this._gen += 1;
		this._listenVisibility();
		if (this._isHidden())
			return this;
		this._schedule(0);
		return this;
	}

	stop () {
		this._active = false;
		this._gen += 1;
		this._inFlight = false;
		this._clearTimer();
		this._unlistenVisibility();
		this._source = null;
		this._opts = null;
		return this;
	}

	_clearTimer () {
		if (this._timer !== null) {
			this.clearTimeout(this._timer);
			this._timer = null;
		}
	}

	_schedule (delayMs) {
		if (!this._active)
			return;
		this._clearTimer();
		const gen = this._gen;
		this._timer = this.setTimeout(() => {
			this._timer = null;
			if (!this._active || gen !== this._gen)
				return;
			this._tick();
		}, delayMs);
	}

	_tick () {
		if (!this._active)
			return;
		if (this._isHidden()) {
			this._schedule(this._opts.intervalMs);
			return;
		}
		if (this._inFlight) {
			// previous request still pending: skip this tick, try again next interval
			this._schedule(this._opts.intervalMs);
			return;
		}

		this._inFlight = true;
		const gen = this._gen;
		const req = {
			...this._source,
			imageFormat: this._opts.format,
			imageWidth: this._opts.width,
		};
		if (this._opts.height)
			req.imageHeight = this._opts.height;
		if (this._opts.compression !== undefined)
			req.imageCompressionQuality = this._opts.compression;

		let p;
		try {
			p = Promise.resolve(this.wrc.call('GetSourceScreenshot', req));
		} catch (e) {
			p = Promise.reject(e);
		}

		const finish = () => {
			if (gen !== this._gen)
				return;
			this._inFlight = false;
			if (this._active && !this._isHidden())
				this._schedule(this._opts.intervalMs);
		};

		p.then((res) => {
			if (!this._active || gen !== this._gen)
				return;
			const image = res && res.imageData;
			if (image && this.onFrame) {
				try { this.onFrame(image); } catch (e) { /* user callback must not break polling */ }
			}
			finish();
		}, (err) => {
			if (!this._active || gen !== this._gen)
				return;
			if (this.onError) {
				try { this.onError(err); } catch (e) { /* ignore */ }
			}
			finish();
		});
	}
}
