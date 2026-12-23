/**
 * Autopilot: cycles program scenes on a dwell timer.
 *
 * When waitMediaEnd is true, after each switch it waits for
 * MediaInputPlaybackEnded from the injected wrc/event source before arming
 * the next dwell, with a maxWaitMs safety cap. Timers and the wrc are
 * injectable; stop() clears timers and listeners; change callbacks fire on
 * every state transition.
 */

export default class Autopilot {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.dwellMs = options.dwellMs !== undefined ? options.dwellMs : 5000;
		this.waitMediaEnd = options.waitMediaEnd === true;
		this.maxWaitMs = options.maxWaitMs !== undefined ? options.maxWaitMs : 30000;
		this.setTimeout = options.setTimeout || ((fn, ms) => globalThis.setTimeout(fn, ms));
		this.clearTimeout = options.clearTimeout || ((id) => globalThis.clearTimeout(id));

		this._listeners = new Map();
		this._active = false;
		this._scenes = [];
		this._index = -1;
		this._scene = null;
		this._dwellTimer = null;
		this._maxWaitTimer = null;
		this._waitingMedia = false;
		this._mediaHandler = null;
		this._cycles = 0;
		this.lastError = null;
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
		const snap = this.status();
		for (const cb of [...set]) {
			try { cb(snap); } catch (e) { /* ignore */ }
		}
	}

	_normalizeScenes (sceneList) {
		const out = [];
		for (const item of Array.isArray(sceneList) ? sceneList : []) {
			if (typeof item === 'string') {
				if (item)
					out.push({ name: item, uuid: null });
				continue;
			}
			if (!item || typeof item !== 'object')
				continue;
			const name = item.sceneName || item.name || '';
			const uuid = item.sceneUuid || item.uuid || null;
			if (name || uuid)
				out.push({ name, uuid });
		}
		return out;
	}

	start (sceneList, options = {}) {
		if (this._active)
			this.stop();
		const scenes = this._normalizeScenes(sceneList);
		if (!scenes.length)
			throw new Error('Autopilot.start: sceneList is empty');
		if (options.dwellMs !== undefined)
			this.dwellMs = options.dwellMs;
		if (options.waitMediaEnd !== undefined)
			this.waitMediaEnd = options.waitMediaEnd === true;
		if (options.maxWaitMs !== undefined)
			this.maxWaitMs = options.maxWaitMs;

		this._scenes = scenes;
		this._index = 0;
		this._cycles = 0;
		this._active = true;
		this.lastError = null;
		this._go();
		return this;
	}

	_go () {
		if (!this._active)
			return;
		const scene = this._scenes[this._index];
		this._scene = scene.name;

		if (this.waitMediaEnd) {
			this._waitingMedia = true;
			this._mediaHandler = () => this._mediaFinished();
			if (this.wrc && typeof this.wrc.on === 'function')
				this.wrc.on('MediaInputPlaybackEnded', this._mediaHandler);
			this._maxWaitTimer = this.setTimeout(() => this._mediaFinished(), this.maxWaitMs);
		}

		const data = {};
		if (scene.name)
			data.sceneName = scene.name;
		if (scene.uuid)
			data.sceneUuid = scene.uuid;
		try {
			const p = this.wrc.call('SetCurrentProgramScene', data);
			if (p && typeof p.then === 'function') {
				p.catch((e) => {
					this.lastError = e;
					this._emit();
				});
			}
		} catch (e) {
			this.lastError = e;
		}

		if (!this.waitMediaEnd)
			this._armDwell();
		this._emit();
	}

	_cleanupMediaWait () {
		this._waitingMedia = false;
		if (this._mediaHandler && this.wrc && typeof this.wrc.off === 'function')
			this.wrc.off('MediaInputPlaybackEnded', this._mediaHandler);
		this._mediaHandler = null;
		if (this._maxWaitTimer !== null) {
			this.clearTimeout(this._maxWaitTimer);
			this._maxWaitTimer = null;
		}
	}

	_mediaFinished () {
		if (!this._active || !this._waitingMedia)
			return;
		this._cleanupMediaWait();
		this._armDwell();
		this._emit();
	}

	_armDwell () {
		if (!this._active)
			return;
		if (this._dwellTimer !== null) {
			this.clearTimeout(this._dwellTimer);
			this._dwellTimer = null;
		}
		if (this._maxWaitTimer !== null) {
			this.clearTimeout(this._maxWaitTimer);
			this._maxWaitTimer = null;
		}
		this._waitingMedia = false;
		this._dwellTimer = this.setTimeout(() => this._advance(), this.dwellMs);
	}

	_advance () {
		if (!this._active)
			return;
		this._dwellTimer = null;
		this._index = (this._index + 1) % this._scenes.length;
		if (this._index === 0)
			this._cycles += 1;
		this._go();
	}

	stop () {
		const wasActive = this._active;
		this._active = false;
		this._cleanupMediaWait();
		if (this._dwellTimer !== null) {
			this.clearTimeout(this._dwellTimer);
			this._dwellTimer = null;
		}
		this._waitingMedia = false;
		this._index = -1;
		this._scene = null;
		if (wasActive)
			this._emit();
		return this;
	}

	status () {
		return {
			active: this._active,
			index: this._index,
			scene: this._scene,
			scenes: this._scenes.map((s) => s.name),
			sceneCount: this._scenes.length,
			dwellMs: this.dwellMs,
			waitMediaEnd: this.waitMediaEnd,
			maxWaitMs: this.maxWaitMs,
			waitingMedia: this._waitingMedia,
			cycles: this._cycles,
			lastError: this.lastError,
		};
	}
}
