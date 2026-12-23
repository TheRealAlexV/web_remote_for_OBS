/**
 * GridInteractions: pointer drag / resize and Edit-mode keyboard editing on
 * the surface canvas.
 *
 * Pure exports: keyAction(), isEditableTarget(), candidateFromPointer(),
 * candidateFromKeyboard(), reorderTiles(). No top-level DOM access.
 *
 * Gestures use setPointerCapture on the canvas, snap to the nearest Grid cell
 * (cellFromPoint), show a ghost at the snapped span, and reject overlap /
 * out-of-bounds by keeping lastValid (the tile returns there on drop). Each
 * gesture is wrapped in one History begin()/commit() entry (undo = one step).
 * Edit clicks after a drag are swallowed with a capture-phase click listener,
 * the same suppression pattern used for row drags in js/WebRemote.js.
 */
import { cellFromPoint, collides, inBounds, autoflow } from './Grid.js';

export function isEditableTarget (target) {
	if (!target || typeof target !== 'object')
		return false;
	const tag = String(target.tagName || '').toUpperCase();
	if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT')
		return true;
	if (target.isContentEditable === true)
		return true;
	if (target.closest && target.closest('input, textarea, select, [contenteditable="true"]'))
		return true;
	return false;
}

/**
 * keyAction(eventLike) -> { type, dx?, dy? } | null
 * Edit-mode map from documents/ctrlbox-ux.md section 6.
 */
export function keyAction (ev) {
	if (!ev || typeof ev.key !== 'string')
		return null;
	if (isEditableTarget(ev.target))
		return null;

	const ctrl = !!(ev.ctrlKey || ev.metaKey);
	const key = ev.key;
	const lower = key.length === 1 ? key.toLowerCase() : key;

	if (key === 'ArrowLeft') return ev.shiftKey ? { type: 'resize', dx: -1, dy: 0 } : { type: 'move', dx: -1, dy: 0 };
	if (key === 'ArrowRight') return ev.shiftKey ? { type: 'resize', dx: 1, dy: 0 } : { type: 'move', dx: 1, dy: 0 };
	if (key === 'ArrowUp') return ev.shiftKey ? { type: 'resize', dx: 0, dy: -1 } : { type: 'move', dx: 0, dy: -1 };
	if (key === 'ArrowDown') return ev.shiftKey ? { type: 'resize', dx: 0, dy: 1 } : { type: 'move', dx: 0, dy: 1 };

	if (key === 'Delete' || key === 'Backspace') return ctrl ? null : { type: 'delete' };
	if (key === 'Escape') return { type: 'deselect' };
	if (key === 'Enter') return { type: 'open' };

	if (ctrl && lower === 'd') return { type: 'duplicate' };
	if (ctrl && lower === 'z') return ev.shiftKey ? { type: 'redo' } : { type: 'undo' };
	if (ctrl && lower === 'y') return { type: 'redo' };

	return null;
}

export function moveCandidate (tile, dx, dy) {
	return {
		x: Math.max(0, (Number(tile.x) || 0) + dx),
		y: Math.max(0, (Number(tile.y) || 0) + dy),
		w: Math.max(1, Number(tile.w) || 1),
		h: Math.max(1, Number(tile.h) || 1),
	};
}

export function resizeCandidate (tile, dx, dy) {
	const start = { x: Number(tile.x) || 0, y: Number(tile.y) || 0, w: Math.max(1, Number(tile.w) || 1), h: Math.max(1, Number(tile.h) || 1) };
	return {
		x: start.x,
		y: start.y,
		w: Math.max(1, start.w + dx),
		h: Math.max(1, start.h + dy),
	};
}

export function placementValid (tiles, cand, grid, ignoreId) {
	if (!cand || !inBounds(cand, grid))
		return false;
	const probe = { ...cand, id: ignoreId === undefined ? null : ignoreId };
	return !collides(Array.isArray(tiles) ? tiles : [], probe, grid);
}

export function candidateFromKeyboard (tile, action, tiles, grid) {
	if (!action || (action.type !== 'move' && action.type !== 'resize'))
		return { cell: null, ok: false };
	const cell = action.type === 'move'
		? moveCandidate(tile, action.dx || 0, action.dy || 0)
		: resizeCandidate(tile, action.dx || 0, action.dy || 0);
	const ok = placementValid(tiles, cell, grid, tile.id);
	return { cell, ok };
}

