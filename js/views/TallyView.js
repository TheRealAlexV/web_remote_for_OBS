/**
 * TallyView: full-screen phone tally page (?tally=NAME).
 *
 * Public API for L8:
 *   const tally = new TallyView({ state, name: 'Scene Name' });
 *   tally.mount(document.body);
 *   tally.setName('Other scene');   // or null/'' to show both bus scenes
 *   tally.setConnected(true/false); // disconnect always clears colours
 *   tally.destroy();
 *
 * The view renders a large PROGRAM (red) / PREVIEW (green) / PROGRAM+PREVIEW
 * state with an always-visible TEXT badge so state is never colour-only.
 * Disconnected renders neutral --cb-surface with "No signal" and never a
 * stale tally colour.
 *
 * classifyTally(target, snapshot, connected) is pure and Node-testable.
 */

const STATE_TEXT = {
	program: 'PROGRAM',
	preview: 'PREVIEW',
	both: 'PROGRAM + PREVIEW',
	idle: 'OFF AIR',
	nosignal: 'NO SIGNAL',
	multi: 'PROGRAM / PREVIEW',
};

/** Map a tally state name to its root class list. */
export function tallyClasses (state) {
	return ['cb-tally', `cb-tally--${state}`];
}

function asTarget (target) {
	if (target === null || target === undefined || target === '')
		return null;
	if (typeof target === 'string')
		return { name: target, uuid: null };
	if (typeof target === 'object') {
		const name = target.name || target.sceneName || target.scene || '';
		const uuid = target.uuid || target.sceneUuid || null;
		if (!name && !uuid)
			return null;
		return { name: String(name), uuid };
	}
	return null;
}

function asScene (scene) {
	if (!scene || typeof scene !== 'object')
		return { name: '', uuid: null };
	return {
		name: typeof scene.name === 'string' ? scene.name : (typeof scene.sceneName === 'string' ? scene.sceneName : ''),
		uuid: scene.uuid || scene.sceneUuid || null,
	};
}

function matchesScene (scene, target) {
	if (!scene || !target)
		return false;
	if (target.uuid && scene.uuid && target.uuid === scene.uuid)
		return true;
	if (target.name && scene.name && target.name === scene.name)
		return true;
	return false;
}

/**
 * Pure state classifier.
 * snapshot: { program: {name, uuid}, preview: {name, uuid}, studioMode }
 * target: scene name string or {name/sceneName/uuid}; null = both-bus mode
 * connected: bool (default true)
 *
 * Returns { state, badge, word, connection, classes, name, isProgram, isPreview }.
 * Active states:
 *   program  -> badge "PROGRAM", word "PROGRAM", red
 *   preview  -> badge "PREVIEW", word "PREVIEW", green
 *   both     -> badge "PROGRAM + PREVIEW", word "PROGRAM + PREVIEW"
 *   idle     -> no badge, word "OFF AIR", connection "Source 'NAME' not found"
 *   nosignal -> badge "NO SIGNAL", word "No signal", neutral, "Reconnecting…"
 *   multi    -> no target: program/preview panels handled separately
 */
export function classifyTally (target, snapshot, connected = true) {
	const t = asTarget(target);
	const snap = snapshot || {};
	const program = asScene(snap.program);
	const preview = asScene(snap.preview);
	const name = t ? t.name : '';

	if (connected === false) {
		return {
			state: 'nosignal',
			badge: STATE_TEXT.nosignal,
			word: 'No signal',
			connection: 'Reconnecting…',
			classes: tallyClasses('nosignal'),
			name,
			isProgram: false,
			isPreview: false,
		};
	}

	if (!t) {
		return {
			state: 'multi',
			badge: '',
			word: STATE_TEXT.multi,
			connection: 'Connected',
			classes: tallyClasses('multi'),
			name: '',
			isProgram: false,
			isPreview: false,
		};
	}

	const isProgram = matchesScene(program, t);
	const isPreview = matchesScene(preview, t);

	let state = 'idle';
	if (isProgram && isPreview)
		state = 'both';
	else if (isProgram)
		state = 'program';
	else if (isPreview)
		state = 'preview';

	if (state === 'idle') {
		return {
			state,
			badge: '',
			word: STATE_TEXT.idle,
			connection: t.name ? `Source '${t.name}' not found` : 'Connected',
			classes: tallyClasses(state),
			name,
			isProgram: false,
			isPreview: false,
		};
	}

	return {
		state,
		badge: STATE_TEXT[state],
		word: STATE_TEXT[state],
		connection: 'Connected',
		classes: tallyClasses(state),
		name,
		isProgram,
		isPreview,
	};
}

/** Classify one bus panel when the tally page shows both program and preview. */
export function classifyTallyPanel (which, snapshot, connected = true) {
	const snap = snapshot || {};
	const scene = asScene(which === 'preview' ? snap.preview : snap.program);
	const state = connected === false
		? 'nosignal'
		: (scene.name ? (which === 'preview' ? 'preview' : 'program') : 'idle');

	let badge = '';
	if (state === 'program')
		badge = STATE_TEXT.program;
	else if (state === 'preview')
		badge = STATE_TEXT.preview;
	else if (state === 'nosignal')
		badge = STATE_TEXT.nosignal;

	return {
		state,
		badge,
		word: state === 'idle' ? STATE_TEXT.idle : (scene.name || 'No signal'),
		classes: tallyClasses(state),
		sceneName: scene.name,
		which,
		connected: connected !== false,
	};
}

