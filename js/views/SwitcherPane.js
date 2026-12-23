/**
 * SwitcherPane: program/preview scene buses, CUT/AUTO, transition + rate,
 * T-bar, FTB, studio mode and DSK controls for the Remote view.
 *
 * Public API for L8:
 *   const pane = new SwitcherPane({
 *     switcher,              // Switcher instance (switcher.wrc used for bus calls)
 *     dsk,                   // Dsk instance (optional)
 *     state,                 // ObsState
 *     getScenes,             // () => [{sceneName}|string] (or Map)
 *     toast,                 // optional (msg, level) => void
 *     bus,                   // optional Bus; listens 'connected' / 'disconnected'
 *     connected,             // optional initial connection bool
 *     getDskScene,           // optional (dskName) => default scene to turn a DSK on
 *   });
 *   pane.mount(rootEl);
 *   pane.refresh();            // re-read getScenes()/Dsk list
 *   pane.setConnected(bool);   // L8 can call directly instead of bus events
 *   pane.destroy();
 */

import {
	parseRate,
	clampDurationMs,
	DEFAULT_DURATION_MS,
} from '../obs/Switcher.js';

const RELEVANT_STATE_EVENTS = new Set([
	'CurrentProgramSceneChanged',
	'CurrentPreviewSceneChanged',
	'StudioModeStateChanged',
	'CurrentSceneTransitionChanged',
	'CurrentSceneTransitionDurationChanged',
	'SceneTransitionStarted',
	'SceneTransitionEnded',
	'dsk_scene_changed',
	'hydrate',
]);

/** Normalize a scene list from strings, OBS scene objects, or a Map. */
export function normalizeScenes (list) {
	let raw = list;
	if (raw instanceof Map)
		raw = [...raw.values()];
	if (!Array.isArray(raw))
		return [];
	const out = [];
	const seen = new Set();
	for (const item of raw) {
		let name = '';
		if (typeof item === 'string')
			name = item;
		else if (item && typeof item === 'object')
			name = item.sceneName || item.name || item.scene || '';
		if (!name || seen.has(name))
			continue;
		seen.add(name);
		out.push(String(name));
	}
	return out;
}

/**
 * Normalize a GetSceneTransitionList response into unique transition names.
 * obs-websocket 5.x: { transitions: [{ transitionName, ... }], currentSceneTransitionName }.
 * Accepts a nested responseData wrapper and plain-string entries defensively.
 */
export function normalizeTransitions (response) {
	let res = response;
	for (let depth = 0; depth < 3 && res && typeof res === 'object' && 'responseData' in res; depth++)
		res = res.responseData;
	if (!res || typeof res !== 'object')
		return [];
	const list = Array.isArray(res.transitions) ? res.transitions
		: (Array.isArray(res.sceneTransitions) ? res.sceneTransitions : []);
	const out = [];
	for (const t of list) {
		const name = typeof t === 'string' ? t : (t && (t.transitionName || t.name));
		if (name && !out.includes(name))
			out.push(name);
	}
	return out;
}

/**
 * Format milliseconds as an OBS "s:ff" rate string at `fps` frames per second.
 * Uses DEFAULT_DURATION_MS when ms is not finite. Rounds frames to nearest.
 */
export function formatRate (ms, fps = 30) {
	const rateFps = Number.isFinite(Number(fps)) && Number(fps) > 0 ? Number(fps) : 30;
	const value = Number(ms);
	const safeMs = Number.isFinite(value) ? Math.max(0, value) : DEFAULT_DURATION_MS;
	let seconds = Math.floor(safeMs / 1000);
	let frames = Math.round(((safeMs - seconds * 1000) / 1000) * rateFps);
	if (frames >= rateFps) {
		seconds += 1;
		frames = 0;
	}
	if (frames < 0)
		frames = 0;
	return `${seconds}:${String(frames).padStart(2, '0')}`;
}

