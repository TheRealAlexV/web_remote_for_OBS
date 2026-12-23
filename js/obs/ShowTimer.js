/**
 * ShowTimer: count-up or count-down show clock with injectable clock/timers.
 *
 * stop() pauses (time is preserved); start() resumes; reset() stops and
 * zeroes elapsed time. onTick(formatted) fires on every tick and on state
 * change; onFinish() fires once when a count-down reaches zero.
 */

export function formatTime (seconds) {
	const total = Math.max(0, Math.floor(Number(seconds) || 0));
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const mm = String(m).padStart(2, '0');
	const ss = String(s).padStart(2, '0');
	return h > 0 ? `${h}:${mm}:${ss}` : `${mm}:${ss}`;
}

export default class ShowTimer {
	constructor (options = {}) {
		this.duration = Math.max(0, Number(options.seconds) || 0);
		this.countDown = options.countDown !== undefined ? !!options.countDown : this.duration > 0;
		this.tickMs = options.tickMs !== undefined ? options.tickMs : 200;
		this.now = options.now || (() => Date.now());
		this.setInterval = options.setInterval || ((fn, ms) => globalThis.setInterval(fn, ms));
		this.clearInterval = options.clearInterval || ((id) => globalThis.clearInterval(id));
		this.onTick = options.onTick || null;
		this.onFinish = options.onFinish || null;

		this._accumulatedMs = 0;
		this._startedAt = null;
		this._interval = null;
		this._running = false;
		this._finished = false;
	}

	get running () { return this._running; }
	get finished () { return this._finished; }

	_clear () {
		if (this._interval !== null) {
			this.clearInterval(this._interval);
			this._interval = null;
		}
	}

	elapsedMs () {
		return this._accumulatedMs + (this._running ? (this.now() - this._startedAt) : 0);
	}

	elapsedSeconds () {
		return this.elapsedMs() / 1000;
	}

	remainingSeconds () {
		if (this.countDown)
			return Math.max(0, this.duration - this.elapsedSeconds());
		return this.elapsedSeconds();
	}

	formatted () {
		const secs = this.countDown ? Math.ceil(this.remainingSeconds()) : Math.floor(this.elapsedSeconds());
		return formatTime(secs);
	}

	_emit () {
		if (this.onTick) {
			try { this.onTick(this.formatted()); } catch (e) { /* ignore */ }
		}
	}

	start () {
		if (this._running)
			return false;
		if (this.countDown && this.remainingSeconds() <= 0) {
			this._finished = true;
			this._emit();
			return false;
		}
		this._running = true;
		this._startedAt = this.now();
		this._interval = this.setInterval(() => this._tick(), this.tickMs);
		this._emit();
		return true;
	}

	stop () {
		if (!this._running)
			return false;
		this._accumulatedMs += this.now() - this._startedAt;
		this._startedAt = null;
		this._running = false;
		this._clear();
		this._emit();
		return true;
	}

	reset (seconds) {
		if (this._running) {
			this._running = false;
			this._startedAt = null;
			this._clear();
		}
		this._accumulatedMs = 0;
		this._finished = false;
		if (seconds !== undefined)
			this.duration = Math.max(0, Number(seconds) || 0);
		this._emit();
		return this;
	}

	toggle () {
		if (this._running) {
			this.stop();
			return false;
		}
		return this.start();
	}

	_tick () {
		if (!this._running)
			return;
		if (this.countDown && this.remainingSeconds() <= 0) {
			this._accumulatedMs = this.duration * 1000;
			this._startedAt = null;
			this._running = false;
			this._finished = true;
			this._clear();
			this._emit();
			if (this.onFinish) {
				try { this.onFinish(); } catch (e) { /* ignore */ }
			}
			return;
		}
		this._emit();
	}

	destroy () {
		this._running = false;
		this._startedAt = null;
		this._clear();
	}
}
