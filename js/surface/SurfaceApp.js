/**
 * SurfaceApp — the single integration entry point for CtrlBox Surface mode.
 *
 * Construct: const app = new SurfaceApp(deps); app.mount(containerEl);
 * Methods:   mount(rootEl), destroy(), setEditing(bool), setLocked(bool),
 *            refresh(), select(tileId), setPage(pageId)
 * Read-only: editing, locked, selectedId, page, history, meterDemand
 *
 * deps (all optional except store/registry/feedback in production):
 *   store       SurfaceStore instance (required; owns doc + persistence)
 *   registry    ActionRegistry instance (required; actions + describe())
 *   feedback    FeedbackHub instance (optional; bindings drive tile states)
 *   settings    Settings / plain object read by ActionRegistry (lock, endpoints,
 *               vars, screenshotDir, token, origin). deps.settings.lock locks
 *               tiles; setLocked(true) overrides it via a Proxy.
 *   bus         optional Bus; SurfaceApp does not require it (no events emitted
 *               unless L8 wires its own; refresh() is the explicit update hook)
 *   toast       optional function(message, level, opts?) for toasts. opts.action
 *               = {label, onAction} is passed for the Delete undo toast. When
 *               toast is omitted SurfaceApp renders its own .cb-toasts region.
 *   wrc         OBS WebRemote connection (actions + feedback read it)
 *   state       ObsState-like object for OBS feedback reads / action ctx
 *   vars, fetch, now, setTimeout, clearTimeout, sleep, origin  injectables
 *   endpoints   optional endpoint list override (else settings.endpoints)
 *   getScenes   optional () => array of OBS scenes (dashboard page labels)
 *   getInputs   optional () => array of OBS inputs (dashboard page labels)
 *   localStorage, document  injectable storage/DOM (tests; browser defaults)
 *   wantMeters  OBS meter demand: called as wantMeters(bool) on change (also
 *               accepted as an object with .set(bool)). True when the active
 *               page has a meter/fader/knob or an input.level / input.volume
 *               binding. SurfaceApp keeps `meterDemand` current.
 *   isMobile    optional () => bool override for the <600px layout switch
 *   dialogHost  optional element that receives PageBar modal dialogs
 *   history     optional pre-built History (defaults to a new History wired to
 *               store.doc + store.save() and re-render)
 *
 * Tile DOM contract: .cb-tile[data-state=idle|on|armed|holding|success|error|
 * disabled|locked], [data-selected], [data-editing]; run actions only when not
 * editing and not locked. Per-action ctx passed to ActionRegistry:
 *   { wrc, settings, endpoints, toast, flash(tileId, ok), setArmed(tileId, bool),
 *     tile, state, vars, fetch, now, setTimeout, clearTimeout, sleep, origin,
 *     holdMs?, pressStartedAt? }
 */
import { cellFromPoint, collides, firstFreeSlot, inBounds } from './Grid.js';
import { History } from './History.js';
import { TILE_TYPES } from './schema.js';
import SurfaceView, { isMobileWidth } from './SurfaceView.js';
import GridInteractions from './GridInteractions.js';
import Palette, { createTileOverrides, paletteItem } from './Palette.js';
import Inspector from './Inspector.js';
import PageBar from './PageBar.js';
import { deriveTile, bindingIsNumeric, whenMatches } from './tiles/base.js';
import { sortTilesRowMajor, tileIndexForKey } from '../input/StreamDeck.js';
import MonitorPoller from '../obs/Monitors.js';
import { MonitorPool, resolveMonitorSource } from './tiles/MonitorTile.js';

// Action-side aliases only: old action names that map to a different catalog
// action. Do not alias names that are themselves real OBS actions
// (record.toggle, scene.program, ...).
export const ACTION_ALIASES = {
	'audio.volume': 'input.volume',
	'audio.level' : 'input.level',
};

// Feedback-side aliases: L5 seed/import names -> real feedback catalog types.
export const BINDING_ALIASES = {
	'audio.volume'  : 'input.volume',
	'audio.level'   : 'input.level',
	'scene.program' : 'scene.isProgram',
	'scene.preview' : 'scene.isPreview',
	'record.toggle' : 'record.active',
	'stream.toggle' : 'stream.active',
	'vcam.toggle'   : 'vcam.active',
};

export const LEGACY_PSEUDO_BINDINGS = new Set([
	'scene.program', 'scene.preview', 'switcher.tbar', 'record.toggle', 'stream.toggle', 'vcam.toggle',
]);

/** Normalise one tile feedback binding (handles L5 legacy alias names). */
export function normalizeBinding (tile, binding) {
	if (!binding || typeof binding !== 'object' || typeof binding.type !== 'string' || !binding.type)
		return null;

	let adapter = binding.adapter || 'obs';
	let type = binding.type;
	let params = binding.params && typeof binding.params === 'object' ? { ...binding.params } : {};
	const bind = tile && tile.value && typeof tile.value.bind === 'string' ? tile.value.bind : '';

	if (adapter === 'obs' && BINDING_ALIASES[type]) {
		const alias = type;
		type = BINDING_ALIASES[alias];

		if (alias === 'audio.volume' || alias === 'audio.level') {
			if (!params.input && !params.inputName && !params.inputUuid) {
				if (!bind || LEGACY_PSEUDO_BINDINGS.has(bind)) return null;
				params.input = bind;
			}
			if (alias === 'audio.volume' && !params.unit)
				params.unit = 'db';
		} else if (alias === 'scene.program' || alias === 'scene.preview') {
			if (!params.scene && !params.sceneName && !params.sceneUuid) {
				if (!bind || LEGACY_PSEUDO_BINDINGS.has(bind)) return null;
				params.scene = bind;
			}
		} else if (alias === 'record.toggle' || alias === 'stream.toggle' || alias === 'vcam.toggle') {
			// legacy pseudo bindings carry no parameters; nothing to subscribe to
			if (Object.keys(params).length === 0) return null;
		}
	}

	if (adapter === 'http' && type !== 'poll')
		return null;

	const out = { ...binding, adapter, type, params };

	if (out.everyMs !== undefined && out.everyMs !== null && out.everyMs !== '') {
		const n = Number(out.everyMs);
		if (Number.isFinite(n) && n > 0) out.everyMs = n;
		else delete out.everyMs;
	} else {
		delete out.everyMs;
	}

	if (!out.when || out.when === 'truthy') delete out.when;
	if (out.when === 'equals' && out.equals === undefined) out.equals = '';
	if (!out.apply || out.apply === 'state') delete out.apply;

	return out;
}