/**
 * candidateFromPointer({ mode, start, dir, offset, pointerCell, tiles, grid, tileId })
 * Returns { cell, ok }. For move, pointerCell is the cell under the pointer and
 * offset is the grab offset inside the tile; for resize, dir is one of
 * nw/n/ne/e/se/s/sw/w.
 */
export function candidateFromPointer ({ mode, start, dir, offset, pointerCell, tiles, grid, tileId }) {
	if (!start || !pointerCell)
		return { cell: null, ok: false };

	let cell;

	if (mode === 'move') {
		const off = offset || { x: 0, y: 0 };
		cell = {
			x: Math.max(0, pointerCell.x - off.x),
			y: Math.max(0, pointerCell.y - off.y),
			w: Math.max(1, start.w),
			h: Math.max(1, start.h),
		};
	} else {
		const dx = pointerCell.x - (Number(start.x) || 0);
		const dy = pointerCell.y - (Number(start.y) || 0);
		let x = start.x;
		let y = start.y;
		let w = Math.max(1, start.w);
		let h = Math.max(1, start.h);
		const d = dir || 'se';

		if (d.includes('e')) w = Math.max(1, Math.max(1, dx + 1));
		if (d.includes('w')) {
			const right = start.x + start.w;
			x = Math.min(Math.max(0, pointerCell.x), right - 1);
			w = Math.max(1, right - x);
		}
		if (d.includes('s')) h = Math.max(1, Math.max(1, dy + 1));
		if (d.includes('n')) {
			const bottom = start.y + start.h;
			y = Math.min(Math.max(0, pointerCell.y), bottom - 1);
			h = Math.max(1, bottom - y);
		}
		cell = { x, y, w, h };
	}

	const ok = placementValid(tiles, cell, grid, tileId);
	return { cell, ok };
}

/** Pure: move the selected tile to the front (dir<0) or the end (dir>0)
 * in the (y,x) order, then re-pack with Grid.autoflow. Returns { order, changes }
 * or null when the tile is missing or the direction is invalid. */
export function reorderTiles (tiles, grid, tileId, dir) {
	if (!tileId || (dir !== -1 && dir !== 1))
		return null;

	const list = (Array.isArray(tiles) ? tiles : []).slice();
	const ordered = list.slice().sort((a, b) =>
		((Number(a.y) || 0) - (Number(b.y) || 0))
		|| ((Number(a.x) || 0) - (Number(b.x) || 0))
		|| (String(a.id).localeCompare(String(b.id))));
	const index = ordered.findIndex((t) => t.id === tileId);
	if (index < 0)
		return null;

	let result = ordered.slice();
	const [moved] = result.splice(index, 1);
	if (dir < 0)
		result.unshift(moved);
	else
		result.push(moved);

	const packed = autoflow(result, Math.max(1, Math.floor(Number(grid && grid.cols) || 12)));
	const changes = [];

	for (const tile of packed) {
		const original = list.find((t) => t.id === tile.id);
		if (!original || original.x !== tile.x || original.y !== tile.y || original.w !== tile.w || original.h !== tile.h)
			changes.push({ id: tile.id, x: tile.x, y: tile.y, w: tile.w, h: tile.h });
	}

	return { order: packed.map((t) => t.id), changes };
}

export class GridInteractions {
	constructor (opts = {}) {
		this.opts = opts;
		this.surfaceEl = null;
		this.canvasEl = null;
		this.gesture = null;
		this._suppressClick = false;
		this._bound = {};
	}

	setSurface (el) {
		// SurfaceApp calls this after SurfaceView.render, because SurfaceView
		// recreates the .cb-surface node only on mount (it is stable afterwards).
		this.surfaceEl = el;
		this.canvasEl = (el && el.closest ? el.closest('.cb-canvas-host') : null) || el;
		this._attach();
		return this;
	}

	_attach () {
		if (!this.surfaceEl)
			return;
		if (this.surfaceEl._giAttached)
			return;

		const b = this._bound;
		b.pointerdown = (ev) => this._onPointerDown(ev);
		b.pointermove = (ev) => this._onPointerMove(ev);
		b.pointerup = (ev) => this._onPointerUp(ev, false);
		b.pointercancel = (ev) => this._onPointerUp(ev, true);
		b.click = (ev) => this._onClickCapture(ev);
		b.keydown = (ev) => this._onKeyDown(ev);

		this.surfaceEl.addEventListener('pointerdown', b.pointerdown);
		this.surfaceEl.addEventListener('pointermove', b.pointermove);
		this.surfaceEl.addEventListener('pointerup', b.pointerup);
		this.surfaceEl.addEventListener('pointercancel', b.pointercancel);
		this.surfaceEl.addEventListener('click', b.click, true);
		this.surfaceEl.addEventListener('keydown', b.keydown);
		this.surfaceEl._giAttached = true;
	}

