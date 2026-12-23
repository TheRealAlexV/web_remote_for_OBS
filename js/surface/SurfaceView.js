/**
 * SurfaceView: DOM CSS-Grid renderer for a surface page.
 *
 * API: new SurfaceView(opts) -> mount(el) -> render(page) -> setEditing(bool)
 *      -> destroy(). opts.tileCtx is the per-tile callbacks object supplied by
 *      SurfaceApp ({ getDerived, isEditing, activate, pressStart, pressEnd,
 *      commitValue, tbarCommit, runPhase, ... }).
 *
 * Lay-out contract (documents/ctrlbox-ux.md):
 *   .cb-surface uses repeat(var(--cb-cols), 1fr), auto-rows var(--cb-row-h),
 *   gap var(--cb-gap); tile placement uses grid-column: x+1 / span w and
 *   grid-row: y+1 / span h. Under 600px the tiles come from Grid.autoflow()
 *   with 4 columns (width clamped to 4, no manual placement).
 */
import { autoflow } from './Grid.js';
import { TILE_MODULES } from './tiles/index.js';
import { applySelection } from './tiles/base.js';

export const HANDLE_DIRS = ['nw', 'n', 'ne', 'e', 'se', 's', 'sw', 'w'];
export const MOBILE_BREAKPOINT = 600;

export function isMobileWidth (width) {
	return Number(width) < MOBILE_BREAKPOINT;
}

/** Pure: returns tiles in DOM order with the coordinates to render. */
export function layoutTiles (tiles, grid, opts = {}) {
	const list = Array.isArray(tiles) ? tiles.slice() : [];

	if (opts.mobile) {
		const cols = Math.max(1, Math.min(4, Math.floor(Number(opts.mobileCols) || 4)));
		return autoflow(list, cols);
	}

	return list.sort((a, b) =>
		((Number(a.y) || 0) - (Number(b.y) || 0))
		|| ((Number(a.x) || 0) - (Number(b.x) || 0))
		|| (String(a.id).localeCompare(String(b.id))));
}

export function gridCssVars (grid) {
	const cols = Math.max(1, Math.floor(Number(grid && grid.cols) || 12));
	const rowH = Math.max(1, Number(grid && grid.rowH) || 64);
	const gap = Math.max(0, Number(grid && grid.gap) || 8);
	return {
		cols,
		rowH,
		gap,
		vars: {
			'--cb-cols': String(cols),
			'--cb-row-h': rowH + 'px',
			'--cb-gap': gap + 'px',
		},
	};
}

export function placementStyle (tile) {
	const x = Math.max(0, Math.floor(Number(tile.x) || 0));
	const y = Math.max(0, Math.floor(Number(tile.y) || 0));
	const w = Math.max(1, Math.floor(Number(tile.w) || 1));
	const h = Math.max(1, Math.floor(Number(tile.h) || 1));
	return {
		gridColumn: (x + 1) + ' / span ' + w,
		gridRow: (y + 1) + ' / span ' + h,
	};
}

export function applyPlacement (el, tile) {
	const x = Math.max(0, Math.floor(Number(tile.x) || 0));
	const y = Math.max(0, Math.floor(Number(tile.y) || 0));
	const w = Math.max(1, Math.floor(Number(tile.w) || 1));
	const h = Math.max(1, Math.floor(Number(tile.h) || 1));
	el.style.gridColumn = (x + 1) + ' / span ' + w;
	el.style.gridRow = (y + 1) + ' / span ' + h;
	el.style.setProperty('--cb-tile-x', String(x));
	el.style.setProperty('--cb-tile-y', String(y));
	el.style.setProperty('--cb-tile-w', String(w));
	el.style.setProperty('--cb-tile-h', String(h));
}

export class SurfaceView {
	constructor (opts = {}) {
		this.opts = opts;
		this.tileCtx = opts.tileCtx || {};
		this.mounted = false;
		this.hostEl = null;
		this.surfaceEl = null;
		this.ghostEl = null;
		this.controllers = new Map(); // tile id -> { controller, root, hit }
		this.page = null;
		this.editing = !!opts.editing;
		this.selectedId = opts.selectedId || null;
		this._mobile = false;
		this._mediaQuery = null;
		this._onMediaChange = () => {
			if (!this.mounted) return;
			this._mobile = this._detectMobile();
			if (this.page) this.render(this.page);
		};
	}