/** All bindings for a tile, synthesised from value.bind when feedback is empty. */
export function bindingsForTile (tile) {
	if (!tile || typeof tile !== 'object')
		return [];

	const out = [];

	for (const binding of Array.isArray(tile.feedback) ? tile.feedback : []) {
		const norm = normalizeBinding(tile, binding);
		if (norm) out.push(norm);
	}

	if (out.length === 0 && tile.value && typeof tile.value.bind === 'string' && tile.value.bind) {
		const bind = tile.value.bind;

		if (bind === 'record.toggle')
			out.push({ adapter: 'obs', type: 'record.active', params: {} });
		else if (bind === 'stream.toggle')
			out.push({ adapter: 'obs', type: 'stream.active', params: {} });
		else if (bind === 'vcam.toggle')
			out.push({ adapter: 'obs', type: 'vcam.active', params: {} });
		else if (!LEGACY_PSEUDO_BINDINGS.has(bind) && (tile.type === 'meter' || tile.type === 'fader' || tile.type === 'knob' || /input|audio/i.test(bind))) {
			if (tile.type === 'meter' || tile.type === 'fader' || tile.type === 'knob') {
				out.push({
					adapter: 'obs',
					type   : tile.type === 'meter' ? 'input.level' : 'input.volume',
					params : tile.type === 'meter' ? { input: bind } : { input: bind, unit: 'db' },
				});
			}
		}
	}

	return out;
}

/** Normalise an action descriptor before registry.run (aliases + bind fallback). */
export function normalizeAction (action, tile) {
	if (!action || typeof action !== 'object' || typeof action.type !== 'string' || !action.type)
		return null;

	let adapter = action.adapter || 'obs';
	let type = ACTION_ALIASES[action.type] || action.type;
	const params = action.params && typeof action.params === 'object' ? { ...action.params } : {};

	if (adapter === 'obs' && type === 'input.volume') {
		const bind = tile && tile.value && typeof tile.value.bind === 'string' ? tile.value.bind : '';
		if (!params.input && !params.inputName && !params.inputUuid && bind)
			params.input = bind;
	}

	return { ...action, adapter, type, params };
}

/** Build the write action for a fader/knob value change from tile.value.write. */
export function buildWriteAction (tile, value) {
	const write = tile && tile.value && tile.value.write;

	if (!write || typeof write !== 'object' || typeof write.type !== 'string')
		return null;

	const adapter = write.adapter || 'obs';
	const type = ACTION_ALIASES[write.type] || write.type;
	const params = write.params && typeof write.params === 'object' ? { ...write.params } : {};
	const bind = tile.value && typeof tile.value.bind === 'string' ? tile.value.bind : '';

	if (adapter === 'obs' && type === 'input.volume') {
		if (!params.input && !params.inputName && !params.inputUuid && bind)
			params.input = bind;
		params.volume = Number(value);
		if (!params.unit)
			params.unit = 'db';
	} else if (params.value === undefined) {
		params.value = Number(value);
	}

	return { ...write, adapter, type, params };
}

export function tileNeedsMeters (tile) {
	if (!tile || typeof tile !== 'object')
		return false;
	if (tile.type === 'meter' || tile.type === 'fader' || tile.type === 'knob')
		return true;
	const bindings = bindingsForTile(tile);
	return bindings.some((b) => /(^|\.)(level|volume)$/i.test(b.type) || b.adapter === 'obs' && /level|volume/i.test(b.type));
}

export function pageNeedsMeters (page) {
	return !!(page && (page.tiles || []).some(tileNeedsMeters));
}

/**
 * Pure: compute where a palette item lands on a page. Returns
 * { cell: {x,y,w,h}|null, ok, usedFallback }.
 * A valid drop cell under the pointer is used; invalid/outside drops fall back
 * to Grid.firstFreeSlot; null when nothing fits.
 */
export function computePaletteDrop (page, item, clientX, clientY, rect) {
	if (!page || !page.grid)
		return { cell: null, ok: false, usedFallback: false };

	const type = item && item.type ? item.type : 'button';
	const meta = TILE_TYPES[type] || { defaultSize: { w: 2, h: 1 } };
	const cols = Math.max(1, Math.floor(Number(page.grid.cols) || 12));
	const w = Math.max(1, Math.min(cols, Math.floor(Number(meta.defaultSize.w) || 1)));
	const h = Math.max(1, Math.floor(Number(meta.defaultSize.h) || 1));
	const tiles = Array.isArray(page.tiles) ? page.tiles : [];

	if (rect && Number.isFinite(Number(clientX)) && Number.isFinite(Number(clientY))) {
		const cell = cellFromPoint({ x: Number(clientX), y: Number(clientY) }, page.grid, rect);
		if (cell) {
			const cand = { x: cell.x, y: cell.y, w, h };
			if (inBounds(cand, page.grid) && !collides(tiles, cand, page.grid))
				return { cell: cand, ok: true, usedFallback: false };
		}
	}

	const slot = firstFreeSlot(tiles, page.grid, { w, h });
	if (!slot)
		return { cell: null, ok: false, usedFallback: true };

	return { cell: { x: slot.x, y: slot.y, w, h }, ok: false, usedFallback: true };
}

export class SurfaceApp {
	constructor (deps = {}) {
		this.deps = { ...deps };
		if (!this.deps.store) throw new Error('SurfaceApp needs deps.store (SurfaceStore)');
		if (!this.deps.registry) throw new Error('SurfaceApp needs deps.registry (ActionRegistry)');

		this.store = this.deps.store;
		this.registry = this.deps.registry;
		this.feedback = this.deps.feedback;
		this.midi = this.deps.midi || null;
		this.rootEl = null;
		this._editing = false;
		this._explicitLock = false;
		this._selectedId = null;
		this._activeSheet = null;
		this._presses = new Map();
		this._recentPressEnd = new Map();
		this._actionStates = new Map();
		this._actionTimers = new Map();
		this._feedbackValues = new Map();
		this._bindingSignatures = new Map();
		this._bindings = new Map();
		this._unsubs = [];
		this._toggleLocal = new Map();
		this._lastMeterDemand = null;
		this.meterDemand = false;
		this._destroyed = false;

		// Live monitor tile lifecycle: one poller per visible monitor tile, only
		// while mounted, in Surface mode and in RUN phase (not editing).
		this.monitors = new MonitorPool({
			createPoller: (opts) => {
				if (typeof this.deps.monitorFactory === 'function')
					return this.deps.monitorFactory(opts);
				if (!this.deps.wrc)
					throw new Error('Monitor factory unavailable');
				return new MonitorPoller(this.deps.wrc, opts);
			},
			getFps: () => {
				const m = this.deps.settings && this.deps.settings.monitor;
				return m ? m.fps : 8;
			},
			getWidth: () => {
				const m = this.deps.settings && this.deps.settings.monitor;
				return m ? m.width : 320;
			},
			getSource: (tile) => resolveMonitorSource(tile, this.deps.state || {}),
		});
		this._monitorUnsub = null;
		if (this.deps.state && typeof this.deps.state.on === 'function') {
			try {
				const off = this.deps.state.on('change', () => this.syncMonitors());
				if (typeof off === 'function') this._monitorUnsub = off;
			} catch { /* monitor source updates stay best-effort */ }
		}

		this.history = this.deps.history || new History(
			() => this.store.doc,
			(state) => this._installHistoryState(state),
		);

		this.view = new SurfaceView({
			tileCtx       : this._makeTileCtx(),
			editing       : false,
			selectedId    : null,
			isMobile      : () => this._isMobileViewport(),
		});

		this.interactions = new GridInteractions({
			getStore      : () => this.store,
			getHistory    : () => this.history,
			getPage       : () => this._currentPage(),
			getPageId     : () => this._currentPage() && this._currentPage().id,
			getSelected   : () => this._selectedId,
			select        : (id, ev) => this._select(id, ev),
			onChanged     : () => this._renderAll(),
			announce      : (text) => this._announce(text),
			toast         : (msg, level) => this._toast(msg, level),
			offerUndo     : () => this._offerUndo(),
			isEditing     : () => this._editing,
			isLocked      : () => this._isLocked(),
			isMobile      : () => this._isMobileViewport(),
			showGhost     : (cell, opts) => this.view.showGhost(cell, opts),
			hideGhost     : () => this.view.hideGhost(),
			setSourceDim  : (id, dim) => this.view.setSourceDim(id, dim),
			tileIds       : () => this.view.tileIds(),
			focusTile     : (id) => this.view.focusTile(id),
			openInspector : () => this._openInspector(),
		});

		this.pageBar = new PageBar({
			store        : this.store,
			...this._pageBarDeps(),
		});

		this.palette = new Palette({
			onAdd        : (item) => this._paletteAdd(item),
			onDropAt     : (item, x, y) => this._paletteDropAt(item, x, y),
			onDragPreview: (item, x, y) => this._palettePreview(item, x, y),
		});

		this.inspector = new Inspector({
			registry     : this.registry,
			onPatch      : (tileId, patch) => this._patchTile(tileId, patch),
			onDelete     : (tileId) => this._deleteTile(tileId),
			onDuplicate  : (tileId) => this._duplicateTile(tileId),
			onTest       : (tile) => this._testTile(tile),
			onMoveOrder  : (dir) => this.interactions.moveOrder(dir),
			canMoveEarlier: (tile) => this._canMoveOrder(tile, -1),
			canMoveLater : (tile) => this._canMoveOrder(tile, 1),
			midiState    : () => this.midiState(),
			onMidiLearn  : (tileId) => this.learnMidi(tileId),
			onMidiCancel : () => this.cancelMidiLearn(),
			onMidiClear  : (tileId) => this.clearMidi(tileId),
		});
	}