function makeEl (doc, tag, className, text) {
	const el = doc.createElement(tag);
	if (className)
		el.className = className;
	if (text !== undefined && text !== null)
		el.textContent = text;
	return el;
}

function errorText (e) {
	return e && e.message ? e.message : String(e);
}

export default class SwitcherPane {
	constructor (deps = {}) {
		this.switcher = deps.switcher || null;
		this.dsk = deps.dsk || null;
		this.state = deps.state || null;
		this.getScenes = typeof deps.getScenes === 'function' ? deps.getScenes : () => [];
		this.toast = typeof deps.toast === 'function' ? deps.toast : null;
		this.bus = deps.bus || null;
		this.getDskScene = typeof deps.getDskScene === 'function' ? deps.getDskScene : null;
		this.dskScenes = deps.dskScenes || null;
		this.fps = Number.isFinite(deps.fps) ? deps.fps : null;

		if (deps.connected !== undefined)
			this.connected = !!deps.connected;
		else if (typeof deps.isConnected === 'function')
			this.connected = !!deps.isConnected();
		else
			this.connected = true;

		this.rootEl = null;
		this.el = null;
		this._els = {};
		this._unsubs = [];
		this._scenes = [];
		this._busButtons = [];
		this._dskButtons = [];
		this._transitions = [];
		this._transitionSig = '';
		this._tbarErrorShown = false;
		this._rateFocused = false;
		this._rateBusy = false;
		this._probing = false;
		this._dskProbeState = null; // null | 'probing' | 'ok' | 'unavailable'
		this._dskProbeError = null;
		this._probeTimeoutMs = Number.isFinite(deps.probeTimeoutMs) && deps.probeTimeoutMs > 0
			? Number(deps.probeTimeoutMs)
			: 5000;
		this._setTimeout = typeof deps.setTimeout === 'function' ? deps.setTimeout : null;
		this._clearTimeout = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : null;
		this._dskPending = new Set();
		this._mounted = false;

		this._onStateChange = (evt) => this._handleState(evt);
		this._onDskChange = () => this._handleDskChange();
	}

	mount (rootEl) {
		if (!rootEl)
			throw new Error('SwitcherPane.mount: root element required');
		const doc = rootEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
		if (!doc)
			throw new Error('SwitcherPane.mount: no document available');

		this._teardown();
		this.rootEl = rootEl;
		this.el = makeEl(doc, 'div', 'cb-switcher');
		this._doc = doc;
		this._buildDom(doc);
		rootEl.appendChild(this.el);
		this._mounted = true;

		if (this.state && typeof this.state.on === 'function') {
			const unsub = this.state.on('change', this._onStateChange);
			if (typeof unsub === 'function')
				this._unsubs.push(unsub);
		}
		if (this.dsk && typeof this.dsk.on === 'function') {
			for (const event of ['change', 'dsk_scene_changed', 'error']) {
				const unsub = this.dsk.on(event, () => this._handleDskChange());
				if (typeof unsub === 'function')
					this._unsubs.push(unsub);
			}
		}
		if (this.bus && typeof this.bus.on === 'function') {
			const onConn = () => this.setConnected(true);
			const onDisc = () => this.setConnected(false);
			for (const [name, fn] of [['connected', onConn], ['disconnected', onDisc]]) {
				const unsub = this.bus.on(name, fn);
				if (typeof unsub === 'function')
					this._unsubs.push(unsub);
			}
		}

		this._renderBuses();
		this._renderDsk();
		this._sync();
		this._loadTransitions();
		if (this.dsk && this.dsk.available === null && this.connected)
			this._probeDsk();
		return this;
	}

