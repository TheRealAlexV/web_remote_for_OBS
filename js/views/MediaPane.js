/**
 * MediaPane: Remote-tab list of media inputs with transport buttons.
 *
 * Lists OBS inputs whose kind is a media source (ffmpeg_source, vlc_source,
 * media_source, or any kind containing "media") and offers Play / Pause / Stop
 * / Restart through the obs-websocket request `TriggerMediaInputAction` with
 * the protocol enum strings `OBS_WEBSOCKET_MEDIA_INPUT_ACTION_*`.
 *
 * Playback state: when OBS supports `GetMediaInputStatus` (an optional
 * request in the protocol), refresh() reads `mediaState` per input. OBS 5.x
 * always emits `MediaInputPlaybackStarted` / `MediaInputPlaybackEnded`, which
 * are the fallback. Before either arrives the state is honestly "unknown".
 *
 * Public API:
 *   const pane = new MediaPane({ wrc, state });
 *   pane.mount(rootEl);
 *   pane.refresh();
 *   pane.setConnected(true/false);
 *   pane.destroy();
 *
 * The exported pure helpers are Node-safe and unit-tested.
 */

export const MEDIA_ACTIONS = ['play', 'pause', 'stop', 'restart'];

export const MEDIA_ACTION_ENUM = {
	play    : 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PLAY',
	pause   : 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_PAUSE',
	stop    : 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_STOP',
	restart : 'OBS_WEBSOCKET_MEDIA_INPUT_ACTION_RESTART',
};

const MEDIA_STATE_PREFIX = 'OBS_WEBSOCKET_MEDIA_INPUT_STATE_';

/** Map a protocol mediaState enum (or short name) to a short lowercase word. */
export function normalizeMediaState (raw) {
	if (typeof raw !== 'string' || raw.trim() === '')
		return 'unknown';
	let key = raw.trim().toUpperCase();
	if (key.startsWith(MEDIA_STATE_PREFIX))
		key = key.slice(MEDIA_STATE_PREFIX.length);
	else if (key.startsWith('OBS_WEBSOCKET_MEDIA_INPUT_ACTION_'))
		return 'unknown';
	const map = {
		NONE    : 'unknown',
		PLAYING : 'playing',
		OPENING : 'opening',
		BUFFERING: 'buffering',
		PAUSED  : 'paused',
		STOPPED : 'stopped',
		ENDED   : 'ended',
		ERROR   : 'error',
	};
	return map[key] || String(raw).trim().toLowerCase();
}

/** Human label for a state word. */
export function mediaStateLabel (state) {
	const s = normalizeMediaState(state);
	switch (s) {
	case 'unknown': return 'unknown';
	case 'playing': return 'playing';
	case 'opening': return 'opening';
	case 'buffering': return 'buffering';
	case 'paused': return 'paused';
	case 'stopped': return 'stopped';
	case 'ended': return 'ended';
	case 'error': return 'error';
	default: return s;
	}
}

/** True when an OBS input kind is a media source. */
export function isMediaKind (kind) {
	if (typeof kind !== 'string' || kind === '')
		return false;
	const k = kind.toLowerCase();
	if (k.includes('media'))
		return true;
	return k === 'ffmpeg_source' || k === 'vlc_source';
}

/** Accept either a GetInputList response or a raw inputs array. */
export function mediaInputsFromResponse (response) {
	if (Array.isArray(response))
		return response;
	if (response && Array.isArray(response.inputs))
		return response.inputs;
	return [];
}

/** Filter GetInputList output down to media inputs of a stable shape. */
export function filterMediaInputs (response) {
	const inputs = mediaInputsFromResponse(response);
	const out = [];
	for (const raw of inputs) {
		if (!raw || typeof raw !== 'object')
			continue;
		const inputName = raw.inputName;
		const inputKind = raw.inputKind || '';
		if (typeof inputName !== 'string' || inputName === '')
			continue;
		if (!isMediaKind(inputKind))
			continue;
		out.push({
			inputName,
			inputKind: typeof inputKind === 'string' ? inputKind : '',
			inputUuid: typeof raw.inputUuid === 'string' ? raw.inputUuid : '',
		});
	}
	return out;
}

