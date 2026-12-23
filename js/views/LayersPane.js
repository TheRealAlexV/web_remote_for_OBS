/**
 * LayersPane: scene item visibility list for the Remote view.
 *
 * Public API for L8:
 *   const layers = new LayersPane({ wrc, state });
 *   layers.mount(rootEl);
 *   layers.refresh();            // manual re-fetch
 *   layers.setConnected(bool);   // L8 connection wiring (optional)
 *   layers.destroy();
 *
 * Lists the current program scene's items (plus the preview scene when studio
 * mode is on) via GetSceneItemList and toggles them with SetSceneItemEnabled.
 * Keeps itself in sync from ObsState events (Program/Preview/Studio changes,
 * SceneItemEnableStateChanged, SceneItemCreated, SceneItemRemoved).
 *
 * normalizeSceneItems(response, scene) and applyItemEnabled(...) are pure and
 * Node-testable.
 */

const REFRESH_EVENTS = new Set([
	'CurrentProgramSceneChanged',
	'CurrentPreviewSceneChanged',
	'StudioModeStateChanged',
	'SceneItemCreated',
	'SceneItemRemoved',
]);

/**
 * Normalize a GetSceneItemList response into sorted plain item records.
 * Each record: { id, name, kind, enabled, index, isGroup, scene }.
 */
export function normalizeSceneItems (response, scene = '') {
	const raw = response && Array.isArray(response.sceneItems) ? response.sceneItems : [];
	const out = [];
	for (let i = 0; i < raw.length; i++) {
		const item = raw[i];
		if (!item || typeof item !== 'object')
			continue;
		if (item.sceneItemId === undefined || item.sceneItemId === null)
			continue;
		const index = Number.isFinite(Number(item.sceneItemIndex)) ? Number(item.sceneItemIndex) : i;
		out.push({
			id: item.sceneItemId,
			name: item.sourceName || item.inputName || `Item ${item.sceneItemId}`,
			kind: item.inputKind || null,
			enabled: item.sceneItemEnabled === undefined ? true : !!item.sceneItemEnabled,
			index,
			isGroup: !!item.isGroup,
			scene: scene || item.sceneName || '',
		});
	}
	out.sort((a, b) => a.index - b.index);
	return out;
}

/** Return a new items array with one matching scene/item's enabled flag changed. */
export function applyItemEnabled (items, sceneName, sceneItemId, enabled) {
	if (!Array.isArray(items))
		return [];
	return items.map((item) => {
		if (item.scene === sceneName && item.id === sceneItemId)
			return { ...item, enabled: !!enabled };
		return item;
	});
}

/** Pure target list: program, and preview when studio mode is on and different. */
export function sceneTargets (snapshot) {
	const snap = snapshot || {};
	const out = [];
	const program = snap.program || {};
	const preview = snap.preview || {};
	if (program.name)
		out.push({ role: 'program', name: program.name, uuid: program.uuid || null });
	if (snap.studioMode && preview.name && preview.name !== program.name)
		out.push({ role: 'preview', name: preview.name, uuid: preview.uuid || null });
	return out;
}

/**
 * Decide whether refresh() should talk to OBS.
 *
 * Connectivity is derived from whether the transport can actually be called,
 * not solely from the last connection flag: a stale/false `connected` flag
 * (e.g. missed bus event or wiring race) must not make the pane silently
 * no-op. An explicit setConnected(false) after a disconnect event still wins,
 * and a successful refresh response marks the pane connected again.
 */
