/**
 * Switcher: ATEM-style program/preview operations on top of obs-websocket v5.
 *
 * Pure helpers (parseRate, clampDurationMs) import nothing and are testable
 * without a connection. Every request name used here exists in obs-websocket
 * 5.x protocol: SetCurrentProgramScene, GetCurrentPreviewScene,
 * TriggerStudioModeTransition, SetCurrentSceneTransition,
 * SetCurrentSceneTransitionDuration, GetCurrentProgramScene,
 * GetStudioModeEnabled, SetStudioModeEnabled, SetTBarPosition.
 */

export const MIN_DURATION_MS = 50;
export const MAX_DURATION_MS = 20000;
export const DEFAULT_DURATION_MS = 300;

/**
 * Clamp a transition duration to OBS's accepted 50..20000 ms range.
 * Non-finite input falls back to DEFAULT_DURATION_MS.
 */
export function clampDurationMs (ms) {
	const n = Number(ms);
	if (!Number.isFinite(n))
		return DEFAULT_DURATION_MS;
	return Math.min(MAX_DURATION_MS, Math.max(MIN_DURATION_MS, Math.round(n)));
}

/**
 * Parse a Joes-style transition rate "s:ff" (seconds:frames) into milliseconds.
 *
 *	parseRate('1:15', 30) === 1500   // 1 second + 15 frames at 30 fps
 *	parseRate('0:45', 25) === 1800
 *	parseRate(1.5)        === 1500   // plain seconds also accepted
 *
 * "m:ss" is NOT supported: the part after the colon is frames, not seconds.
 * Throws on malformed input or a non-positive fps.
 */
export function parseRate (rate, fps = 30) {
	if (typeof rate === 'number') {
		if (!Number.isFinite(rate) || rate < 0)
			throw new RangeError(`parseRate: invalid rate ${rate}`);
		return Math.round(rate * 1000);
	}
	if (typeof rate !== 'string')
		throw new TypeError('parseRate: rate must be a string "s:ff" or a number of seconds');

	const match = rate.trim().match(/^(\d+(?:\.\d+)?)(?::(\d+(?:\.\d+)?))?$/);
	if (!match)
		throw new Error(`parseRate: invalid rate "${rate}" (expected "s:ff")`);

	const rateFps = Number(fps);
	if (!Number.isFinite(rateFps) || rateFps <= 0)
		throw new RangeError(`parseRate: fps must be > 0, got ${fps}`);

	const seconds = Number(match[1]);
	const frames = match[2] !== undefined ? Number(match[2]) : 0;
	return Math.round((seconds + frames / rateFps) * 1000);
}

function isUnsupportedError (e) {
	if (!e)
		return false;
	const code = e.code;
	if (code === 204 || code === '204')
		return true;
	const text = `${e.message || e}`;
	return /unknown request|request type not supported|not supported/i.test(text);
}

export default class Switcher {
	constructor (wrc, options = {}) {
		this.wrc = wrc;
		this.blackScene = options.blackScene !== undefined ? options.blackScene : 'Black';
		this.ftbActive = false;
		this._ftbPrev = null;
		this._tbarUnsupported = false;
		this._fps = options.fps !== undefined ? options.fps : 30;
	}

	_req (type, data) {
		if (!this.wrc || typeof this.wrc.call !== 'function')
			return Promise.reject(new Error('Switcher: no OBS connection'));
		return this.wrc.call(type, data);
	}

	/** Hard cut: set program to whatever is currently in preview. */
	async cut () {
		const preview = await this._req('GetCurrentPreviewScene');
		const sceneName = preview && (preview.sceneName || preview.currentPreviewSceneName);
		const sceneUuid = preview && (preview.sceneUuid || preview.currentPreviewSceneUuid);
		if (!sceneName && !sceneUuid)
			throw new Error('cut: could not determine the preview scene');
		const args = sceneName ? { sceneName } : { sceneUuid };
		return await this._req('SetCurrentProgramScene', args);
	}

	/** Auto transition: run the studio-mode transition using the current transition. */
	async auto () {
		return await this._req('TriggerStudioModeTransition');
	}

	async setTransition (name) {
		if (!name || typeof name !== 'string')
			throw new TypeError('setTransition: transition name required');
		return await this._req('SetCurrentSceneTransition', { transitionName: name });
	}

	async setDurationMs (ms) {
		const duration = clampDurationMs(ms);
		await this._req('SetCurrentSceneTransitionDuration', { transitionDuration: duration });
		return duration;
	}

	parseRate (rate, fps = this._fps) {
		return parseRate(rate, fps);
	}

	/**
	 * Move the T-Bar. position is clamped to 0..1; release tells OBS to finish
	 * the transition on release. Throws a clear error when the server does not
	 * implement SetTBarPosition, and remembers that so it fails fast after.
	 */
	async setTbar (position, release = true) {
		const p = Number(position);
		if (!Number.isFinite(p))
			throw new TypeError('setTbar: position must be a number 0..1');
		const pos = Math.min(1, Math.max(0, p));
		if (this._tbarUnsupported)
			throw new Error('setTbar: SetTBarPosition is not supported by this OBS WebSocket server');
		try {
			return await this._req('SetTBarPosition', { position: pos, release: release !== false });
		} catch (e) {
			if (isUnsupportedError(e)) {
				this._tbarUnsupported = true;
				const err = new Error('setTbar: SetTBarPosition is not supported by this OBS WebSocket server: ' + (e && e.message ? e.message : e));
				err.cause = e;
				throw err;
			}
			throw e;
		}
	}

	get tbarSupported () {
		return !this._tbarUnsupported;
	}

	/** Fade to black: toggle to the black scene and back to the previous program scene. */
	async ftbToggle () {
		if (!this.blackScene)
			throw new Error('ftbToggle: no blackScene configured');

		if (this.ftbActive) {
			const prev = this._ftbPrev;
			const target = prev && prev.sceneName
				? { sceneName: prev.sceneName }
				: (prev && prev.sceneUuid ? { sceneUuid: prev.sceneUuid } : null);
			if (!target) {
				this.ftbActive = false;
				this._ftbPrev = null;
				return false;
			}
			await this._req('SetCurrentProgramScene', target);
			this.ftbActive = false;
			this._ftbPrev = null;
			return false;
		}

		const current = await this._req('GetCurrentProgramScene');
		const prev = {
			sceneName: current && (current.sceneName || current.currentProgramSceneName),
			sceneUuid: current && (current.sceneUuid || current.currentProgramSceneUuid),
		};
		await this._req('SetCurrentProgramScene', { sceneName: this.blackScene });
		this._ftbPrev = prev;
		this.ftbActive = true;
		return true;
	}

	/** Toggle studio mode; returns the new enabled state. */
	async studioToggle () {
		const res = await this._req('GetStudioModeEnabled');
		const enabled = !!(res && res.studioModeEnabled);
		const next = !enabled;
		await this._req('SetStudioModeEnabled', { studioModeEnabled: next });
		return next;
	}
}