	_buildDom (doc) {
		const status = makeEl(doc, 'div', 'cb-switcher__status');
		status.setAttribute('role', 'status');
		status.setAttribute('aria-live', 'polite');

		const buses = makeEl(doc, 'div', 'cb-switcher__buses');
		for (const bus of ['preview', 'program']) {
			const section = makeEl(doc, 'section', 'cb-bus');
			section.dataset.bus = bus;
			const title = makeEl(doc, 'h3', 'cb-bus__title', bus === 'preview' ? 'PREVIEW' : 'PROGRAM');
			const list = makeEl(doc, 'div', 'cb-bus__scenes');
			list.dataset.role = `${bus}-scenes`;
			section.append(title, list);
			buses.appendChild(section);
		}

		const controls = makeEl(doc, 'div', 'cb-switcher__controls');
		const cut = makeEl(doc, 'button', 'cb-switcher__btn cb-switcher__btn--cut', 'CUT');
		cut.type = 'button';
		cut.setAttribute('aria-label', 'Cut to program');
		const auto = makeEl(doc, 'button', 'cb-switcher__btn cb-switcher__btn--auto', 'AUTO');
		auto.type = 'button';
		auto.setAttribute('aria-label', 'Auto transition');

		const transGroup = makeEl(doc, 'div', 'cb-switcher__group cb-switcher__transition');
		const transLabel = makeEl(doc, 'label', 'cb-switcher__label', 'Transition');
		const select = makeEl(doc, 'select', 'cb-switcher__select');
		select.setAttribute('aria-label', 'Transition type');
		transLabel.appendChild(select);
		const rateLabel = makeEl(doc, 'label', 'cb-switcher__label', 'Rate (s:ff)');
		const rate = makeEl(doc, 'input', 'cb-switcher__rate');
		rate.type = 'text';
		rate.inputMode = 'decimal';
		rate.placeholder = '0:09';
		rate.autocomplete = 'off';
		rate.setAttribute('aria-label', 'Transition duration in seconds:frames');
		rateLabel.appendChild(rate);
		transGroup.append(transLabel, rateLabel);

		const toggles = makeEl(doc, 'div', 'cb-switcher__group cb-switcher__toggles');
		const ftb = makeEl(doc, 'button', 'cb-switcher__btn cb-switcher__toggle', 'FTB: OFF');
		ftb.type = 'button';
		const studio = makeEl(doc, 'button', 'cb-switcher__btn cb-switcher__toggle', 'STUDIO MODE: OFF');
		studio.type = 'button';
		toggles.append(ftb, studio);

		controls.append(cut, auto, transGroup, toggles);

		const tbarWrap = makeEl(doc, 'div', 'cb-switcher__group cb-switcher__tbar');
		const tbarLabel = makeEl(doc, 'label', 'cb-switcher__label', 'T-Bar');
		const tbar = makeEl(doc, 'input', 'cb-switcher__range');
		tbar.type = 'range';
		tbar.min = '0';
		tbar.max = '100';
		tbar.step = '1';
		tbar.value = '0';
		tbar.setAttribute('aria-label', 'T-Bar transition position');
		tbarLabel.appendChild(tbar);
		tbarWrap.appendChild(tbarLabel);

		const dskSection = makeEl(doc, 'section', 'cb-switcher__dsk');
		const dskTitle = makeEl(doc, 'h3', 'cb-switcher__dsk-title', 'Downstream Keys');
		const dskRow = makeEl(doc, 'div', 'cb-switcher__dsk-buttons');
		dskSection.append(dskTitle, dskRow);

		this.el.append(status, buses, controls, tbarWrap, dskSection);

		this._els = {
			status,
			cut,
			auto,
			select,
			rate,
			ftb,
			studio,
			tbarWrap,
			tbar,
			dskSection,
			dskRow,
		};

		cut.addEventListener('click', () => this._cut());
		auto.addEventListener('click', () => this._auto());
		select.addEventListener('change', () => this._changeTransition(select.value));
		rate.addEventListener('focus', () => { this._rateFocused = true; });
		rate.addEventListener('blur', () => {
			this._rateFocused = false;
			this._sync();
		});
		rate.addEventListener('change', () => this._commitRate());
		rate.addEventListener('keydown', (event) => {
			if (event.key === 'Enter') {
				if (typeof event.preventDefault === 'function')
					event.preventDefault();
				this._commitRate();
			} else if (event.key === 'Escape') {
				this._rateFocused = false;
				rate.value = formatRate(this._currentDurationMs(), this._rateFps());
				if (typeof rate.blur === 'function')
					rate.blur();
			}
		});
		tbar.addEventListener('input', () => this._onTbarInput());
		tbar.addEventListener('change', () => this._onTbarRelease());
		ftb.addEventListener('click', () => this._toggleFtb());
		studio.addEventListener('click', () => this._toggleStudio());
	}