	detach () {
		if (!this.surfaceEl || !this.surfaceEl._giAttached)
			return;
		const b = this._bound;
		this.surfaceEl.removeEventListener('pointerdown', b.pointerdown);
		this.surfaceEl.removeEventListener('pointermove', b.pointermove);
		this.surfaceEl.removeEventListener('pointerup', b.pointerup);
		this.surfaceEl.removeEventListener('pointercancel', b.pointercancel);
		this.surfaceEl.removeEventListener('click', b.click, true);
		this.surfaceEl.removeEventListener('keydown', b.keydown);
		this.surfaceEl._giAttached = false;
	}

	_call (name, ...args) {
		const fn = this.opts[name];
		if (typeof fn === 'function')
			return fn(...args);
		return undefined;
	}

	_editing () { return !!this._call('isEditing'); }
	_locked () { return !!this._call('isLocked') || !!this._call('isMobile'); }
	_page () { return this._call('getPage') || null; }
	_selected () { return this._call('getSelected') || null; }
	_announce (text) { this._call('announce', text); }
	_changed () { this._call('onChanged'); }
	_history () { return this._call('getHistory') || this.opts.history || null; }
	_store () { return this._call('getStore') || this.opts.store || null; }

	_onClickCapture (ev) {
		if (!this._suppressClick)
			return;
		this._suppressClick = false;
		ev.stopPropagation();
		ev.preventDefault();
	}

	_cellAt (ev) {
		const page = this._page();
		if (!page || !this.surfaceEl)
			return null;
		const rect = this.surfaceEl.getBoundingClientRect();
		return cellFromPoint({ x: ev.clientX, y: ev.clientY }, page.grid, rect);
	}

	_onPointerDown (ev) {
		if (!this._editing() || this._call('isLocked') || this._call('isMobile'))
			return;
		if (ev.button !== undefined && ev.button !== 0)
			return;
		if (this._call('isPaletteDrag'))
			return;

		const tileEl = ev.target && ev.target.closest ? ev.target.closest('.cb-tile') : null;
		if (!tileEl || !this.surfaceEl.contains(tileEl) || tileEl.classList.contains('cb-tile-ghost'))
			return;
		const page = this._page();
		const tile = page && (page.tiles || []).find((t) => t.id === tileEl.dataset.tileId);
		if (!tile)
			return;

		this._call('select', tile.id, ev);
		const cell = this._cellAt(ev);
		if (!cell)
			return;

		const handleEl = ev.target.closest('.cb-tile__handle');
		const dir = handleEl ? handleEl.dataset.dir : null;
		const start = { x: tile.x, y: tile.y, w: tile.w, h: tile.h };
		const gesture = {
			pointerId: ev.pointerId,
			tileId: tile.id,
			tile,
			mode: dir ? 'resize' : 'move',
			dir,
			start,
			startCell: cell,
			offset: { x: cell.x - start.x, y: cell.y - start.y },
			lastValid: { ...start },
			candidate: { ...start },
			ok: true,
			moved: false,
			began: false,
			changed: false,
		};

		this.gesture = gesture;
		ev.preventDefault();

		if (this.surfaceEl.setPointerCapture) {
			try { this.surfaceEl.setPointerCapture(ev.pointerId); } catch { /* noop */ }
		}
	}

	_onPointerMove (ev) {
		const g = this.gesture;
		if (!g || ev.pointerId !== g.pointerId)
			return;

		const page = this._page();
		if (!page) return;
		const cell = this._cellAt(ev);
		if (!cell) return;

		const result = candidateFromPointer({
			mode: g.mode,
			start: g.start,
			dir: g.dir,
			offset: g.offset,
			pointerCell: cell,
			tiles: page.tiles,
			grid: page.grid,
			tileId: g.tileId,
		});

		if (!result.cell) return;
		g.candidate = result.cell;
		g.ok = result.ok;

		if (result.ok) {
			g.lastValid = { ...result.cell };
			if (result.cell.x !== g.start.x || result.cell.y !== g.start.y || result.cell.w !== g.start.w || result.cell.h !== g.start.h)
				g.moved = true;
			this._call('showGhost', result.cell, { ok: true, text: result.cell.w + '×' + result.cell.h });
			this._call('setSourceDim', g.tileId, true);
		} else {
			this._call('showGhost', result.cell, { ok: false, text: "Doesn't fit" });
			this._call('setSourceDim', g.tileId, true);
		}
		this._announce(result.ok ? '' : "Doesn't fit");
		ev.preventDefault();
	}

