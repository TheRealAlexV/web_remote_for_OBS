/**
 * StatsPoller: periodic GetStats + GetStreamStatus (+ GetRecordStatus) snapshot.
 *
 * One poll cycle in flight at a time; the next poll is scheduled only after the
 * current one settles. Bitrate (kbps) is computed from the outputBytes delta
 * over the actual elapsed time between samples. Injectable wrc/timers/clock.
 */

export default class StatsPoller {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.intervalMs = options.intervalMs !== undefined ? options.intervalMs : 1000;
		this.setTimeout = options.setTimeout || ((fn, ms) => globalThis.setTimeout(fn, ms));
		this.clearTimeout = options.clearTimeout || ((id) => globalThis.clearTimeout(id));
		this.now = options.now || (() => Date.now());

		this.snapshot = null;
		this.lastError = null;
		this._timer = null;
		this._active = false;
		this._inFlight = false;
		this._gen = 0;
		this._prevBytes = null;
		this._prevAt = null;
		this._listeners = new Map();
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

	_emit () {
		const set = this._listeners.get('change');
		if (!set)
			return;
		for (const cb of [...set]) {
			try { cb(this.snapshot); } catch (e) { /* ignore */ }
		}
	}

	get active () { return this._active; }
	get inFlight () { return this._inFlight; }

	start () {
		if (this._active)
			return this;
		this._active = true;
		this._gen += 1;
		this._prevBytes = null;
		this._prevAt = null;
		this._poll();
		return this;
	}

	stop () {
		this._active = false;
		this._gen += 1;
		this._inFlight = false;
		if (this._timer !== null) {
			this.clearTimeout(this._timer);
			this._timer = null;
		}
		return this;
	}

	_schedule () {
		if (!this._active)
			return;
		if (this._timer !== null)
			this.clearTimeout(this._timer);
		const gen = this._gen;
		this._timer = this.setTimeout(() => {
			this._timer = null;
			if (!this._active || gen !== this._gen)
				return;
			this._poll();
		}, this.intervalMs);
	}

	_call (type) {
		return Promise.resolve().then(() => this.wrc.call(type));
	}

	async _poll () {
		if (!this._active || this._inFlight)
			return;
		this._inFlight = true;
		const gen = this._gen;
		const at = this.now();

		let results;
		try {
			results = await Promise.allSettled([
				this._call('GetStats'),
				this._call('GetStreamStatus'),
				this._call('GetRecordStatus'),
			]);
		} catch (e) {
			results = [e, e, e].map((err) => ({ status: 'rejected', reason: err }));
		}

		if (!this._active || gen !== this._gen)
			return;
		this._inFlight = false;

		const pick = (i) => (results[i] && results[i].status === 'fulfilled') ? (results[i].value || null) : null;
		const stats = pick(0);
		const stream = pick(1);
		const record = pick(2);

		const failures = results.filter((r) => r && r.status === 'rejected');
		this.lastError = failures.length ? failures[0].reason : null;

		const outputBytes = stream && Number.isFinite(Number(stream.outputBytes)) ? Number(stream.outputBytes) : 0;
		let kbps = null;
		if (this._prevBytes !== null && this._prevAt !== null) {
			const dt = at - this._prevAt;
			if (dt > 0) {
				const delta = outputBytes - this._prevBytes;
				kbps = delta >= 0 ? (delta * 8) / dt : 0;
			}
		}
		this._prevBytes = outputBytes;
		this._prevAt = at;

		const skipped = stats && stats.outputSkippedFrames !== undefined
			? stats.outputSkippedFrames
			: (stream ? stream.outputSkippedFrames ?? null : null);
		const total = stats && stats.outputTotalFrames !== undefined
			? stats.outputTotalFrames
			: (stream ? stream.outputTotalFrames ?? null : null);

		this.snapshot = {
			at,
			cpu: stats ? stats.cpuUsage ?? null : null,
			memoryUsage: stats ? stats.memoryUsage ?? null : null,
			activeFps: stats ? stats.activeFps ?? null : null,
			averageFrameRenderTime: stats ? stats.averageFrameRenderTime ?? null : null,
			renderAverageFrameTime: stats ? stats.averageFrameRenderTime ?? null : null,
			renderSkippedFrames: stats ? stats.renderSkippedFrames ?? null : null,
			renderTotalFrames: stats ? stats.renderTotalFrames ?? null : null,
			renderLag: stats ? stats.renderSkippedFrames ?? null : null,
			skippedFrames: skipped,
			droppedFrames: skipped,
			totalFrames: total,
			streamSkippedFrames: stats ? stats.streamSkippedFrames ?? null : null,
			streamTotalFrames: stats ? stats.streamTotalFrames ?? null : null,
			diskSpaceAvailable: stats ? (stats.availableDiskSpace ?? stats.diskSpaceAvailable ?? null) : null,
			outputBytes,
			outputDuration: stream ? stream.outputDuration ?? null : null,
			outputTimecode: stream ? stream.outputTimecode ?? null : null,
			outputReconnecting: stream ? !!stream.outputReconnecting : null,
			streamActive: !!(stream && stream.outputActive),
			recordActive: !!(record && record.outputActive),
			recordPaused: record ? !!record.outputPaused : null,
			bitrate: kbps,
			kbps,
			statsRaw: stats,
			streamRaw: stream,
			recordRaw: record,
		};

		this._emit();
		this._schedule();
	}
}
