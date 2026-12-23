/**
 * VersionedStore: one versioned JSON document under one storage key.
 *
 * No top-level browser access, so Node tests import this directly. Storage is
 * injectable (`opts.storage`, defaults to globalThis.localStorage lazily).
 *
 * Rules:
 * - broken stored JSON is copied to `<key>.broken` and the store starts from
 *   defaults; the bad value is never silently overwritten without a backup.
 * - a stored `v` newer than this store's version puts the store in read-only
 *   mode: the loaded document is returned untouched and save()/update() never
 *   write.
 * - older documents pass through `migrate(oldDoc, oldV)` when supplied; the
 *   result is normalised back to a plain object.
 * - save() always writes `{ v: <version>, ...doc }`.
 * - update(fn) hands fn a structuredClone draft, then saves the draft.
 */

function clone (value) {
	if (value === undefined)
		return undefined;

	if (typeof structuredClone === 'function') {
		try {
			return structuredClone(value);
		} catch {}
	}

	return JSON.parse(JSON.stringify(value));
}

export class VersionedStore {
	constructor (key, version, defaults, migrate, opts = {}) {
		this.key        = key;
		this.version    = version;
		this._defaults  = defaults;
		this._migrate   = typeof migrate === 'function' ? migrate : null;
		this._storage   = opts.storage; // undefined = resolve globalThis.localStorage lazily
		this._readOnly  = false;
		this.save_failed = false;
		this.broken      = false;
		this.doc         = this._defaultsDoc();
		this.load();
	}

	_defaultsDoc () {
		const base = typeof this._defaults === 'function' ? this._defaults() : clone(this._defaults);
		const doc = (base && typeof base === 'object' && !Array.isArray(base)) ? base : {};

		if (Object.prototype.hasOwnProperty.call(doc, 'v'))
			delete doc.v;

		return doc;
	}

	_storage_get () {
		if (this._storage !== undefined)
			return this._storage;

		try {
			return globalThis.localStorage || null;
		} catch {
			return null;
		}
	}

	_backupRaw (raw) {
		const storage = this._storage_get();

		if (!storage)
			return;

		try {
			storage.setItem(this.key + '.broken', raw);
		} catch {}
	}

	load () {
		const storage = this._storage_get();
		this._readOnly = false;
		this.broken    = false;

		let raw = null;

		try {
			raw = storage ? storage.getItem(this.key) : null;
		} catch {
			raw = null;
		}

		if (raw === null || raw === undefined) {
			this.doc = this._defaultsDoc();
			return this.doc;
		}

		let parsed;

		try {
			parsed = JSON.parse(raw);
		} catch {
			this._backupRaw(raw);
			this.broken = true;
			this.doc    = this._defaultsDoc();
			return this.doc;
		}

		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			this._backupRaw(raw);
			this.broken = true;
			this.doc    = this._defaultsDoc();
			return this.doc;
		}

		const oldV = typeof parsed.v === 'number' && Number.isFinite(parsed.v) ? parsed.v : 0;
		const rest = clone(parsed);

		if (Object.prototype.hasOwnProperty.call(rest, 'v'))
			delete rest.v;

		// Newer document from a future build: never write, return it as loaded.
		if (oldV > this.version) {
			this._readOnly = true;
			this.doc       = rest;
			return this.doc;
		}

		let next = rest;

		if (this._migrate) {
			try {
				next = this._migrate(clone(rest), oldV);
			} catch {
				next = rest;
			}
		}

		if (!next || typeof next !== 'object' || Array.isArray(next))
			next = this._defaultsDoc();

		this.doc = next;
		return this.doc;
	}

	save () {
		if (this._readOnly)
			return false;

		const storage = this._storage_get();

		if (!storage)
			return false;

		try {
			storage.setItem(this.key, JSON.stringify({ v: this.version, ...this.doc }));
			this.save_failed = false;
			return true;
		} catch {
			this.save_failed = true;
			return false;
		}
	}

	get () {
		return this.doc;
	}

	update (fn) {
		if (this._readOnly || typeof fn !== 'function')
			return this.doc;

		const draft = clone(this.doc);
		fn(draft);

		if (!draft || typeof draft !== 'object' || Array.isArray(draft))
			return this.doc;

		this.doc = draft;
		this.save();
		return this.doc;
	}

	get readOnly () {
		return this._readOnly;
	}
}

export default VersionedStore;