export function refreshPlan ({ connected = false, explicitDisconnected = false, hasWrc = false } = {}) {
	if (explicitDisconnected)
		return { fetch: false, error: 'OBS not connected' };
	if (!hasWrc)
		return { fetch: false, error: connected ? null : 'OBS not connected' };
	return { fetch: true, error: null };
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

export default class LayersPane {
	constructor (deps = {}) {
		this.wrc = deps.wrc || null;
		this.state = deps.state || null;
		this.getScenes = typeof deps.getScenes === 'function' ? deps.getScenes : null;
		this.connected = deps.connected !== undefined ? !!deps.connected : true;
		// Only an explicit setConnected(false) blocks refresh(); see refreshPlan().
		this._disconnectedExplicit = false;

		this.rootEl = null;
		this.el = null;
		this._targets = [];
		this._items = [];
		this._errors = [];
		this._loading = false;
		this._gen = 0;
		this._pending = new Set();
		this._unsubs = [];
		this._mounted = false;
		this._onStateChange = (evt) => this._handleState(evt);
	}

	mount (rootEl) {
		if (!rootEl)
			throw new Error('LayersPane.mount: root element required');
		const doc = rootEl.ownerDocument || (typeof document !== 'undefined' ? document : null);
		if (!doc)
			throw new Error('LayersPane.mount: no document available');

		this._teardown();
		this.rootEl = rootEl;
		this._doc = doc;
		this.el = makeEl(doc, 'div', 'cb-layers');
		rootEl.appendChild(this.el);
		this._mounted = true;

		if (this.state && typeof this.state.on === 'function') {
			const unsub = this.state.on('change', this._onStateChange);
			if (typeof unsub === 'function')
				this._unsubs.push(unsub);
		}

		this._render();
		this.refresh();
		return this;
	}

	_currentTargets () {
		return sceneTargets(this.state || {});
	}

	_canControl () {
		return !!this.connected && !!this.wrc && typeof this.wrc.call === 'function';
	}

	async refresh () {
		const gen = ++this._gen;
		this._targets = this._currentTargets();
		this._errors = [];

		// Prefer real transport capability over the connection flag: if wrc.call
		// works, attempt the fetch and mark connected on success (refreshPlan).
		const plan = refreshPlan({
			connected: this.connected,
			explicitDisconnected: this._disconnectedExplicit,
			hasWrc: !!this.wrc && typeof this.wrc.call === 'function',
		});
		if (!plan.fetch) {
			this._items = [];
			this._loading = false;
			this._errors = plan.error ? [plan.error] : [];
			if (this._mounted)
				this._render();
			return;
		}
		if (this._targets.length === 0) {
			this._items = [];
			this._loading = false;
			if (this._mounted)
				this._render();
			return;
		}

		this._loading = true;
		if (this._mounted)
			this._render();

		const results = await Promise.all(this._targets.map(async (target) => {
			try {
				const res = await this.wrc.call('GetSceneItemList', { sceneName: target.name });
				const items = normalizeSceneItems(res, target.name)
					.map((item) => ({ ...item, role: target.role }));
				return { target, items, error: null };
			} catch (e) {
				return { target, items: [], error: `${target.name}: ${errorText(e)}` };
			}
		}));

		if (gen !== this._gen)
			return;
		this._items = results.flatMap((r) => r.items);
		this._errors = results.filter((r) => r.error).map((r) => r.error);
		this._loading = false;
		// A successful call is proof of a live connection; clear a stale false flag.
		if (!this.connected && results.some((r) => !r.error))
			this.connected = true;
		if (this._mounted)
			this._render();
	}

	_handleState (evt) {
		if (!this._mounted)
			return;
		const type = evt && evt.type;
		const data = (evt && evt.data) || {};
		if (!type)
			return;

		if (type === 'SceneItemEnableStateChanged') {
			const idx = this._items.findIndex((it) => it.scene === data.sceneName && it.id === data.sceneItemId);
			if (idx >= 0) {
				this._items = applyItemEnabled(this._items, data.sceneName, data.sceneItemId, data.sceneItemEnabled);
				this._render();
			} else if (this._canControl()) {
				this.refresh();
			}
			return;
		}
		if (REFRESH_EVENTS.has(type))
			this.refresh();
	}

	_itemKey (item) {
		return `${item.scene}\u0000${item.id}`;
	}

	async _toggleItem (item) {
		const key = this._itemKey(item);
		if (!this._canControl() || this._pending.has(key))
			return;
		this._pending.add(key);
		this._errors = [];
		this._render();
		const next = !item.enabled;
		try {
			await this.wrc.call('SetSceneItemEnabled', {
				sceneName: item.scene,
				sceneItemId: item.id,
				sceneItemEnabled: next,
			});
			this._items = applyItemEnabled(this._items, item.scene, item.id, next);
		} catch (e) {
			this._errors = [`Could not update '${item.name}': ${errorText(e)}`];
		} finally {
			this._pending.delete(key);
			if (this._mounted)
				this._render();
		}
	}

	setConnected (connected) {
		const next = !!connected;
		const wasExplicit = this._disconnectedExplicit;
		this._disconnectedExplicit = !next;
		if (next === this.connected && wasExplicit === this._disconnectedExplicit)
			return this;
		this.connected = next;
		if (!this._mounted)
			return this;
		if (next) {
			this.refresh();
		} else {
			this._gen += 1;
			this._items = [];
			this._targets = [];
			this._errors = [];
			this._loading = false;
			this._pending.clear();
			this._render();
		}
		return this;
	}

	_render () {
		if (!this.el || !this._doc)
			return;
		const doc = this._doc;
		const root = this.el;
		this.el.dataset.connected = this.connected ? 'true' : 'false';

		const parts = [];
		if (!this.connected) {
			parts.push(makeEl(doc, 'p', 'cb-layers__empty', 'No signal — OBS not connected'));
			root.replaceChildren(...parts);
			return;
		}
		if (!this._canControl()) {
			parts.push(makeEl(doc, 'p', 'cb-layers__empty', 'OBS not connected'));
			root.replaceChildren(...parts);
			return;
		}
		if (this._targets.length === 0) {
			if (this._loading)
				parts.push(makeEl(doc, 'p', 'cb-layers__empty', 'Loading layers…'));
			else
				parts.push(makeEl(doc, 'p', 'cb-layers__empty', 'No scene selected'));
			root.replaceChildren(...parts);
			return;
		}

		for (const target of this._targets) {
			const section = makeEl(doc, 'section', 'cb-layers__scene');
			section.dataset.role = target.role;
			const title = makeEl(doc, 'h3', 'cb-layers__scene-title');
			const badge = makeEl(doc, 'span', 'cb-layers__badge', target.role === 'preview' ? 'PREVIEW' : 'PROGRAM');
			badge.dataset.role = target.role;
			const name = makeEl(doc, 'span', 'cb-layers__scene-name', target.name);
			title.append(badge, name);
			section.appendChild(title);

			const list = this._items.filter((it) => it.scene === target.name && (!it.role || it.role === target.role));
			if (this._loading && list.length === 0) {
				section.appendChild(makeEl(doc, 'p', 'cb-layers__empty', 'Loading layers…'));
			} else if (list.length === 0) {
				section.appendChild(makeEl(doc, 'p', 'cb-layers__empty', 'No layers in this scene'));
			} else {
				const ul = makeEl(doc, 'ul', 'cb-layers__list');
				for (const item of list) {
					const li = makeEl(doc, 'li', 'cb-layers__item');
					li.dataset.itemId = String(item.id);
					li.dataset.enabled = item.enabled ? 'true' : 'false';
					const label = makeEl(doc, 'span', 'cb-layers__name', item.name);
					if (item.kind)
						label.title = item.kind;
					const key = this._itemKey(item);
					const pending = this._pending.has(key);
					const toggle = makeEl(doc, 'button', 'cb-layers__toggle', item.enabled ? 'ON' : 'OFF');
					toggle.type = 'button';
					toggle.setAttribute('role', 'switch');
					toggle.setAttribute('aria-checked', item.enabled ? 'true' : 'false');
					toggle.setAttribute('aria-label', `${item.enabled ? 'Hide' : 'Show'} ${item.name} in ${item.scene}`);
					toggle.dataset.state = item.enabled ? 'on' : 'off';
					toggle.dataset.pending = pending ? 'true' : 'false';
					toggle.setAttribute('aria-busy', pending ? 'true' : 'false');
					if (pending || !this._canControl())
						toggle.disabled = true;
					toggle.addEventListener('click', () => this._toggleItem(item));
					li.append(label, toggle);
					ul.appendChild(li);
				}
				section.appendChild(ul);
			}
			parts.push(section);
		}

		if (this._errors.length > 0) {
			const err = makeEl(doc, 'div', 'cb-layers__error', this._errors.join(' · '));
			err.setAttribute('role', 'status');
			parts.push(err);
		}
		root.replaceChildren(...parts);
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
		this._mounted = false;
		this._gen += 1;
		this._pending.clear();
	}

	destroy () {
		this._teardown();
	}
}