	_pageBarDeps () {
		return {
			getHistory   : () => this.history,
			editing      : this._editing,
			onPageChange : (pageId) => this._onPageChange(pageId),
			onChange     : () => this._renderAll(),
			onUndo       : () => this._undo(),
			onRedo       : () => this._redo(),
			toast        : (msg, level) => this._toast(msg, level),
			getScenes    : this.deps.getScenes,
			getInputs    : this.deps.getInputs,
			wrc          : this.deps.wrc,
			localStorage : this.deps.localStorage,
			dialogHost   : this.deps.dialogHost,
		};
	}

	_makeTileCtx () {
		return {
			document      : this.deps.document,
			isEditing     : () => this._editing,
			isLocked      : () => this._isLocked(),
			getDerived    : (tile) => this._derived(tile),
			activate      : (tile, ev) => this._onTileActivate(tile, ev),
			pressStart    : (tile, ev) => this._onPressStart(tile, ev),
			pressEnd      : (tile, ev, cancelled) => this._onPressEnd(tile, ev, cancelled),
			commitValue   : (tile, value) => this._commitValue(tile, value),
			tbarCommit    : (tile, position, release) => this._tbarCommit(tile, position, release),
			runPhase      : (tile, phase) => this._runPhase(tile, phase),
			monitors      : this.monitors,
		};
	}

	// --- mounting / chrome ----------------------------------------------------

	mount (rootEl) {
		if (!rootEl) throw new Error('SurfaceApp.mount needs a container element');
		if (this.rootEl) this.destroy();
		this.rootEl = rootEl;
		const doc = rootEl.ownerDocument;
		this._doc = doc;

		rootEl.classList.add('cb-surface-root');
		rootEl.dataset.mode = 'run';
		rootEl.textContent = '';

		this.navEl = doc.createElement('nav');
		this.navEl.className = 'cb-pagebar';
		rootEl.appendChild(this.navEl);

		this.bodyEl = doc.createElement('div');
		this.bodyEl.className = 'cb-surface-body';
		rootEl.appendChild(this.bodyEl);

		this.dialogHost = this.deps.dialogHost || doc.body || rootEl;

		// palette sheet
		this.paletteEl = doc.createElement('aside');
		this.paletteEl.className = 'cb-palette cb-sheet';
		this.paletteEl.hidden = true;
		this.paletteEl.dataset.open = 'false';
		this.paletteEl.setAttribute('aria-label', 'Tile palette');
		this.paletteClose = doc.createElement('button');
		this.paletteClose.type = 'button';
		this.paletteClose.className = 'cb-sheet__close cb-btn cb-btn--small';
		this.paletteClose.textContent = 'Close';
		this.paletteClose.addEventListener('click', () => this._closeSheets());
		this.paletteEl.appendChild(this.paletteClose);
		this.paletteMount = doc.createElement('div');
		this.paletteMount.className = 'cb-palette__mount';
		this.paletteEl.appendChild(this.paletteMount);
		this.bodyEl.appendChild(this.paletteEl);

		// canvas
		this.canvasHost = doc.createElement('div');
		this.canvasHost.className = 'cb-canvas-host';
		this.bodyEl.appendChild(this.canvasHost);

		this.mobileBar = doc.createElement('div');
		this.mobileBar.className = 'cb-mobile-bar';
		this.mobileBar.hidden = true;
		const paletteBtn = doc.createElement('button');
		paletteBtn.type = 'button';
		paletteBtn.className = 'cb-btn cb-mobile-bar__palette';
		paletteBtn.textContent = 'Palette';
		paletteBtn.addEventListener('click', () => this._openSheet('palette'));
		const inspectorBtn = doc.createElement('button');
		inspectorBtn.type = 'button';
		inspectorBtn.className = 'cb-btn cb-mobile-bar__inspector';
		inspectorBtn.textContent = 'Inspector';
		inspectorBtn.addEventListener('click', () => this._openSheet('inspector'));
		this.mobileBar.appendChild(paletteBtn);
		this.mobileBar.appendChild(inspectorBtn);
		this.canvasHost.appendChild(this.mobileBar);

		// inspector sheet
		this.inspectorEl = doc.createElement('aside');
		this.inspectorEl.className = 'cb-inspector cb-sheet';
		this.inspectorEl.hidden = true;
		this.inspectorEl.dataset.open = 'false';
		this.inspectorClose = doc.createElement('button');
		this.inspectorClose.type = 'button';
		this.inspectorClose.className = 'cb-sheet__close cb-btn cb-btn--small';
		this.inspectorClose.textContent = 'Close';
		this.inspectorClose.addEventListener('click', () => this._closeSheets());
		this.inspectorEl.appendChild(this.inspectorClose);
		this.inspectorMount = doc.createElement('div');
		this.inspectorMount.className = 'cb-inspector__mount';
		this.inspectorEl.appendChild(this.inspectorMount);
		this.bodyEl.appendChild(this.inspectorEl);

		// scrim (a button so keyboard users can dismiss the sheets)
		this.scrimEl = doc.createElement('button');
		this.scrimEl.type = 'button';
		this.scrimEl.className = 'cb-sheet-scrim';
		this.scrimEl.textContent = 'Close sheets';
		this.scrimEl.hidden = true;
		this.scrimEl.addEventListener('click', () => this._closeSheets());
		this.bodyEl.appendChild(this.scrimEl);

		// live region + toasts
		this.liveEl = doc.createElement('div');
		this.liveEl.className = 'cb-live';
		this.liveEl.setAttribute('role', 'status');
		this.liveEl.setAttribute('aria-live', 'polite');
		rootEl.appendChild(this.liveEl);

		this.toastsEl = doc.createElement('div');
		this.toastsEl.className = 'cb-toasts';
		this.toastsEl.setAttribute('role', 'status');
		this.toastsEl.setAttribute('aria-live', 'polite');
		rootEl.appendChild(this.toastsEl);

		this.pageBar.mount(this.navEl);
		this.palette.mount(this.paletteMount);
		this.inspector.mount(this.inspectorMount);
		this.view.mount(this.canvasHost);
		this.interactions.setSurface(this.view.surfaceEl);
		this.palette.bindCanvas(this.canvasHost);

		this._renderAll();
		return this;
	}