	_detectMobile () {
		if (typeof this.opts.isMobile === 'function')
			return !!this.opts.isMobile();
		if (typeof window === 'undefined')
			return false;
		if (typeof window.matchMedia === 'function')
			return window.matchMedia('(max-width: ' + (MOBILE_BREAKPOINT - 1) + 'px)').matches;
		return isMobileWidth(window.innerWidth);
	}

	mount (el) {
		if (this.mounted)
			return this;

		this.hostEl = el;
		el.classList.add('cb-canvas-host');
		const doc = el.ownerDocument;
		this._doc = doc;
		this.surfaceEl = doc.createElement('div');
		this.surfaceEl.className = 'cb-surface';
		this.surfaceEl.setAttribute('role', 'group');
		this.surfaceEl.setAttribute('aria-label', 'Control surface');
		this.surfaceEl.setAttribute('data-editing', 'false');

		this.ghostEl = doc.createElement('div');
		this.ghostEl.className = 'cb-tile-ghost';
		this.ghostEl.hidden = true;
		this.ghostEl.setAttribute('aria-hidden', 'true');

		this.surfaceEl.appendChild(this.ghostEl);
		el.appendChild(this.surfaceEl);
		this.mounted = true;
		this._mobile = this._detectMobile();

		if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
			try {
				this._mediaQuery = window.matchMedia('(max-width: ' + (MOBILE_BREAKPOINT - 1) + 'px)');
				if (this._mediaQuery.addEventListener)
					this._mediaQuery.addEventListener('change', this._onMediaChange);
				else if (this._mediaQuery.addListener)
					this._mediaQuery.addListener(this._onMediaChange);
			} catch { this._mediaQuery = null; }
		}