	_renderBuses () {
		if (!this._els || !this._doc)
			return;
		this._scenes = normalizeScenes(this.getScenes ? this.getScenes() : []);
		this._busButtons = [];
		for (const bus of ['preview', 'program']) {
			const container = this.el.querySelector(`[data-role="${bus}-scenes"]`);
			if (!container)
				continue;
			container.replaceChildren();
			for (const name of this._scenes) {
				const button = makeEl(this._doc, 'button', 'cb-bus__scene');
				button.type = 'button';
				button.dataset.scene = name;
				button.dataset.bus = bus;
				const label = makeEl(this._doc, 'span', 'cb-bus__scene-name', name);
				const tag = makeEl(this._doc, 'span', 'cb-bus__tag', '');
				button.append(label, tag);
				button.addEventListener('click', () => this._selectScene(bus, name));
				container.appendChild(button);
				this._busButtons.push({ button, name, bus, tag });
			}
		}
		this._syncBusButtons();
		if (this._els)
			this._sync();
	}

	_renderDsk () {
		if (!this._els || !this._doc)
			return;
		const dsk = this.dsk;
		const available = dsk ? dsk.available !== false : false;
		let list = [];
		if (dsk && typeof dsk.list === 'function') {
			try { list = dsk.list() || []; } catch { list = []; }
		}
		if (!Array.isArray(list))
			list = [];
		const show = !!dsk && available && list.length > 0;
		this._els.dskSection.hidden = !show;
		this._els.dskRow.replaceChildren();
		this._dskButtons = [];
		if (!show)
			return;
		list.forEach((rec, idx) => {
			const label = `DSK ${idx + 1}`;
			const button = makeEl(this._doc, 'button', 'cb-switcher__btn cb-switcher__dsk-btn', `${label}: OFF`);
			button.type = 'button';
			button.dataset.dsk = rec.name || label;
			button.setAttribute('aria-label', `${label} ${rec.name || ''}`.trim());
			button.addEventListener('click', () => this._toggleDsk(rec, idx));
			this._els.dskRow.appendChild(button);
			this._dskButtons.push({ button, rec, idx, label });
		});
		this._syncDskButtons();
	}

	_syncDskButtons () {
		for (const entry of this._dskButtons) {
			const rec = entry.rec;
			const fresh = this._freshDsk(rec.name) || rec;
			const on = !!fresh.scene;
			const pending = this._dskPending.has(rec.name || entry.label);
			entry.button.textContent = `${entry.label}: ${on ? 'ON' : 'OFF'}`;
			entry.button.dataset.state = on ? 'on' : 'off';
			entry.button.setAttribute('aria-pressed', on ? 'true' : 'false');
			const disabled = !this._canControl() || pending;
			this._setDisabled(entry.button, disabled);
			entry.button.setAttribute('aria-busy', pending ? 'true' : 'false');
		}
	}

	_freshDsk (name) {
		if (!this.dsk || typeof this.dsk.list !== 'function' || !name)
			return null;
		try {
			const list = this.dsk.list() || [];
			return list.find((d) => d.name === name) || null;
		} catch {
			return null;
		}
	}

	_handleDskChange () {
		if (!this._mounted)
			return;
		this._renderDsk();
		this._sync();
	}

	_handleState (evt) {
		if (!this._mounted)
			return;
		const type = evt && evt.type;
		if (type && !RELEVANT_STATE_EVENTS.has(type))
			return;
		if (type === 'CurrentProgramSceneChanged' && this._els.tbar)
			this._els.tbar.value = '0';
		if (type === 'CurrentSceneTransitionChanged')
			this._syncTransitionOptions();
		this._sync();
	}