	_onPointerUp (ev, cancelled) {
		const g = this.gesture;
		if (!g || ev.pointerId !== g.pointerId)
			return;

		this.gesture = null;
		if (this.surfaceEl.releasePointerCapture) {
			try { this.surfaceEl.releasePointerCapture(ev.pointerId); } catch { /* noop */ }
		}

		this._call('hideGhost');
		this._call('setSourceDim', g.tileId, false);

		const moved = g.moved && !cancelled;
		const changed = moved && (g.lastValid.x !== g.start.x || g.lastValid.y !== g.start.y
			|| g.lastValid.w !== g.start.w || g.lastValid.h !== g.start.h);

		if (!changed) {
			if (!g.ok && moved)
				this._announce("Doesn't fit");
			if (moved)
				this._suppressTrailingClick();
			return;
		}

		const store = this._store();
		const history = this._history();
		const pageId = this._call('getPageId') || (this._page() && this._page().id);
		let success = false;

		if (history) history.begin(g.mode === 'move' ? 'Move tile' : 'Resize tile', null);

		if (g.mode === 'move')
			success = store.moveTile(pageId, g.tileId, g.lastValid.x, g.lastValid.y);
		else
			success = store.resizeTile(pageId, g.tileId, g.lastValid.w, g.lastValid.h);

		if (success) {
			if (history) history.commit();
			const label = g.tile.label || g.tile.type;
			this._announce(g.mode === 'move'
				? `Moved ${label} tile to column ${g.lastValid.x + 1}, row ${g.lastValid.y + 1}`
				: `Resized ${label} tile to ${g.lastValid.w} by ${g.lastValid.h}`);
			this._changed();
		} else {
			if (history) history.cancel();
			this._announce("Doesn't fit");
		}

		this._suppressTrailingClick();
	}

	_suppressTrailingClick () {
		this._suppressClick = true;
		const clear = () => { this._suppressClick = false; };
		if (typeof setTimeout === 'function')
			setTimeout(clear, 80);
	}

	_moveSelected (action) {
		const page = this._page();
		const store = this._store();
		const history = this._history();
		const id = this._selected();
		if (!page || !id) return false;
		const tile = (page.tiles || []).find((t) => t.id === id);
		if (!tile) return false;

		const result = candidateFromKeyboard(tile, action, page.tiles, page.grid);
		if (!result.ok) {
			this._announce("Doesn't fit");
			return false;
		}

		if (history) history.begin(action.type === 'move' ? 'Move tile' : 'Resize tile', null);
		const success = action.type === 'move'
			? store.moveTile(page.id, id, result.cell.x, result.cell.y)
			: store.resizeTile(page.id, id, result.cell.w, result.cell.h);

		if (!success) {
			if (history) history.cancel();
			this._announce("Doesn't fit");
			return false;
		}

		if (history) history.commit();
		const label = tile.label || tile.type;
		if (action.type === 'move')
			this._announce(`Moved ${label} tile to column ${result.cell.x + 1}, row ${result.cell.y + 1}`);
		else
			this._announce(`Resized ${label} tile to ${result.cell.w} by ${result.cell.h}`);
		this._changed();
		return true;
	}

	deleteSelected () {
		const page = this._page();
		const store = this._store();
		const history = this._history();
		const id = this._selected();
		if (!page || !id) return false;
		const tile = (page.tiles || []).find((t) => t.id === id);
		if (!tile) return false;

		const duplicate = this._call('deleteTile', tile, () => {
			const ok = store.removeTile(page.id, id);
			if (ok) {
				if (history) history.commit();
				this._call('select', null);
				this._announce(`Deleted ${tile.label || tile.type} tile`);
				this._changed();
			} else if (history) history.cancel();
			return ok;
		});

		if (typeof duplicate !== 'boolean') {
			if (history) history.begin('Delete tile', null);
			const ok = store.removeTile(page.id, id);
			if (ok) {
				if (history) history.commit();
				this._call('select', null);
				this._announce(`Deleted ${tile.label || tile.type} tile`);
				const undo = this._call('offerUndo');
				if (typeof undo === 'function') undo(history);
				this._changed();
				return true;
			}
			if (history) history.cancel();
		}

		return false;
	}