function makeEl (doc, tag, className, text) {
	const el = doc.createElement(tag);
	if (className)
		el.className = className;
	if (text !== undefined && text !== null)
		el.textContent = text;
	return el;
}

export default class TallyView {
	constructor (deps = {}) {
		this.state = deps.state || null;
		const initialName = deps.name !== undefined ? deps.name : deps.scene;
		this.name = initialName === undefined ? null : initialName;
		this.connected = deps.connected !== undefined ? !!deps.connected : true;
		this.rootEl = null;
		this.el = null;
		this._unsubs = [];
		this._wakeLock = null;
		this._onChange = () => this.render();
	}

	_targetName () {
		const t = asTarget(this.name);
		return t ? (t.name || t.uuid || '') : null;
	}

	mount (rootEl) {
		if (!rootEl)
			throw new Error('TallyView.mount: root element required');
		const doc = rootEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
		if (!doc)
			throw new Error('TallyView.mount: no document available');

		if (this.el && this.el.parentNode)
			this.el.parentNode.removeChild(this.el);
		for (const unsub of this._unsubs)
			unsub();
		this._unsubs = [];

		this.rootEl = rootEl;
		this.el = makeEl(doc, 'div', 'cb-tally');
		this.el.setAttribute('role', 'status');
		this.el.setAttribute('aria-live', 'polite');
		rootEl.appendChild(this.el);

		if (this.state && typeof this.state.on === 'function') {
			const unsub = this.state.on('change', this._onChange);
			if (typeof unsub === 'function')
				this._unsubs.push(unsub);
		}

		this._requestWakeLock();
		this.render();
		return this;
	}

	setName (name) {
		this.name = name === undefined ? null : name;
		this.render();
		return this;
	}

	setConnected (connected) {
		this.connected = !!connected;
		this.render();
		return this;
	}

	_requestWakeLock () {
		if (this._wakeLock)
			return;
		if (typeof navigator === 'undefined' || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function')
			return;
		try {
			const request = navigator.wakeLock.request('screen');
			if (request && typeof request.then === 'function') {
				request.then((lock) => {
					if (this.el)
						this._wakeLock = lock;
					else if (lock && typeof lock.release === 'function')
						lock.release().catch(() => {});
				}).catch(() => {});
			}
		} catch {}
	}

	_releaseWakeLock () {
		if (!this._wakeLock)
			return;
		const lock = this._wakeLock;
		this._wakeLock = null;
		try {
			if (typeof lock.release === 'function') {
				const result = lock.release();
				if (result && typeof result.catch === 'function')
					result.catch(() => {});
			}
		} catch {}
	}

	render () {
		if (!this.el)
			return;
		const doc = this.el.ownerDocument;
		const targetName = this._targetName();
		const connected = this.connected;

		if (targetName) {
			const info = classifyTally(targetName, this.state, connected);
			this.el.className = info.classes.join(' ');
			this.el.dataset.state = info.state;
			this.el.dataset.connected = connected ? 'true' : 'false';

			const panel = makeEl(doc, 'div', 'cb-tally__panel');
			panel.dataset.state = info.state;
			if (info.badge) {
				const badge = makeEl(doc, 'div', 'cb-tally__badge', info.badge);
				badge.setAttribute('aria-hidden', 'true');
				panel.appendChild(badge);
			}
			panel.appendChild(makeEl(doc, 'div', 'cb-tally__name', info.name));
			panel.appendChild(makeEl(doc, 'div', 'cb-tally__word', info.word));

			const conn = makeEl(doc, 'div', 'cb-tally__conn', info.connection);
			this.el.replaceChildren(panel, conn);
			return;
		}

		// No target: show program and preview panels. Never stale colour when down.
		const rootState = connected ? 'multi' : 'nosignal';
		this.el.className = tallyClasses(rootState).join(' ');
		this.el.dataset.state = rootState;
		this.el.dataset.connected = connected ? 'true' : 'false';

		const panels = makeEl(doc, 'div', 'cb-tally__panels');
		for (const which of ['program', 'preview']) {
			const panelInfo = classifyTallyPanel(which, this.state, connected);
			const panel = makeEl(doc, 'div', 'cb-tally__panel');
			panel.dataset.state = panelInfo.state;
			panel.dataset.role = which;
			if (panelInfo.badge) {
				const badge = makeEl(doc, 'div', 'cb-tally__badge', panelInfo.badge);
				badge.setAttribute('aria-hidden', 'true');
				panel.appendChild(badge);
			}
			panel.appendChild(makeEl(doc, 'div', 'cb-tally__name', panelInfo.sceneName || panelInfo.word));
			if (panelInfo.sceneName)
				panel.appendChild(makeEl(doc, 'div', 'cb-tally__word', panelInfo.word));
			panels.appendChild(panel);
		}

		const connection = connected ? 'Connected' : 'Reconnecting…';
		const conn = makeEl(doc, 'div', 'cb-tally__conn', connection);
		this.el.replaceChildren(panels, conn);
	}

	destroy () {
		for (const unsub of this._unsubs) {
			try { unsub(); } catch {}
		}
		this._unsubs = [];
		this._releaseWakeLock();
		if (this.el && this.el.parentNode)
			this.el.parentNode.removeChild(this.el);
		this.el = null;
		this.rootEl = null;
	}
}