	async _loadTransitions () {
		const wrc = this.switcher && this.switcher.wrc;
		if (!wrc || typeof wrc.call !== 'function')
			return;
		try {
			const res = await wrc.call('GetSceneTransitionList');
			this._transitions = normalizeTransitions(res);
		} catch (e) {
			// Keep whatever state.currentName tells us; the select degrades to that.
			this._transitions = [];
		}
		if (this._mounted)
			this._syncTransitionOptions();
	}

	_syncTransitionOptions () {
		const select = this._els.select;
		if (!select || !this._doc)
			return;
		const current = this.state && this.state.transition ? this.state.transition.currentName : null;
		const names = this._transitions.slice();
		if (current && !names.includes(current))
			names.unshift(current);
		const sig = names.join('\u0000');
		if (sig !== this._transitionSig) {
			this._transitionSig = sig;
			select.replaceChildren();
			if (names.length === 0) {
				const opt = makeEl(this._doc, 'option', null, 'Unavailable');
				opt.value = '';
				select.appendChild(opt);
			} else {
				for (const name of names) {
					const opt = makeEl(this._doc, 'option', null, name);
					opt.value = name;
					select.appendChild(opt);
				}
			}
		}
		if (names.length > 0) {
			const want = current && names.includes(current) ? current : select.value;
			if (want && names.includes(want))
				select.value = want;
		}
	}

	_syncBusButtons () {
		const state = this.state;
		for (const entry of this._busButtons) {
			const isProgram = !!(state && typeof state.isProgram === 'function' && state.isProgram(entry.name));
			const isPreview = !!(state && typeof state.isPreview === 'function' && state.isPreview(entry.name));
			let stateName = 'idle';
			if (isProgram && isPreview)
				stateName = 'both';
			else if (isProgram)
				stateName = 'program';
			else if (isPreview)
				stateName = 'preview';
			entry.button.dataset.state = stateName;
			const pressed = entry.bus === 'preview' ? isPreview : isProgram;
			entry.button.setAttribute('aria-pressed', pressed ? 'true' : 'false');
			entry.tag.textContent = stateName === 'both'
				? 'PGM+PVW'
				: (stateName === 'program' ? 'PGM' : (stateName === 'preview' ? 'PVW' : ''));
			this._setDisabled(entry.button, !this._canControl());
		}
	}

	_sync () {
		if (!this._els)
			return;
		const connected = !!this.connected;
		const canControl = this._canControl();
		if (this.el) {
			this.el.dataset.connected = connected ? 'true' : 'false';
			this.el.dataset.dskProbe = this._dskProbeState || 'idle';
			if (this._dskProbeError)
				this.el.dataset.dskError = 'true';
			else
				delete this.el.dataset.dskError;
		}
		if (this._els.status) {
			this._els.status.hidden = connected;
			this._els.status.textContent = connected ? '' : 'OBS not connected — controls disabled';
		}

		const state = this.state;
		const studioOn = !!(state && state.studioMode);
		const ftbOn = !!(this.switcher && (this.switcher.ftbActive
			|| (this.switcher.blackScene && state && typeof state.isProgram === 'function' && state.isProgram(this.switcher.blackScene))));

		if (this._els.studio) {
			this._els.studio.textContent = `STUDIO MODE: ${studioOn ? 'ON' : 'OFF'}`;
			this._els.studio.dataset.state = studioOn ? 'on' : 'off';
			this._els.studio.setAttribute('aria-pressed', studioOn ? 'true' : 'false');
		}
		if (this._els.ftb) {
			this._els.ftb.textContent = `FTB: ${ftbOn ? 'ON' : 'OFF'}`;
			this._els.ftb.dataset.state = ftbOn ? 'on' : 'off';
			this._els.ftb.setAttribute('aria-pressed', ftbOn ? 'true' : 'false');
			if (this.switcher && this.switcher.blackScene)
				this._els.ftb.title = `Black scene: ${this.switcher.blackScene}`;
		}

		this._setDisabled(this._els.cut, !canControl);
		this._setDisabled(this._els.auto, !canControl);
		this._setDisabled(this._els.ftb, !canControl);
		this._setDisabled(this._els.studio, !canControl);
		this._setDisabled(this._els.rate, !canControl);

		this._syncTransitionOptions();
		if (this._els.select) {
			const hasOptions = this._els.select.options && this._els.select.options.length > 0
				&& this._els.select.options[0].value !== '';
			this._setDisabled(this._els.select, !canControl || !hasOptions);
		}

		if (this._els.tbarWrap) {
			const supported = !!(this.switcher && this.switcher.tbarSupported !== false && this.switcher.tbarSupported);
			this._els.tbarWrap.hidden = !supported;
			if (this._els.tbar)
				this._setDisabled(this._els.tbar, !canControl);
		}

		if (this._els.rate && !this._rateFocused && !this._rateBusy) {
			const ms = this._currentDurationMs();
			this._els.rate.value = formatRate(ms, this._rateFps());
			this._els.rate.removeAttribute('aria-invalid');
		}

		this._syncBusButtons();
		this._syncDskButtons();
	}