	_syncEditingChrome () {
		if (!this.rootEl) return;
		const edit = this._editing;
		this.rootEl.dataset.mode = edit ? 'edit' : 'run';
		this.paletteEl.hidden = !edit;
		this.inspectorEl.hidden = !edit;
		this.mobileBar.hidden = !edit;
		if (!edit) this._closeSheets();
		if (edit) {
			this.inspector.setLocked(this._isLocked());
			const tile = this._selectedTile();
			if (tile) this.inspector.setTile(tile);
			else this.inspector.clear();
		} else {
			this.inspector.clear();
		}
	}

	_openSheet (which) {
		if (!this._editing || !this.rootEl) return;
		this._activeSheet = which;
		this.paletteEl.dataset.open = which === 'palette' ? 'true' : 'false';
		this.inspectorEl.dataset.open = which === 'inspector' ? 'true' : 'false';
		this.scrimEl.hidden = !which;
		this.rootEl.dataset.sheet = which || '';
	}

	_closeSheets () {
		this._activeSheet = null;
		if (this.paletteEl) this.paletteEl.dataset.open = 'false';
		if (this.inspectorEl) this.inspectorEl.dataset.open = 'false';
		if (this.scrimEl) this.scrimEl.hidden = true;
		if (this.rootEl) delete this.rootEl.dataset.sheet;
	}

	// --- public controls ------------------------------------------------------

	get editing () { return this._editing; }
	get locked () { return this._isLocked(); }
	get selectedId () { return this._selectedId; }
	get page () { return this._currentPage(); }

	_isLocked () {
		if (this._explicitLock) return true;
		const settings = this.deps.settings;
		if (settings && typeof settings === 'object' && settings.lock) return true;
		if (typeof this.deps.isLocked === 'function') { try { return !!this.deps.isLocked(); } catch { return false; } }
		return false;
	}

	setEditing (editing) {
		const want = !!editing;
		if (want && this._isLocked()) {
			this._toast('Locked — unlock first', 'error');
			return false;
		}
		if (this._editing === want) {
			if (this.rootEl) this._syncEditingChrome();
			return true;
		}
		this._editing = want;
		if (!want && this._selectedId) this._selectedId = null;
		this._syncEditingChrome();
		this.view.setEditing(want);
		this.view.setSelected(this._selectedId);
		this.pageBar.setEditing(want);
		this._renderAll();
		return true;
	}

	setLocked (locked) {
		this._explicitLock = !!locked;
		if (this._explicitLock && this._editing) {
			this._editing = false;
			this._selectedId = null;
		}
		this._renderAll();
		return true;
	}

	refresh () {
		this._renderAll();
		return this;
	}

	_monitorMode () {
		if (typeof this.deps.getMode === 'function') {
			try { return this.deps.getMode(); } catch { return 'surface'; }
		}
		return 'surface';
	}

	/**
	 * Re-evaluate monitor pollers: live only while mounted in Surface mode and
	 * not editing. Also re-resolves program/preview bindings and settings changes.
	 */
	syncMonitors () {
		if (this._destroyed) {
			this.monitors.destroy();
			return false;
		}
		const active = !!this.rootEl && !this._editing && this._monitorMode() === 'surface';
		this.monitors.setActive(active);
		return active;
	}

	setPage (pageId) {
		if (this.store.setActivePage(pageId))
			this._onPageChange(pageId);
		return this;
	}

	select (tileId) {
		this._select(tileId);
		return this;
	}

	// --- page / rendering -----------------------------------------------------

	_currentPage () {
		return this.store.activePage ? this.store.activePage() : (this.store.doc && this.store.doc.profiles && this.store.doc.profiles[0] && this.store.doc.profiles[0].pages && this.store.doc.profiles[0].pages[0]) || null;
	}

	_selectedTile () {
		const page = this._currentPage();
		if (!page || !this._selectedId) return null;
		return (page.tiles || []).find((t) => t.id === this._selectedId) || null;
	}

	_isMobileViewport () {
		if (typeof this.deps.isMobile === 'function') {
			try { return !!this.deps.isMobile(); } catch { return false; }
		}
		if (typeof window === 'undefined') return false;
		if (typeof window.matchMedia === 'function')
			return window.matchMedia('(max-width: 599px)').matches;
		return isMobileWidth(window.innerWidth);
	}

	_installHistoryState (state) {
		try {
			this.store.doc = typeof structuredClone === 'function' ? structuredClone(state) : JSON.parse(JSON.stringify(state));
			if (typeof this.store.save === 'function') this.store.save();
		} catch { /* keep current doc if cloning fails */ }
		this._actionStates.clear();
		this._syncEditingChrome();
		this._renderAll();
	}

	_onPageChange (pageId) {
		if (pageId && this.store.setActivePage && this.store.activePage() && this.store.activePage().id !== pageId)
			this.store.setActivePage(pageId);
		this._selectedId = null;
		this._closeSheets();
		this._renderAll();
	}

	_syncFeedback (page) {
		for (const off of this._unsubs) {
			try { if (typeof off === 'function') off(); } catch { /* noop */ }
		}
		this._unsubs = [];
		this._bindings = new Map();

		const nextSignatures = new Map();

		for (const tile of (page && page.tiles) || []) {
			const bindings = bindingsForTile(tile);
			const signature = JSON.stringify(bindings);
			nextSignatures.set(tile.id, signature);
			this._bindings.set(tile.id, bindings);

			if (this._bindingSignatures.get(tile.id) !== signature) {
				this._feedbackValues.set(tile.id, new Map());
				this._bindingSignatures.set(tile.id, signature);
			}

			const values = this._feedbackValues.get(tile.id) || new Map();

			if (this.feedback && typeof this.feedback.subscribe === 'function') {
				bindings.forEach((binding, index) => {
					try {
						const off = this.feedback.subscribe(binding, (value) => {
							const map = this._feedbackValues.get(tile.id);
							if (!map) return;
							if (map.get(index) === value) return;
							map.set(index, value);
							this._updateTileState(tile.id);
						});
						if (typeof off === 'function') this._unsubs.push(off);
					} catch { /* invalid binding: tile stays idle, Inspector shows the config */ }
				});
			}
		}

		for (const id of Array.from(this._bindingSignatures.keys())) {
			if (!nextSignatures.has(id)) {
				this._bindingSignatures.delete(id);
				this._feedbackValues.delete(id);
			}
		}
	}