/** Build the TriggerMediaInputAction request for a named transport button. */
export function mediaActionRequest (inputName, action) {
	if (typeof inputName !== 'string' || inputName === '')
		return null;
	const key = typeof action === 'string' ? action.trim().toLowerCase() : '';
	const mediaAction = MEDIA_ACTION_ENUM[key];
	if (!mediaAction)
		return null;
	return {
		requestType: 'TriggerMediaInputAction',
		requestData: { inputName, mediaAction },
	};
}

function makeEl (doc, tag, className, text) {
	const el = doc.createElement(tag);
	if (className) el.className = className;
	if (text !== undefined) el.textContent = text;
	return el;
}

function actionLabel (action) {
	switch (action) {
	case 'play': return 'Play';
	case 'pause': return 'Pause';
	case 'stop': return 'Stop';
	case 'restart': return 'Restart';
	default: return action;
	}
}

export default class MediaPane {
	constructor (deps = {}) {
		this.wrc = deps.wrc || null;
		this.state = deps.state || null;
		this.toast = typeof deps.toast === 'function' ? deps.toast : () => {};

		this.rootEl = null;
		this.el = null;
		this._mounted = false;
		this._destroyed = false;
		this.connected = false;
		this.inputs = [];
		this.states = new Map();     // inputName -> state word
		this.status_supported = null; // null untested, true yes, false unavailable
		this._gen = 0;
		this._loading = false;
		this._error = '';
		this._handlers = null;

		this._onStarted = (e) => {
			const name = e && (e.inputName || e.input);
			if (typeof name === 'string' && name !== '')
				this._setState(name, 'playing');
		};
		this._onEnded = (e) => {
			const name = e && (e.inputName || e.input);
			if (typeof name === 'string' && name !== '')
				this._setState(name, 'ended');
		};
		this._onAction = (e) => {
			const name = e && (e.inputName || e.input);
			const action = e && typeof e.mediaAction === 'string' ? e.mediaAction : '';
			if (typeof name !== 'string' || name === '')
				return;
			if (this.status_supported === true) {
				this._refreshStatus(name).catch(() => {});
				return;
			}
			// No status request available: only pause cannot be inferred from
			// the playback events, so show it as unknown rather than stale.
			if (action.endsWith('_PAUSE'))
				this._setState(name, 'unknown');
		};
		this._onRefreshClick = () => { this.refresh().catch(() => {}); };
	}

	mount (rootEl) {
		if (!rootEl)
			throw new Error('MediaPane.mount: root element required');
		const doc = rootEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
		if (!doc)
			throw new Error('MediaPane.mount: no document available');

		if (this.el && this.el.parentNode)
			this.el.parentNode.removeChild(this.el);

		this.rootEl = rootEl;
		this._mounted = true;
		this._destroyed = false;

		const el = makeEl(doc, 'div', 'cb-media');
		this.el = el;

		const head = makeEl(doc, 'div', 'cb-media-head');
		head.appendChild(makeEl(doc, 'h3', 'cb-media-title', 'Media'));
		const refreshBtn = makeEl(doc, 'button', 'cb-media-refresh', 'Refresh');
		refreshBtn.type = 'button';
		refreshBtn.id = 'cb_media_refresh';
		refreshBtn.addEventListener('click', this._onRefreshClick, false);
		head.appendChild(refreshBtn);
		el.appendChild(head);
		this._refreshBtn = refreshBtn;

		const status = makeEl(doc, 'p', 'cb-media-status', 'Disconnected — media inputs unavailable');
		status.id = 'cb_media_status';
		status.setAttribute('role', 'status');
		el.appendChild(status);
		this._statusEl = status;

		const list = makeEl(doc, 'ul', 'cb-media-list');
		list.id = 'cb_media_list';
		el.appendChild(list);
		this._listEl = list;

		const hint = makeEl(doc, 'p', 'cb-media-hint',
			'Playback state comes from OBS media events; "unknown" means OBS has not reported it yet.');
		el.appendChild(hint);

		rootEl.appendChild(el);

		if (this.wrc && typeof this.wrc.on === 'function') {
			this._handlers = [
				['MediaInputPlaybackStarted', this._onStarted],
				['MediaInputPlaybackEnded', this._onEnded],
				['MediaInputActionTriggered', this._onAction],
			];
			for (const [name, fn] of this._handlers) {
				try { this.wrc.on(name, fn); } catch { /* event subscription is best-effort */ }
			}
		}

		this._syncButtons();
		this._render();
		return this;
	}