	_currentDurationMs () {
		if (this.state && this.state.transition && Number.isFinite(Number(this.state.transition.durationMs)))
			return Number(this.state.transition.durationMs);
		return DEFAULT_DURATION_MS;
	}

	_rateFps () {
		if (this.switcher && Number.isFinite(Number(this.switcher._fps)) && Number(this.switcher._fps) > 0)
			return Number(this.switcher._fps);
		if (Number.isFinite(this.fps) && this.fps > 0)
			return this.fps;
		return 30;
	}

	_canControl () {
		return !!this.connected && !!this.switcher;
	}

	_setDisabled (el, disabled) {
		if (!el)
			return;
		el.disabled = !!disabled;
		if (disabled)
			el.setAttribute('aria-disabled', 'true');
		else
			el.removeAttribute('aria-disabled');
	}

	_toast (msg, level = 'info') {
		if (this.toast) {
			try { this.toast(msg, level); } catch {}
		}
	}

	refresh () {
		if (!this._mounted)
			return this;
		this._renderBuses();
		this._renderDsk();
		this._sync();
		return this;
	}

	setConnected (connected) {
		const next = !!connected;
		const changed = next !== this.connected;
		this.connected = next;
		if (!this._mounted)
			return this;
		if (changed && next) {
			if (this.dsk && this.dsk.available === null)
				this._probeDsk();
			this._loadTransitions();
		}
		this._sync();
		return this;
	}

	async _probeDsk () {
		if (this._probing || !this.dsk || typeof this.dsk.probe !== 'function')
			return;
		this._probing = true;
		const wasUnavailable = this._dskProbeState === 'unavailable';
		this._dskProbeState = 'probing';
		try {
			let lastError = null;
			for (let attempt = 0; attempt < 2; attempt++) {
				const outcome = await this._probeDskOnce();
				if (outcome.ok) {
					this._dskProbeState = 'ok';
					this._dskProbeError = null;
					return;
				}
				lastError = outcome.error || new Error('downstream-keyer probe failed');
				this._dskProbeError = lastError;
			}
			// Both attempts timed out / failed: settle as unavailable, never hang.
			this._dskProbeState = 'unavailable';
			if (this.dsk.available === null)
				this.dsk.available = false;
			if (!this.dsk.lastError)
				this.dsk.lastError = lastError;
			if (!wasUnavailable && this.toast)
				this.toast(`DSK controls unavailable: ${errorText(lastError)}`, 'error');
		} catch (e) {
			// Defensive: sync throws or a broken probe() never leave _probing set.
			this._dskProbeState = 'unavailable';
			this._dskProbeError = e;
			if (this.dsk.available === null)
				this.dsk.available = false;
			if (!this.dsk.lastError)
				this.dsk.lastError = e;
			if (!wasUnavailable && this.toast)
				this.toast(`DSK controls unavailable: ${errorText(e)}`, 'error');
		} finally {
			this._probing = false;
			if (this._mounted) {
				this._renderDsk();
				this._sync();
			}
		}
	}