	_syncMeterDemand (page) {
		const need = pageNeedsMeters(page);
		this.meterDemand = need;
		if (need === this._lastMeterDemand) return;
		this._lastMeterDemand = need;
		const wm = this.deps.wantMeters;
		try {
			if (typeof wm === 'function') wm(need);
			else if (wm && typeof wm.set === 'function') wm.set(need);
		} catch { /* caller-owned */ }
	}

	_renderAll () {
		if (!this.rootEl || this._destroyed) return;
		const page = this._currentPage();

		if (this._selectedId && !(page && (page.tiles || []).some((t) => t.id === this._selectedId)))
			this._selectedId = null;

		this._syncFeedback(page);
		this._syncMeterDemand(page);

		// Stop pollers while the old page's tiles are torn down; tiles created
		// below attach idle and syncMonitors() starts them once after render.
		this.monitors.setActive(false);
		this.view.setEditing(this._editing);
		this.view.setSelected(this._selectedId);
		this.view.render(page || { name: '', grid: {}, tiles: [] });
		this.view.setEditing(this._editing);
		this.view.setSelected(this._selectedId);

		this._syncEditingChrome();
		this.pageBar.setEditing(this._editing);
		if (this._editing) this.pageBar.render();
		this.syncMonitors();
	}

	_entriesFor (tile) {
		const bindings = this._bindings.get(tile.id) || bindingsForTile(tile);
		const values = this._feedbackValues.get(tile.id) || new Map();
		return bindings.map((binding, index) => ({ binding, value: values.get(index) }));
	}

	_hasStateFeedback (tile) {
		const bindings = this._bindings.get(tile.id) || bindingsForTile(tile);
		return bindings.some((binding) => !bindingIsNumeric(binding) && binding.apply !== 'value' && binding.apply !== 'text');
	}

	_derived (tile) {
		if (!tile) return { state: 'idle', on: false, tallyState: 'off', badge: '' };
		const entries = this._entriesFor(tile);
		const action = this._actionStates.get(tile.id) || 'idle';
		const derived = deriveTile(tile, entries, {
			action,
			locked : this._isLocked(),
			disabled: !!tile.inert,
		});

		if (tile.type === 'toggle' && this._toggleLocal.has(tile.id) && !this._hasStateFeedback(tile)) {
			const localOn = !!this._toggleLocal.get(tile.id);
			derived.on = localOn;
			derived.active = localOn;
			if (derived.state !== 'locked' && derived.state !== 'disabled' && (!action || action === 'idle'))
				derived.state = localOn ? 'on' : 'idle';
		}

		if (tile.type === 'toggle')
			derived.badge = derived.badge && derived.badge !== 'ON' && derived.badge !== 'OFF' ? derived.badge : (derived.on ? 'ON' : 'OFF');

		if (tile.safety && tile.safety.confirm === 'hold')
			derived.holdMs = 600;

		derived.editing = this._editing;
		return derived;
	}

	_updateTileState (tileId) {
		const page = this._currentPage();
		const tile = page && (page.tiles || []).find((t) => t.id === tileId);
		if (!tile) return;
		this.view.updateTile(tileId, tile, this._derived(tile));
	}

	_updateAllTileStates () {
		const page = this._currentPage();
		for (const tile of (page && page.tiles) || [])
			this._updateTileState(tile.id);
	}

	_afterTileChange (updated, patch) {
		if (!updated) return;
		this.view.updateTile(updated.id, updated, this._derived(updated));

		const touchBindings = patch && (patch.feedback !== undefined || patch.value !== undefined || patch.actions !== undefined);
		if (touchBindings) {
			const page = this._currentPage();
			this._syncFeedback(page);
			this._syncMeterDemand(page);
			for (const tile of (page && page.tiles) || [])
				this._updateTileState(tile.id);
		} else {
			this._updateTileState(updated.id);
		}

		// Style patches can change a monitor tile's source binding.
		if (patch && patch.style !== undefined)
			this.syncMonitors();

		if (this.pageBar && this.rootEl) this.pageBar.render();
	}

	// --- selection / inspector ------------------------------------------------

	_select (tileId, ev) {
		const next = tileId || null;
		if (this._selectedId === next) {
			if (this._editing && next) {
				const tile = this._selectedTile();
				if (tile) this.inspector.setTile(tile);
			}
			return;
		}
		this._selectedId = next;
		this.view.setSelected(next);
		if (this._editing) {
			const tile = this._selectedTile();
			if (tile) {
				this.inspector.setTile(tile);
				if (this._isMobileViewport()) this._openSheet('inspector');
			} else {
				this.inspector.clear();
			}
		}
		if (ev && ev.preventDefault) { /* selection can accompany drag; do not block */ }
	}

	_openInspector () {
		if (!this._editing) return;
		if (this._isMobileViewport()) this._openSheet('inspector');
		if (this.inspector && typeof this.inspector.focusTest === 'function') {
			/* focus the first tab rather than the destructive footer */
			const tab = this.inspectorEl && this.inspectorEl.querySelector('.cb-inspector__tab');
			if (tab && tab.focus) tab.focus();
		}
	}

	_patchTile (tileId, patch) {
		if (this._isLocked() || !patch || typeof patch !== 'object') return null;
		const page = this._currentPage();
		if (!page) return null;
		const keys = Object.keys(patch).sort().join(',');
		this.history.begin('Edit tile', 'tile:' + tileId + ':' + keys);
		let updated = null;
		try {
			updated = this.store.updateTile(page.id, tileId, patch);
		} catch (err) {
			this.history.cancel();
			this._toast(err && err.message ? err.message : 'Could not update tile', 'error');
			return null;
		}
		this.history.commit();
		this._afterTileChange(updated, patch);
		return updated;
	}

	_deleteTile (tileId) {
		if (this._isLocked()) return false;
		this._selectedId = tileId;
		this.view.setSelected(tileId);
		return this.interactions.deleteSelected();
	}

	_duplicateTile (tileId) {
		if (this._isLocked()) return false;
		this._selectedId = tileId;
		this.view.setSelected(tileId);
		return this.interactions.duplicateSelected();
	}

	_canMoveOrder (tile, dir) {
		if (!tile || this._isLocked()) return false;
		const page = this._currentPage();
		if (!page) return false;
		const ordered = (page.tiles || []).slice().sort((a, b) =>
			((Number(a.y) || 0) - (Number(b.y) || 0))
			|| ((Number(a.x) || 0) - (Number(b.x) || 0))
			|| String(a.id).localeCompare(String(b.id)));
		const index = ordered.findIndex((t) => t.id === tile.id);
		const target = index + (dir < 0 ? -1 : 1);
		return index >= 0 && target >= 0 && target < ordered.length;
	}

	// --- run-mode actions -----------------------------------------------------