	setConnected (connected) {
		const next = !!connected;
		if (next === this.connected) {
			if (next && this._mounted && !this.inputs.length)
				this.refresh().catch(() => {});
			return this;
		}
		this.connected = next;
		if (!this._mounted)
			return this;
		if (next) {
			this.status_supported = null;
			this.refresh().catch(() => {});
		} else {
			this._gen += 1;
			this.inputs = [];
			this.states.clear();
			this._loading = false;
			this._error = '';
			this._render();
		}
		return this;
	}

	async refresh () {
		if (this._destroyed || !this._mounted)
			return;
		if (!this.connected) {
			this._render();
			return;
		}
		if (!this.wrc || typeof this.wrc.call !== 'function') {
			this._error = 'OBS connection unavailable';
			this._render();
			return;
		}
		const gen = ++this._gen;
		this._loading = true;
		this._render();
		let res = null;
		try {
			res = await this.wrc.call('GetInputList');
		} catch (e) {
			res = null;
		}
		if (gen !== this._gen || this._destroyed || !this._mounted)
			return;
		this._loading = false;
		if (!res) {
			this._error = 'Could not read inputs from OBS';
			this._inputsSnapshot = this.inputs.slice();
			this.inputs = [];
			this._render();
			return;
		}
		this._error = '';
		const next = filterMediaInputs(res);
		const names = new Set(next.map((i) => i.inputName));
		for (const name of [...this.states.keys()]) {
			if (!names.has(name))
				this.states.delete(name);
		}
		for (const item of next) {
			if (!this.states.has(item.inputName))
				this.states.set(item.inputName, 'unknown');
		}
		this.inputs = next;
		this._render();
		await this._refreshAllStatuses(gen);
	}

	async _refreshAllStatuses (gen) {
		if (this.status_supported === false || this._destroyed)
			return;
		if (!this.wrc || typeof this.wrc.safeCall !== 'function')
			return;
		let anyOk = false;
		for (const item of this.inputs) {
			if (gen !== this._gen || this._destroyed)
				return;
			const status = await this.wrc.safeCall('GetMediaInputStatus', { inputName: item.inputName });
			if (status && typeof status === 'object' && typeof status.mediaState === 'string') {
				anyOk = true;
				this._setState(item.inputName, normalizeMediaState(status.mediaState));
			}
		}
		if (this.inputs.length) {
			if (anyOk)
				this.status_supported = true;
			else
				this.status_supported = false;
		}
	}

	async _refreshStatus (inputName) {
		if (!this.wrc || typeof this.wrc.safeCall !== 'function')
			return;
		const status = await this.wrc.safeCall('GetMediaInputStatus', { inputName });
		if (status && typeof status === 'object' && typeof status.mediaState === 'string')
			this._setState(inputName, normalizeMediaState(status.mediaState));
	}

	_setState (inputName, state) {
		const next = normalizeMediaState(state);
		if (this.states.get(inputName) === next)
			return;
		if (this.inputs.some((i) => i.inputName === inputName))
			this.states.set(inputName, next);
		if (this._mounted)
			this._renderStates();
	}

