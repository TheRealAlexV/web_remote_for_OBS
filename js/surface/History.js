/**
 * History: snapshot-based undo/redo for surface edits.
 *
 * constructor(getState, setState, { max = 100 })
 *   getState() returns the current state (cloned with structuredClone).
 *   setState(state) installs a snapshot.
 *
 * begin(label, coalesceKey?)  capture the "before" snapshot
 * commit()                    push an undo entry (no-op if state unchanged)
 * cancel()                    drop the pending gesture
 * undo() / redo()             restore snapshots; returns the label or null
 * canUndo / canRedo           getters
 *
 * Coalescing: consecutive commits with the same key (coalesceKey, or label
 * when coalesceKey is omitted) merge into the previous entry, so a drag is one
 * undo step. Pass coalesceKey === null to disable coalescing for that gesture.
 * A new commit clears the redo stack. Entries are capped at `max` (default 100),
 * oldest dropped first.
 */

function clone (value) {
	if (typeof structuredClone === 'function')
		return structuredClone(value);

	return JSON.parse(JSON.stringify(value));
}

function same (a, b) {
	if (a === b)
		return true;

	try {
		return JSON.stringify(a) === JSON.stringify(b);
	} catch {
		return false;
	}
}

export class History {
	constructor (getState, setState, opts = {}) {
		if (typeof getState !== 'function' || typeof setState !== 'function')
			throw new TypeError('History requires getState and setState functions');

		this._get  = getState;
		this._set  = setState;
		this.max   = Number.isInteger(opts.max) && opts.max > 0 ? opts.max : 100;
		this._undo = [];
		this._redo = [];
		this._pending = null;
	}

	begin (label = 'edit', coalesceKey) {
		if (this._pending)
			return this._pending;

		this._pending = {
			label: String(label ?? 'edit'),
			key  : coalesceKey !== undefined ? coalesceKey : String(label ?? 'edit'),
			before: clone(this._get()),
		};

		return this._pending;
	}

	commit () {
		const pending = this._pending;
		this._pending = null;

		if (!pending)
			return false;

		const after = clone(this._get());

		if (same(pending.before, after))
			return false;

		const top = this._undo[this._undo.length - 1];

		if (top && pending.key !== null && top.key === pending.key) {
			top.after = after;
		} else {
			this._undo.push({
				label : pending.label,
				key   : pending.key,
				before: pending.before,
				after : after,
			});

			if (this._undo.length > this.max)
				this._undo.splice(0, this._undo.length - this.max);
		}

		this._redo = [];
		return true;
	}

	cancel () {
		this._pending = null;
	}

	get canUndo () {
		return this._undo.length > 0;
	}

	get canRedo () {
		return this._redo.length > 0;
	}

	undo () {
		if (this._pending)
			this.cancel();

		const entry = this._undo.pop();

		if (!entry)
			return null;

		this._redo.push(entry);
		this._set(clone(entry.before));
		return entry.label;
	}

	redo () {
		if (this._pending)
			this.cancel();

		const entry = this._redo.pop();

		if (!entry)
			return null;

		this._undo.push(entry);
		this._set(clone(entry.after));
		return entry.label;
	}

	clear () {
		this._undo = [];
		this._redo = [];
		this._pending = null;
	}

	get depth () {
		return this._undo.length;
	}
}

export default History;