	/**
	 * One probe attempt bounded by _probeTimeoutMs. Resolves { ok, error } and
	 * never rejects, so a stalled wrc.call cannot block the retry guard.
	 */
	async _probeDskOnce () {
		const ms = this._probeTimeoutMs;
		const setT = this._setTimeout || setTimeout;
		const clearT = this._clearTimeout || clearTimeout;
		let timer = null;
		try {
			const probePromise = Promise.resolve()
				.then(() => this.dsk.probe())
				.then((value) => {
					if (value === false || this.dsk.available === false)
						return { ok: false, error: this.dsk.lastError || new Error('downstream-keyer unavailable') };
					return { ok: true, value };
				});
			const timeoutPromise = new Promise((resolve) => {
				timer = setT(() => resolve({
					ok: false,
					error: new Error(`DSK probe timed out after ${ms}ms`),
				}), ms);
			});
			return await Promise.race([probePromise, timeoutPromise]);
		} catch (e) {
			return { ok: false, error: e };
		} finally {
			if (timer !== null && timer !== undefined)
				clearT(timer);
		}
	}

	async _selectScene (bus, name) {
		if (!this._canControl()) {
			this._toast('OBS not connected', 'error');
			return;
		}
		const wrc = this.switcher && this.switcher.wrc;
		if (!wrc || typeof wrc.call !== 'function') {
			this._toast('OBS not connected', 'error');
			return;
		}
		const studio = !!(this.state && this.state.studioMode);
		try {
			if (bus === 'preview' && studio)
				await wrc.call('SetCurrentPreviewScene', { sceneName: name });
			else
				await wrc.call('SetCurrentProgramScene', { sceneName: name });
		} catch (e) {
			this._toast(`Could not switch scene: ${errorText(e)}`, 'error');
		}
	}

	async _cut () {
		if (!this._canControl())
			return;
		try {
			await this.switcher.cut();
		} catch (e) {
			this._toast(`Cut failed: ${errorText(e)}`, 'error');
		}
	}

	async _auto () {
		if (!this._canControl())
			return;
		try {
			await this.switcher.auto();
		} catch (e) {
			this._toast(`Auto transition failed: ${errorText(e)}`, 'error');
		}
	}

	async _changeTransition (name) {
		if (!this._canControl() || !name)
			return;
		try {
			await this.switcher.setTransition(name);
		} catch (e) {
			this._toast(`Could not set transition: ${errorText(e)}`, 'error');
			this._sync();
		}
	}

	async _commitRate () {
		if (!this._canControl() || this._rateBusy || !this._els.rate)
			return;
		const input = this._els.rate;
		const raw = input.value.trim();
		const fps = this._rateFps();
		let ms;
		try {
			ms = (typeof this.switcher.parseRate === 'function')
				? this.switcher.parseRate(raw, fps)
				: parseRate(raw, fps);
		} catch (e) {
			input.setAttribute('aria-invalid', 'true');
			this._toast(`Invalid rate "${raw}" (use s:ff, e.g. 1:15): ${errorText(e)}`, 'error');
			return;
		}
		const clamped = clampDurationMs(ms);
		this._rateBusy = true;
		try {
			await this.switcher.setDurationMs(clamped);
			input.value = formatRate(clamped, fps);
			input.removeAttribute('aria-invalid');
		} catch (e) {
			this._toast(`Could not set transition duration: ${errorText(e)}`, 'error');
		} finally {
			this._rateBusy = false;
		}
	}