	async trigger (inputName, action) {
		const req = mediaActionRequest(inputName, action);
		if (!req)
			return false;
		if (!this.connected) {
			this.toast('Disconnected from OBS', 'error');
			return false;
		}
		if (!this.wrc || typeof this.wrc.call !== 'function') {
			this.toast('OBS connection unavailable', 'error');
			return false;
		}
		try {
			await this.wrc.call(req.requestType, req.requestData);
		} catch (e) {
			this.toast('Media ' + actionLabel(action).toLowerCase() + ' failed: '
				+ (e && e.message ? e.message : String(e)), 'error');
			return false;
		}
		if (this.status_supported === true) {
			try { await this._refreshStatus(inputName); } catch { /* status refresh stays best-effort */ }
		}
		return true;
	}

	destroy () {
		this._destroyed = true;
		this._gen += 1;
		this._mounted = false;
		if (this.wrc && typeof this.wrc.off === 'function' && this._handlers) {
			for (const [name, fn] of this._handlers) {
				try { this.wrc.off(name, fn); } catch { /* ignore */ }
			}
		}
		this._handlers = null;
		if (this._refreshBtn)
			this._refreshBtn.removeEventListener('click', this._onRefreshClick, false);
		if (this.el && this.el.parentNode)
			this.el.parentNode.removeChild(this.el);
		this.el = null;
		this.rootEl = null;
	}

	_syncButtons () {
		if (this._refreshBtn)
			this._refreshBtn.disabled = !this.connected || this._loading;
	}

	_render () {
		if (!this._mounted || !this.el)
			return;
		this.el.dataset.connected = this.connected ? 'true' : 'false';
		this._syncButtons();

		if (!this.connected) {
			this._statusEl.textContent = 'Disconnected — media inputs unavailable';
			this._listEl.textContent = '';
			this._rows = [];
			return;
		}

		if (this._error) {
			this._statusEl.textContent = this._error;
			this._listEl.textContent = '';
			this._rows = [];
			return;
		}

		if (this._loading && !this.inputs.length) {
			this._statusEl.textContent = 'Loading media inputs...';
			this._listEl.textContent = '';
			this._rows = [];
			return;
		}

		this._statusEl.textContent = this.inputs.length
			? `${this.inputs.length} media input${this.inputs.length === 1 ? '' : 's'}`
			: 'No media inputs';
		this._renderList();
	}

	_renderList () {
		const doc = this.el.ownerDocument;
		this._listEl.textContent = '';
		this._rows = [];
		for (const item of this.inputs) {
			const li = makeEl(doc, 'li', 'cb-media-item');
			li.dataset.inputName = item.inputName;
			const info = makeEl(doc, 'div', 'cb-media-info');
			info.appendChild(makeEl(doc, 'span', 'cb-media-name', item.inputName));
			const stateEl = makeEl(doc, 'span', 'cb-media-state', '');
			stateEl.setAttribute('role', 'status');
			info.appendChild(stateEl);
			li.appendChild(info);

			const actions = makeEl(doc, 'div', 'cb-media-actions');
			for (const action of MEDIA_ACTIONS) {
				const btn = makeEl(doc, 'button', 'cb-media-action', actionLabel(action));
				btn.type = 'button';
				btn.dataset.action = action;
				btn.dataset.inputName = item.inputName;
				btn.setAttribute('aria-label', `${actionLabel(action)} ${item.inputName}`);
				btn.addEventListener('click', () => {
					this.trigger(item.inputName, action).catch(() => {});
				}, false);
				actions.appendChild(btn);
			}
			li.appendChild(actions);
			this._listEl.appendChild(li);
			this._rows.push({ name: item.inputName, stateEl, item });
		}
		this._renderStates();
	}

	_renderStates () {
		if (!this._rows)
			return;
		for (const row of this._rows) {
			const state = this.states.get(row.name) || 'unknown';
			row.stateEl.textContent = mediaStateLabel(state);
			row.stateEl.dataset.state = state;
		}
	}
}