	duplicateSelected () {
		const page = this._page();
		const store = this._store();
		const history = this._history();
		const id = this._selected();
		if (!page || !id) return false;
		const tile = (page.tiles || []).find((t) => t.id === id);
		if (!tile) return false;

		if (history) history.begin('Duplicate tile', null);
		const added = store.addTile(page.id, {
			...tile,
			id         : undefined,
			label      : (tile.label || tile.type) + ' copy',
			feedback   : JSON.parse(JSON.stringify(tile.feedback || [])),
			actions    : JSON.parse(JSON.stringify(tile.actions || {})),
			value      : JSON.parse(JSON.stringify(tile.value || {})),
			style      : JSON.parse(JSON.stringify(tile.style || {})),
			safety     : JSON.parse(JSON.stringify(tile.safety || {})),
		});
		if (!added) {
			if (history) history.cancel();
			return false;
		}
		if (history) history.commit();
		this._call('select', added.id);
		this._announce(`Duplicated tile to column ${added.x + 1}, row ${added.y + 1}`);
		this._changed();
		return true;
	}

	moveOrder (dir) {
		const page = this._page();
		const store = this._store();
		const history = this._history();
		const id = this._selected();
		if (!page || !id) return false;

		const result = reorderTiles(page.tiles, page.grid, id, dir);
		if (!result || result.changes.length === 0) {
			this._announce(dir < 0 ? 'Already first' : 'Already last');
			return false;
		}

		if (history) history.begin('Reorder tiles', null);
		for (const change of result.changes) {
			if (change.x !== undefined || change.w !== undefined)
				store.updateTile(page.id, change.id, { x: change.x, y: change.y, w: change.w, h: change.h });
		}
		if (history) history.commit();
		this._announce(dir < 0 ? 'Moved earlier' : 'Moved later');
		this._changed();
		return true;
	}

	_onKeyDown (ev) {
		if (isEditableTarget(ev.target))
			return;

		// Run mode: arrows move focus between tiles (roving tabindex).
		if (!this._editing()) {
			if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(ev.key)) {
				const ids = this._call('tileIds') || [];
				if (ids.length === 0) return;
				const active = ev.target && ev.target.closest ? ev.target.closest('.cb-tile') : null;
				let index = active ? ids.indexOf(active.dataset.tileId) : -1;
				const step = (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') ? 1 : -1;
				index = index < 0 ? 0 : Math.min(ids.length - 1, Math.max(0, index + step));
				this._call('focusTile', ids[index]);
				ev.preventDefault();
			}
			return;
		}

		if (this._call('isLocked'))
			return;

		const action = keyAction(ev);
		if (!action)
			return;

		if (action.type === 'move' || action.type === 'resize') {
			ev.preventDefault();
			this._moveSelected(action);
			return;
		}

		if (action.type === 'delete') {
			if (!this._selected()) return;
			ev.preventDefault();
			this.deleteSelected();
			return;
		}

		if (action.type === 'duplicate') {
			if (!this._selected()) return;
			ev.preventDefault();
			this.duplicateSelected();
			return;
		}

		if (action.type === 'undo' || action.type === 'redo') {
			ev.preventDefault();
			const history = this._history();
			if (!history) return;
			const label = action.type === 'undo' ? history.undo() : history.redo();
			if (label) {
				this._announce((action.type === 'undo' ? 'Undo ' : 'Redo ') + label);
				this._changed();
			}
			return;
		}

		if (action.type === 'deselect') {
			ev.preventDefault();
			if (this.gesture) {
				this._onPointerUp({ pointerId: this.gesture.pointerId }, true);
			} else if (this._selected()) {
				this._call('select', null);
			}
			return;
		}

		if (action.type === 'open') {
			if (!this._selected()) return;
			ev.preventDefault();
			this._call('openInspector');
		}
	}

	destroy () {
		this.detach();
		this.surfaceEl = null;
		this.canvasEl = null;
		this.gesture = null;
	}
}

export default GridInteractions;