	_onTbarInput () {
		if (!this._canControl() || !this.switcher || !this._els.tbar)
			return;
		const pos = Math.min(1, Math.max(0, Number(this._els.tbar.value) / 100));
		if (!Number.isFinite(pos))
			return;
		Promise.resolve()
			.then(() => this.switcher.setTbar(pos, false))
			.catch((e) => this._handleTbarError(e));
	}

	_onTbarRelease () {
		if (!this._canControl() || !this.switcher || !this._els.tbar)
			return;
		const pos = Math.min(1, Math.max(0, Number(this._els.tbar.value) / 100));
		if (!Number.isFinite(pos))
			return;
		Promise.resolve()
			.then(() => this.switcher.setTbar(pos, true))
			.catch((e) => this._handleTbarError(e))
			.finally(() => {
				if (this._els && this._els.tbar)
					this._els.tbar.value = '0';
			});
	}

	_handleTbarError (e) {
		if (!this._tbarErrorShown) {
			this._tbarErrorShown = true;
			this._toast(`T-Bar failed: ${errorText(e)}`, 'error');
		}
		this._sync();
	}

	async _toggleFtb () {
		if (!this._canControl())
			return;
		try {
			await this.switcher.ftbToggle();
		} catch (e) {
			this._toast(`FTB failed: ${errorText(e)}`, 'error');
		}
		this._sync();
	}

	async _toggleStudio () {
		if (!this._canControl())
			return;
		try {
			await this.switcher.studioToggle();
		} catch (e) {
			this._toast(`Studio mode failed: ${errorText(e)}`, 'error');
		}
		this._sync();
	}

	_dskTargetScene (rec) {
		const name = rec.name;
		if (typeof this.getDskScene === 'function') {
			try {
				const s = this.getDskScene(name);
				if (s)
					return s;
			} catch {}
		}
		if (this.dskScenes && typeof this.dskScenes === 'object') {
			if (typeof this.dskScenes.get === 'function') {
				const s = this.dskScenes.get(name);
				if (s)
					return s;
			} else if (this.dskScenes[name]) {
				return this.dskScenes[name];
			}
		}
		if (rec.oldScene)
			return rec.oldScene;
		const stateDsk = this.state && this.state.dskScenes;
		if (stateDsk && typeof stateDsk.get === 'function') {
			const s = stateDsk.get(name);
			if (s && (s.oldScene || s.scene))
				return s.oldScene || s.scene;
		}
		return '';
	}

	async _toggleDsk (rec, idx) {
		if (!this.dsk || !this._canControl())
			return;
		const key = rec.name || `DSK ${idx + 1}`;
		if (this._dskPending.has(key))
			return;
		const fresh = this._freshDsk(rec.name) || rec;
		let target = '';
		if (!fresh.scene) {
			target = this._dskTargetScene(fresh);
			if (!target) {
				this._toast(`No scene configured for ${key}`, 'error');
				return;
			}
		}
		this._dskPending.add(key);
		this._syncDskButtons();
		try {
			if (typeof this.dsk.toggle === 'function')
				await this.dsk.toggle(rec.name, target);
			else if (typeof this.dsk.setScene === 'function')
				await this.dsk.setScene(rec.name, fresh.scene ? '' : target);
			else
				throw new Error('Dsk instance has no toggle/setScene');
		} catch (e) {
			this._toast(`${key} failed: ${errorText(e)}`, 'error');
		} finally {
			this._dskPending.delete(key);
			if (this._mounted) {
				this._renderDsk();
				this._sync();
			}
		}
	}

	_teardown () {
		for (const unsub of this._unsubs) {
			try { unsub(); } catch {}
		}
		this._unsubs = [];
		if (this.el && this.el.parentNode)
			this.el.parentNode.removeChild(this.el);
		this.el = null;
		this.rootEl = null;
		this._els = {};
		this._busButtons = [];
		this._dskButtons = [];
		this._mounted = false;
		this._dskPending.clear();
		this._probing = false;
		this._dskProbeState = null;
		this._dskProbeError = null;
	}

	destroy () {
		this._teardown();
	}
}