	_now () {
		if (typeof this.deps.now === 'function') {
			try { return Number(this.deps.now()) || 0; } catch { return Date.now(); }
		}
		return Date.now();
	}

	_effectiveSettings () {
		const base = this.deps.settings || {};
		if (!this._explicitLock) return base;
		try {
			return new Proxy(base, {
				get (target, prop) {
					if (prop === 'lock') return true;
					return target[prop];
				},
				has (target, prop) {
					if (prop === 'lock') return true;
					return prop in target;
				},
			});
		} catch {
			return { ...base, lock: true };
		}
	}

	_actionCtx (tile, extra = {}) {
		const settings = this._effectiveSettings();
		const deps = this.deps;
		const setTimeoutFn = typeof deps.setTimeout === 'function' ? deps.setTimeout : globalThis.setTimeout.bind(globalThis);
		const clearTimeoutFn = typeof deps.clearTimeout === 'function' ? deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
		const sleepFn = typeof deps.sleep === 'function'
			? deps.sleep
			: (ms) => new Promise((resolve) => setTimeoutFn(resolve, ms));

		return {
			...extra,
			tile,
			wrc      : deps.wrc,
			settings,
			endpoints: deps.endpoints !== undefined ? deps.endpoints : (settings && settings.endpoints),
			vars     : deps.vars !== undefined ? deps.vars : (settings && settings.vars) || {},
			state    : deps.state,
			fetch    : deps.fetch || (typeof globalThis.fetch === 'function' ? globalThis.fetch.bind(globalThis) : undefined),
			now      : typeof deps.now === 'function' ? () => deps.now() : () => Date.now(),
			setTimeout: setTimeoutFn,
			clearTimeout: clearTimeoutFn,
			sleep    : sleepFn,
			origin   : deps.origin !== undefined ? deps.origin : (settings && settings.origin),
			toast    : (message, level) => this._toast(message, level),
			flash    : (tileId, ok) => this._flash(tileId, ok),
			setArmed : (tileId, armed) => this._setArmed(tileId, armed),
		};
	}

	_track (promise, tile) {
		if (!promise || typeof promise.then !== 'function') return promise;
		promise.then((result) => {
			if (result && result.pending && result.armed)
				return result;
			return result;
		}).catch((err) => {
			this._flash(tile && tile.id, false);
			this._toast(err && err.message ? err.message : 'Action failed', 'error');
		});
		return promise;
	}

	_setArmed (tileId, armed) {
		if (!tileId) return;
		if (armed) {
			this._setActionState(tileId, 'armed', 0);
			this._announce('Armed — tap again to confirm');
		} else if (this._actionStates.get(tileId) === 'armed') {
			this._clearActionState(tileId);
		}
	}

	_flash (tileId, ok) {
		if (!tileId) return;
		const page = this._currentPage();
		const tile = page && (page.tiles || []).find((t) => t.id === tileId);
		this._setActionState(tileId, ok ? 'success' : 'error', 600);
		if (ok && tile)
			this._toast((tile.label || tile.type) + ': done', 'success');
	}

	_setActionState (tileId, state, durationMs) {
		const existing = this._actionTimers.get(tileId);
		if (existing !== undefined && existing !== null) {
			const clear = typeof this.deps.clearTimeout === 'function' ? this.deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
			try { clear(existing); } catch { /* noop */ }
			this._actionTimers.delete(tileId);
		}
		this._actionStates.set(tileId, state);
		this._updateTileState(tileId);
		const dur = Number(durationMs);
		if (Number.isFinite(dur) && dur > 0) {
			const setT = typeof this.deps.setTimeout === 'function' ? this.deps.setTimeout : globalThis.setTimeout.bind(globalThis);
			const handle = setT(() => {
				this._actionTimers.delete(tileId);
				if (this._actionStates.get(tileId) === state) {
					this._actionStates.delete(tileId);
					this._updateTileState(tileId);
				}
			}, dur);
			if (handle && typeof handle.unref === 'function') handle.unref();
			this._actionTimers.set(tileId, handle);
		}
	}

	_clearActionState (tileId) {
		const existing = this._actionTimers.get(tileId);
		if (existing !== undefined && existing !== null) {
			const clear = typeof this.deps.clearTimeout === 'function' ? this.deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
			try { clear(existing); } catch { /* noop */ }
			this._actionTimers.delete(tileId);
		}
		if (this._actionStates.delete(tileId))
			this._updateTileState(tileId);
	}

	_runPhase (tile, phase, extra = {}) {
		if (!tile) return Promise.resolve({ ok: false, error: 'No tile' });
		const list = Array.isArray(tile.actions && tile.actions[phase]) ? tile.actions[phase] : [];

		if (list.length === 0) {
			if (phase === 'press' && tile.type !== 'toggle')
				this._toast((tile.label || tile.type) + ' has no ' + phase + ' action', 'info');
			this._updateTileState(tile.id);
			return Promise.resolve({ ok: true, empty: true });
		}

		const actions = list.map((action) => normalizeAction(action, tile)).filter(Boolean);

		if (actions.length === 0)
			return Promise.resolve({ ok: false, error: 'Invalid action descriptor' });

		const ctx = this._actionCtx(tile, extra);
		let promise;

		try {
			promise = actions.length === 1
				? this.registry.run(actions[0], ctx)
				: this.registry.runSequence(actions, ctx);
		} catch (err) {
			promise = Promise.reject(err);
		}

		this._track(promise, tile);
		return promise;
	}

	_onTileActivate (tile, ev) {
		if (!tile) return;
		if (this._editing) {
			this._select(tile.id, ev);
			return;
		}
		if (this._isLocked() || tile.inert) return;

		const last = this._recentPressEnd.get(tile.id) || 0;
		if (ev && typeof ev.detail === 'number' && ev.detail > 0 && (Date.now() - last) < 500)
			return;

		this._activateTile(tile, {});
	}

	_activateTile (tile, extra = {}) {
		if (tile.type === 'toggle' && !this._hasStateFeedback(tile)) {
			const next = !this._toggleLocal.get(tile.id);
			this._toggleLocal.set(tile.id, next);
			this._updateTileState(tile.id);
		}
		return this._runPhase(tile, 'press', extra);
	}

	// --- external inputs (MIDI / Stream Deck) ---------------------------------

	activeTiles () {
		const page = this._currentPage();
		return page ? sortTilesRowMajor(page.tiles || []) : [];
	}

	triggerTile (tileId, opts = {}) {
		const page = this._currentPage();
		if (!page || !tileId)
			return Promise.resolve({ ok: false, skipped: 'no-page' });
		if (this._editing && !opts.allowEdit)
			return Promise.resolve({ ok: false, skipped: 'edit-mode' });
		if (this._isLocked())
			return Promise.resolve({ ok: false, skipped: 'locked' });
		const tile = (page.tiles || []).find((entry) => entry.id === tileId);
		if (!tile || tile.inert)
			return Promise.resolve({ ok: false, skipped: 'missing' });
		const result = this._activateTile(tile, { source: opts.source || 'external' });
		return Promise.resolve({ ok: true, tile, result });
	}