		return this;
	}

	_clearControllers () {
		for (const { controller } of this.controllers.values()) {
			try { controller.destroy(); } catch { /* already detached */ }
		}
		this.controllers.clear();
	}

	render (page) {
		if (!this.mounted)
			return;

		this._clearControllers();
		this.page = page;
		this._mobile = this._detectMobile();

		const surface = this.surfaceEl;
		// remove old tiles, keep ghost
		for (const child of Array.from(surface.children)) {
			if (child !== this.ghostEl) child.remove();
		}

		const grid = (page && page.grid) || {};
		const css = gridCssVars(grid);
		surface.style.setProperty('--cb-cols', css.vars['--cb-cols']);
		surface.style.setProperty('--cb-row-h', css.vars['--cb-row-h']);
		surface.style.setProperty('--cb-gap', css.vars['--cb-gap']);
		surface.dataset.cols = String(css.cols);
		surface.dataset.mobile = this._mobile ? 'true' : 'false';
		const name = (page && page.name) || '';
		surface.setAttribute('aria-label', name ? 'Control surface, page ' + name : 'Control surface');

		const tiles = layoutTiles((page && page.tiles) || [], grid, { mobile: this._mobile, mobileCols: 4 });

		for (const tile of tiles) {
			const module = TILE_MODULES[tile.type];
			let controller;

			if (module && typeof module.create === 'function') {
				controller = module.create(tile, this.tileCtx);
			} else {
				// unknown / inert tile: plain placeholder, never dropped
				const root = this._doc.createElement('div');
				root.className = 'cb-tile cb-tile--inert';
				const body = this._doc.createElement('span');
				body.className = 'cb-tile__hit cb-tile__hit--static';
				body.textContent = (tile.label || tile.type || 'Unknown') + ' (unsupported)';
				root.appendChild(body);
				controller = { el: root, update () {}, destroy () { root.remove(); } };
			}

			const root = controller.el;
			root.classList.add('cb-tile');
			applyPlacement(root, tile);
			root.dataset.editing = this.editing ? 'true' : 'false';
			applySelection(root, tile.id === this.selectedId);

			if (this.editing) {
				for (const dir of HANDLE_DIRS) {
					const handle = this._doc.createElement('span');
					handle.className = 'cb-tile__handle';
					handle.dataset.dir = dir;
					handle.setAttribute('aria-hidden', 'true');
					root.appendChild(handle);
				}
			}

			const hit = root.querySelector('[data-tile-hit]');
			root.tabIndex = -1;
			if (hit) hit.tabIndex = this.editing ? -1 : 0;

			surface.insertBefore(root, this.ghostEl);
			this.controllers.set(tile.id, { controller, root, hit, tile });
		}

		this.setEditing(this.editing);
		this._updateRoving();
	}

	setEditing (editing) {
		this.editing = !!editing;
		if (!this.mounted) return;

		this.surfaceEl.classList.toggle('cb-surface--edit', this.editing);
		this.surfaceEl.dataset.editing = this.editing ? 'true' : 'false';

		for (const { root, hit } of this.controllers.values()) {
			root.dataset.editing = this.editing ? 'true' : 'false';
			if (hit) hit.tabIndex = this.editing ? -1 : 0;
		}

		this._updateRoving();
	}

	setSelected (tileId) {
		this.selectedId = tileId || null;
		if (!this.mounted) return;

		for (const [id, { root, hit }] of this.controllers) {
			applySelection(root, id === this.selectedId);
			if (hit) {
				if (this.selectedId && id === this.selectedId) hit.tabIndex = 0;
				else hit.tabIndex = this.editing ? -1 : 0;
			}
		}

		this._updateRoving();
	}

	_updateRoving () {
		if (!this.mounted || !this.surfaceEl) return;

		const entries = Array.from(this.controllers.entries());
		if (entries.length === 0) return;

		// Roving tabindex: exactly one focusable tile hit in the tab order.
		let activeId = this.selectedId;
		if (!activeId || !this.controllers.has(activeId))
			activeId = entries[0][0];

		for (const [id, { root, hit }] of entries) {
			if (!hit) { root.tabIndex = -1; continue; }
			if (this.editing) {
				root.tabIndex = id === activeId ? 0 : -1;
				hit.tabIndex = -1;
			} else {
				root.tabIndex = -1;
				hit.tabIndex = id === activeId ? 0 : -1;
			}
		}
	}

	/** Ordered tile ids in DOM order (for run-mode arrow focus and run nav). */
	tileIds () {
		return Array.from(this.controllers.keys());
	}

	tileElement (tileId) {
		const entry = this.controllers.get(tileId);
		return entry ? entry.root : null;
	}

	tileHit (tileId) {
		const entry = this.controllers.get(tileId);
		return entry ? entry.hit : null;
	}

	focusTile (tileId) {
		const entry = this.controllers.get(tileId);
		if (!entry) return false;
		const target = this.editing ? entry.root : (entry.hit || entry.root);
		if (target && typeof target.focus === 'function') {
			target.focus();
			return true;
		}
		return false;
	}

	updateTile (tileId, tile, derived) {
		const entry = this.controllers.get(tileId);
		if (!entry) return;
		entry.tile = tile || entry.tile;
		if (entry.controller && typeof entry.controller.update === 'function')
			entry.controller.update(entry.tile, derived);
	}

	updatePlacement (tileId, tile) {
		const entry = this.controllers.get(tileId);
		if (!entry) return;
		applyPlacement(entry.root, tile);
		entry.tile = { ...entry.tile, ...tile };
	}

	showGhost (cell, opts = {}) {
		if (!this.ghostEl) return;
		const ghost = this.ghostEl;
		ghost.hidden = false;
		ghost.dataset.ok = opts.ok === false ? 'false' : 'true';
		ghost.style.gridColumn = ((cell.x + 1)) + ' / span ' + Math.max(1, cell.w);
		ghost.style.gridRow = ((cell.y + 1)) + ' / span ' + Math.max(1, cell.h);
		ghost.style.setProperty('--cb-tile-x', String(cell.x));
		ghost.style.setProperty('--cb-tile-y', String(cell.y));
		ghost.style.setProperty('--cb-tile-w', String(Math.max(1, cell.w)));
		ghost.style.setProperty('--cb-tile-h', String(Math.max(1, cell.h)));
		ghost.textContent = opts.text || (Math.max(1, cell.w) + '×' + Math.max(1, cell.h));
		if (opts.label)
			ghost.setAttribute('aria-label', opts.label);
	}

	hideGhost () {
		if (!this.ghostEl) return;
		this.ghostEl.hidden = true;
	}

	setSourceDim (tileId, dim) {
		const entry = this.controllers.get(tileId);
		if (!entry) return;
		if (dim) entry.root.dataset.dragging = 'true';
		else delete entry.root.dataset.dragging;
	}

	destroy () {
		if (!this.mounted) return;
		this._clearControllers();

		if (this._mediaQuery) {
			try {
				if (this._mediaQuery.removeEventListener)
					this._mediaQuery.removeEventListener('change', this._onMediaChange);
				else if (this._mediaQuery.removeListener)
					this._mediaQuery.removeListener(this._onMediaChange);
			} catch { /* noop */ }
		}

		if (this.surfaceEl) this.surfaceEl.remove();
		this.surfaceEl = null;
		this.ghostEl = null;
		this.hostEl = null;
		this.page = null;
		this.mounted = false;
	}
}

export default SurfaceView;