	triggerTileIndex (keyIndex, opts = {}) {
		const page = this._currentPage();
		if (!page)
			return Promise.resolve({ ok: false, skipped: 'no-page' });
		if (this._editing && !opts.allowEdit)
			return Promise.resolve({ ok: false, skipped: 'edit-mode' });
		const tile = tileIndexForKey(page.tiles || [], keyIndex);
		if (!tile)
			return Promise.resolve({ ok: false, skipped: 'missing' });
		return this.triggerTile(tile.id, opts);
	}

	midiState () {
		const midi = this.midi;
		if (!midi || typeof midi.isSupported !== 'function' || !midi.isSupported())
			return { supported: false, reason: 'WebMIDI is not available in this browser (navigator.requestMIDIAccess missing)' };
		return { supported: true, reason: '' };
	}

	async learnMidi (tileId) {
		const midi = this.midi;
		if (!midi || typeof midi.learn !== 'function' || !midi.isSupported())
			throw new Error(this.midiState().reason);
		const binding = await midi.learn(tileId);
		const page = this._currentPage();
		const tile = page && (page.tiles || []).find((entry) => entry.id === tileId);
		if (!tile)
			throw new Error('Selected tile is no longer on this page');
		const input = {
			...((tile.input && typeof tile.input === 'object') ? tile.input : {}),
			midi: { channel: Number(binding.channel), type: binding.type === 'cc' ? 'cc' : 'note', number: Number(binding.number) },
		};
		const updated = this._patchTile(tileId, { input });
		if (updated && this.inspector && typeof this.inspector.setTile === 'function')
			this.inspector.setTile(updated);
		return binding;
	}

	cancelMidiLearn () {
		if (this.midi && typeof this.midi.cancelLearn === 'function')
			this.midi.cancelLearn();
	}

	clearMidi (tileId) {
		const page = this._currentPage();
		const tile = page && (page.tiles || []).find((entry) => entry.id === tileId);
		const input = { ...((tile && tile.input && typeof tile.input === 'object') ? tile.input : {}) };
		delete input.midi;
		const updated = this._patchTile(tileId, { input });
		if (updated && this.inspector && typeof this.inspector.setTile === 'function')
			this.inspector.setTile(updated);
	}

	_onPressStart (tile, ev) {
		if (this._editing || this._isLocked() || tile.inert) return;
		const now = this._now();
		const rec = { at: now, longFired: false, longTimer: null, holding: false };

		if (tile.safety && tile.safety.confirm === 'hold') {
			rec.holding = true;
			this._setActionState(tile.id, 'holding', 0);
		}

		const longList = Array.isArray(tile.actions && tile.actions.long) ? tile.actions.long : [];
		if (longList.length > 0) {
			const msRaw = Number(tile.style && tile.style.longMs);
			const ms = Number.isFinite(msRaw) ? Math.min(3000, Math.max(300, msRaw)) : 800;
			const setT = typeof this.deps.setTimeout === 'function' ? this.deps.setTimeout : globalThis.setTimeout.bind(globalThis);
			rec.longTimer = setT(() => {
				if (rec.longFired) return;
				rec.longFired = true;
				this._runPhase(tile, 'long');
			}, ms);
			if (rec.longTimer && typeof rec.longTimer.unref === 'function') rec.longTimer.unref();
		}

		this._presses.set(tile.id, rec);
	}

	_onPressEnd (tile, ev, cancelled) {
		const rec = this._presses.get(tile.id);
		if (!rec) return;
		this._presses.delete(tile.id);

		if (rec.longTimer !== null && rec.longTimer !== undefined) {
			const clear = typeof this.deps.clearTimeout === 'function' ? this.deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
			try { clear(rec.longTimer); } catch { /* noop */ }
		}

		const heldMs = Math.max(0, this._now() - rec.at);

		if (rec.holding && this._actionStates.get(tile.id) === 'holding')
			this._clearActionState(tile.id);

		this._recentPressEnd.set(tile.id, Date.now());
		if (this.interactions && typeof this.interactions._suppressTrailingClick === 'function')
			this.interactions._suppressTrailingClick();

		if (cancelled || rec.longFired)
			return;

		if (tile.safety && tile.safety.confirm === 'hold' && heldMs < 600) {
			this._announce('Hold cancelled');
			return;
		}

		this._activateTile(tile, { holdMs: heldMs, pressStartedAt: rec.at });
	}

	_commitValue (tile, value) {
		if (this._isLocked() || !tile || tile.inert) return Promise.resolve(null);
		const action = buildWriteAction(tile, value);
		if (!action) {
			this._announce((tile.label || tile.type) + ' has no value write action');
			return Promise.resolve(null);
		}
		const ctx = this._actionCtx(tile);
		let promise;
		try { promise = this.registry.run(action, ctx); }
		catch (err) { promise = Promise.reject(err); }
		this._track(promise, tile);
		return promise;
	}

	_tbarCommit (tile, position, release) {
		if (this._isLocked() || !tile || tile.inert) return Promise.resolve(null);
		const list = Array.isArray(tile.actions && tile.actions.press) ? tile.actions.press : [];
		if (list.length === 0)
			return Promise.resolve({ ok: true, empty: true });
		const pos = Math.min(1, Math.max(0, Number(position) || 0));
		const actions = list.map((action) => {
			const norm = normalizeAction(action, tile);
			if (!norm) return null;
			norm.params = { ...norm.params, position: pos, release: release !== false };
			return norm;
		}).filter(Boolean);
		if (actions.length === 0) return Promise.resolve({ ok: false, error: 'Invalid action descriptor' });
		const ctx = this._actionCtx(tile);
		let promise;
		try { promise = actions.length === 1 ? this.registry.run(actions[0], ctx) : this.registry.runSequence(actions, ctx); }
		catch (err) { promise = Promise.reject(err); }
		this._track(promise, tile);
		return promise;
	}

	_testTile (tile) {
		if (!tile || this._isLocked()) return null;
		const list = Array.isArray(tile.actions && tile.actions.press) ? tile.actions.press : [];
		if (list.length === 0) return null;

		// Test runs now: bypass the confirn/safety gate, keep the real tile id.
		const testTile = { ...tile, safety: { ...(tile.safety || {}), confirm: 'none' } };
		const actions = list.map((action) => normalizeAction(action, tile)).filter(Boolean);
		if (actions.length === 0) return null;
		const ctx = this._actionCtx(testTile);
		let promise;
		try { promise = actions.length === 1 ? this.registry.run(actions[0], ctx) : this.registry.runSequence(actions, ctx); }
		catch (err) { promise = Promise.reject(err); }
		this._track(promise, testTile);
		this._announce('Running ' + (tile.label || tile.type) + ' test action');
		return promise;
	}

	// --- palette / DnD --------------------------------------------------------

	_paletteAdd (item) {
		if (!this._editing || this._isLocked() || !item) return;
		const page = this._currentPage();
		if (!page) return;
		const overrides = createTileOverrides(item);
		this.history.begin('Add tile', null);
		let added = null;
		try {
			added = this.store.addTile(page.id, overrides);
		} catch (err) {
			this.history.cancel();
			this._toast(err && err.message ? err.message : 'Could not add tile', 'error');
			return;
		}
		this.history.commit();
		this._selectedId = added.id;
		this._announce('Added ' + (item.label || item.type) + ' tile at column ' + (added.x + 1) + ', row ' + (added.y + 1));
		this._renderAll();
	}

	_palettePreview (item, x, y) {
		if (!this._editing || this._isLocked() || !this.view.surfaceEl) { this.view.hideGhost(); return; }
		if (!item) { this.view.hideGhost(); return; }
		const page = this._currentPage();
		if (!page) return;
		const rect = this.view.surfaceEl.getBoundingClientRect();
		const result = computePaletteDrop(page, item, x, y, rect);
		if (!result.cell) { this.view.hideGhost(); return; }
		this.view.showGhost(result.cell, { ok: result.ok, text: result.cell.w + '×' + result.cell.h });
	}

	_paletteDropAt (item, x, y) {
		if (!this._editing || this._isLocked() || !item) { this.view.hideGhost(); return; }
		const page = this._currentPage();
		if (!page) return;
		const rect = this.view.surfaceEl ? this.view.surfaceEl.getBoundingClientRect() : null;
		const result = computePaletteDrop(page, item, x, y, rect);
		this.view.hideGhost();
		if (!result.cell) { this._toast('No free spot for a ' + (item.label || item.type) + ' tile', 'error'); return; }

		const overrides = createTileOverrides(item);
		this.history.begin('Add tile', null);
		let added = null;
		try {
			added = this.store.addTile(page.id, overrides);
			if (result.ok && result.cell && (added.x !== result.cell.x || added.y !== result.cell.y)) {
				this.store.moveTile(page.id, added.id, result.cell.x, result.cell.y);
				added = { ...added, x: result.cell.x, y: result.cell.y };
			}
		} catch (err) {
			this.history.cancel();
			this._toast(err && err.message ? err.message : 'Could not add tile', 'error');
			return;
		}
		this.history.commit();
		this._selectedId = added.id;
		this._announce('Added ' + (item.label || item.type) + ' tile at column ' + (added.x + 1) + ', row ' + (added.y + 1));
		this._renderAll();
	}

	// --- history --------------------------------------------------------------

	_undo () {
		const label = this.history.undo();
		if (label) this._toast('Undo ' + label, 'info');
		return !!label;
	}

	_redo () {
		const label = this.history.redo();
		if (label) this._toast('Redo ' + label, 'info');
		return !!label;
	}

	_offerUndo () {
		return () => {
			this._toast('Tile deleted', 'info', {
				action: { label: 'Undo', onAction: () => this._undo() },
			});
		};
	}

	// --- announcements / toasts ----------------------------------------------

	_announce (text) {
		if (!this.liveEl) return;
		this.liveEl.textContent = '';
		if (!text) return;
		const set = () => { if (this.liveEl) this.liveEl.textContent = text; };
		if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function')
			window.requestAnimationFrame(set);
		else
			set();
	}

	_toast (message, level = 'info', opts = {}) {
		const text = message === undefined || message === null ? '' : String(message);
		if (!text) return;

		if (typeof this.deps.toast === 'function') {
			try { this.deps.toast(text, level, opts); return; } catch { /* fall back to internal */ }
		}

		if (!this.toastsEl) return;
		const doc = this.toastsEl.ownerDocument;
		const toast = doc.createElement('div');
		toast.className = 'cb-toast cb-toast--' + (level || 'info');
		toast.setAttribute('role', level === 'error' ? 'alert' : 'status');

		const msg = doc.createElement('span');
		msg.className = 'cb-toast__message';
		msg.textContent = text;
		toast.appendChild(msg);

		let timer = null;
		const dismiss = () => {
			if (timer !== null) { clearTimeout(timer); timer = null; }
			if (toast.parentNode) toast.parentNode.removeChild(toast);
		};
		const schedule = (ms) => {
			if (timer !== null) clearTimeout(timer);
			timer = setTimeout(dismiss, ms);
		};

		if (opts && opts.action && typeof opts.action.onAction === 'function') {
			const actionBtn = doc.createElement('button');
			actionBtn.type = 'button';
			actionBtn.className = 'cb-btn cb-btn--small cb-toast__action';
			actionBtn.textContent = opts.action.label || 'Undo';
			actionBtn.addEventListener('click', () => {
				const fn = opts.action.onAction;
				dismiss();
				if (fn) fn();
			});
			toast.appendChild(actionBtn);
		}

		const closeBtn = doc.createElement('button');
		closeBtn.type = 'button';
		closeBtn.className = 'cb-btn cb-btn--small cb-toast__dismiss';
		closeBtn.textContent = 'Dismiss';
		closeBtn.addEventListener('click', dismiss);
		toast.appendChild(closeBtn);

		toast.addEventListener('mouseenter', () => { if (timer !== null) { clearTimeout(timer); timer = null; } });
		toast.addEventListener('mouseleave', () => schedule(2000));
		toast.addEventListener('focusin', () => { if (timer !== null) { clearTimeout(timer); timer = null; } });
		toast.addEventListener('focusout', () => schedule(2000));

		this.toastsEl.appendChild(toast);
		schedule(5000);
	}

	// --- teardown -------------------------------------------------------------

	destroy () {
		if (this._destroyed) return;
		this._destroyed = true;

		for (const off of this._unsubs) {
			try { if (typeof off === 'function') off(); } catch { /* noop */ }
		}
		this._unsubs = [];

		for (const rec of this._presses.values()) {
			if (rec && rec.longTimer !== null && rec.longTimer !== undefined) {
				const clear = typeof this.deps.clearTimeout === 'function' ? this.deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
				try { clear(rec.longTimer); } catch { /* noop */ }
			}
		}
		this._presses.clear();
		for (const handle of this._actionTimers.values()) {
			if (handle !== null && handle !== undefined) {
				const clear = typeof this.deps.clearTimeout === 'function' ? this.deps.clearTimeout : globalThis.clearTimeout.bind(globalThis);
				try { clear(handle); } catch { /* noop */ }
			}
		}
		this._actionTimers.clear();
		this._actionStates.clear();

		if (this.meterDemand) {
			this.meterDemand = false;
			this._lastMeterDemand = false;
			try {
				const wm = this.deps.wantMeters;
				if (typeof wm === 'function') wm(false);
				else if (wm && typeof wm.set === 'function') wm.set(false);
			} catch { /* caller-owned */ }
		}

		if (this._monitorUnsub) {
			try { this._monitorUnsub(); } catch { /* noop */ }
			this._monitorUnsub = null;
		}
		try { this.monitors.destroy(); } catch { /* noop */ }

		try { this.interactions.destroy(); } catch { /* noop */ }
		try { this.view.destroy(); } catch { /* noop */ }
		try { this.palette.destroy(); } catch { /* noop */ }
		try { this.inspector.destroy(); } catch { /* noop */ }
		try { this.pageBar.destroy(); } catch { /* noop */ }

		if (this.rootEl) {
			this.rootEl.textContent = '';
			this.rootEl.classList.remove('cb-surface-root');
			delete this.rootEl.dataset.mode;
			delete this.rootEl.dataset.sheet;
		}
		this.rootEl = null;
	}
}

export default SurfaceApp;
