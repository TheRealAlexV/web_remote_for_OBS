/**
 * SurfaceStore: versioned store for CtrlBox surface documents.
 *
 * Stored under `ctrlbox.surfaces` as `{ v: 1, ...doc }` via VersionedStore.
 * First run seeds profile "Main" / page "Switcher" with control-surface tiles.
 *
 * pageFromDashboard(wrViewDoc, dashboardId, opts) converts a legacy ViewState
 * dashboard into a surface page without mutating wrViewDoc. Member keys follow
 * js/keys.js: scene keys are sceneUuid or 'scene-name:<name>', input keys are
 * inputUuid or 'input-name:<name>'. opts may carry live metadata to resolve
 * labels: { scenes: [...], inputs: [...], names: { [key]: name }, kinds:
 * { [key]: 'scene' | 'input' } }, plus optional { id, name, grid }.
 */
import { VersionedStore } from '../core/Store.js';
import {
	DEFAULT_GRID,
	newTile,
	newPage,
	newProfile,
	nextId,
	validateDoc,
} from './schema.js';
import { firstFreeSlot, collides, inBounds } from './Grid.js';

export const SURFACE_KEY     = 'ctrlbox.surfaces';
export const SURFACE_VERSION = 1;

function isPlainObject (value) {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function clone (value) {
	if (typeof structuredClone === 'function')
		return structuredClone(value);

	return JSON.parse(JSON.stringify(value));
}

function obsAction (type) {
	return [{ adapter: 'obs', type, params: {} }];
}

function seedDoc () {
	const pvw = newTile('scene', {
		id: 'tile-pvw', x: 0, y: 0, w: 3, h: 3, label: 'PVW',
		actions: { press: obsAction('scene.preview') },
		value: { bind: 'scene.preview' },
	});
	const pgm = newTile('scene', {
		id: 'tile-pgm', x: 3, y: 0, w: 3, h: 3, label: 'PGM',
		actions: { press: obsAction('scene.program') },
		value: { bind: 'scene.program' },
	});
	const cut = newTile('button', {
		id: 'tile-cut', x: 6, y: 0, w: 2, h: 1, label: 'CUT',
		actions: { press: obsAction('switcher.cut') },
	});
	const auto = newTile('button', {
		id: 'tile-auto', x: 8, y: 0, w: 2, h: 1, label: 'AUTO',
		actions: { press: obsAction('switcher.auto') },
	});
	const ftb = newTile('button', {
		id: 'tile-ftb', x: 10, y: 0, w: 2, h: 1, label: 'FTB',
		actions: { press: obsAction('switcher.ftb') },
	});
	const tbar = newTile('tbar', {
		id: 'tile-tbar', x: 10, y: 1, w: 2, h: 2, label: 'T-Bar',
		actions: { press: obsAction('switcher.tbar') },
		value: { bind: 'switcher.tbar' },
	});
	const rec = newTile('toggle', {
		id: 'tile-rec', x: 6, y: 1, w: 2, h: 1, label: 'REC',
		actions: { press: obsAction('record.toggle') },
		value: { bind: 'record.toggle' },
	});
	const stream = newTile('toggle', {
		id: 'tile-stream', x: 8, y: 1, w: 2, h: 1, label: 'STREAM',
		actions: { press: obsAction('stream.toggle') },
		value: { bind: 'stream.toggle' },
	});

	const page = {
		id   : 'page-switcher',
		name : 'Switcher',
		grid : { ...DEFAULT_GRID },
		tiles: [pvw, pgm, cut, auto, ftb, tbar, rec, stream],
	};

	return {
		activeProfile: 'profile-main',
		profiles     : [{
			id        : 'profile-main',
			name      : 'Main',
			activePage: 'page-switcher',
			pages     : [page],
		}],
	};
}

function findPageIn (doc, pageId) {
	for (const profile of doc.profiles || []) {
		for (const page of profile.pages || []) {
			if (page.id === pageId)
				return page;
		}
	}

	return null;
}

function collectIds (doc) {
	const ids = new Set();

	for (const profile of doc.profiles || []) {
		ids.add(profile.id);

		for (const page of profile.pages || []) {
			ids.add(page.id);

			for (const tile of page.tiles || [])
				ids.add(tile.id);
		}
	}

	return ids;
}

function mergeUpdate (base, patch) {
	const out = clone(base);

	for (const [key, value] of Object.entries(patch || {})) {
		if (value === undefined || key === 'id')
			continue;

		if ((key === 'style' || key === 'actions') && isPlainObject(value) && isPlainObject(out[key])) {
			const deep = (target, source) => {
				for (const [k, v] of Object.entries(source)) {
					if (v === undefined)
						continue;

					if (isPlainObject(v) && isPlainObject(target[k]))
						deep(target[k], v);
					else
						target[k] = clone(v);
				}
			};

			deep(out[key], value);
		} else {
			out[key] = clone(value);
		}
	}

	return out;
}

export class SurfaceStore extends VersionedStore {
	constructor (opts = {}) {
		super(SURFACE_KEY, SURFACE_VERSION, seedDoc, null, opts);
		this.issues = [];
	}

	_change (fn) {
		if (this.readOnly)
			return undefined;

		const draft = clone(this.doc);
		const result = fn(draft);

		this.doc = draft;
		this.save();
		return result;
	}

	// --- profiles -----------------------------------------------------------

	profiles () {
		return this.doc.profiles;
	}

	activeProfile () {
		const id = this.doc.activeProfile;
		return (this.doc.profiles || []).find((p) => p.id === id) || null;
	}

	_profile (profileId) {
		if (profileId) {
			const found = (this.doc.profiles || []).find((p) => p.id === profileId);

			if (found)
				return found;
		}

		return this.activeProfile();
	}

	setActiveProfile (id) {
		if (!(this.doc.profiles || []).some((p) => p.id === id))
			return false;

		this._change((draft) => {
			draft.activeProfile = id;
		});

		return true;
	}

	addProfile (name = 'Profile') {
		return this._change((draft) => {
			const ids = collectIds(draft);
			const profile = newProfile(name);
			profile.id = nextId('profile', ids);
			draft.profiles.push(profile);

			if (!draft.activeProfile)
				draft.activeProfile = profile.id;

			return profile;
		});
	}

	removeProfile (id) {
		if ((this.doc.profiles || []).length <= 1)
			return false;

		if (!(this.doc.profiles || []).some((p) => p.id === id))
			return false;

		return this._change((draft) => {
			draft.profiles = draft.profiles.filter((p) => p.id !== id);

			if (draft.activeProfile === id)
				draft.activeProfile = draft.profiles.length ? draft.profiles[0].id : null;

			return true;
		});
	}

	// --- pages --------------------------------------------------------------

	pages (profileId) {
		const profile = this._profile(profileId);
		return profile ? profile.pages : [];
	}

	getPage (pageId, profileId) {
		const profile = this._profile(profileId);

		if (!profile)
			return null;

		return (profile.pages || []).find((p) => p.id === pageId) || null;
	}

	activePage (profileId) {
		const profile = this._profile(profileId);

		if (!profile)
			return null;

		return (profile.pages || []).find((p) => p.id === profile.activePage) || (profile.pages || [])[0] || null;
	}

	setActivePage (pageId, profileId) {
		const profile = this._profile(profileId);

		if (!profile || !(profile.pages || []).some((p) => p.id === pageId))
			return false;

		this._change((draft) => {
			const target = this._profileInDraft(draft, profileId);

			if (target)
				target.activePage = pageId;
		});

		return true;
	}

	_profileInDraft (draft, profileId) {
		const id = profileId || draft.activeProfile;
		return (draft.profiles || []).find((p) => p.id === id) || null;
	}

	addPage (name = 'Page', profileId) {
		return this._change((draft) => {
			const profile = this._profileInDraft(draft, profileId);

			if (!profile)
				throw new Error('No profile available for addPage');

			const ids = collectIds(draft);
			const page = newPage(name);
			page.id = nextId('page', ids);
			profile.pages.push(page);

			if (!profile.activePage)
				profile.activePage = page.id;

			return page;
		});
	}

	// --- tiles --------------------------------------------------------------

	addTile (pageId, tile = {}) {
		let added = null;

		this._change((draft) => {
			const page = findPageIn(draft, pageId);

			if (!page)
				throw new Error('Unknown page: ' + pageId);

			const type = tile && typeof tile.type === 'string' && tile.type !== '' ? tile.type : 'button';
			const ids = collectIds(draft);
			const built = newTile(type, tile);
			built.id = (typeof tile.id === 'string' && tile.id !== '' && !ids.has(tile.id))
				? tile.id
				: nextId(built.type.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'tile', ids);

			const slot = firstFreeSlot(page.tiles, page.grid, { w: built.w, h: built.h });

			if (!slot)
				throw new Error('No free slot for tile ' + built.id);

			built.x = slot.x;
			built.y = slot.y;
			page.tiles.push(built);
			added = built;
		});

		return added;
	}

	moveTile (pageId, tileId, x, y) {
		const nx = Math.floor(Number(x));
		const ny = Math.floor(Number(y));

		if (!Number.isFinite(nx) || !Number.isFinite(ny))
			return false;

		const page = findPageIn(this.doc, pageId);

		if (!page)
			return false;

		const tile = page.tiles.find((t) => t.id === tileId);

		if (!tile)
			return false;

		const cand = { x: nx, y: ny, w: tile.w, h: tile.h, id: tile.id };

		if (!inBounds(cand, page.grid) || collides(page.tiles, cand, page.grid))
			return false;

		this._change((draft) => {
			const p = findPageIn(draft, pageId);
			const t = p.tiles.find((item) => item.id === tileId);
			t.x = nx;
			t.y = ny;
		});

		return true;
	}

	resizeTile (pageId, tileId, w, h) {
		const nw = Math.floor(Number(w));
		const nh = Math.floor(Number(h));

		if (!Number.isFinite(nw) || !Number.isFinite(nh) || nw < 1 || nh < 1)
			return false;

		const page = findPageIn(this.doc, pageId);

		if (!page)
			return false;

		const tile = page.tiles.find((t) => t.id === tileId);

		if (!tile)
			return false;

		const cand = { x: tile.x, y: tile.y, w: nw, h: nh, id: tile.id };

		if (!inBounds(cand, page.grid) || collides(page.tiles, cand, page.grid))
			return false;

		this._change((draft) => {
			const p = findPageIn(draft, pageId);
			const t = p.tiles.find((item) => item.id === tileId);
			t.w = nw;
			t.h = nh;
		});

		return true;
	}

	updateTile (pageId, tileId, patch = {}) {
		let updated = null;

		this._change((draft) => {
			const page = findPageIn(draft, pageId);

			if (!page)
				throw new Error('Unknown page: ' + pageId);

			const index = page.tiles.findIndex((t) => t.id === tileId);

			if (index === -1)
				throw new Error('Unknown tile: ' + tileId);

			const merged = mergeUpdate(page.tiles[index], patch);
			merged.id = tileId;
			page.tiles[index] = merged;
			updated = merged;
		});

		return updated;
	}

	removeTile (pageId, tileId) {
		const page = findPageIn(this.doc, pageId);

		if (!page || !page.tiles.some((t) => t.id === tileId))
			return false;

		this._change((draft) => {
			const p = findPageIn(draft, pageId);
			p.tiles = p.tiles.filter((t) => t.id !== tileId);
		});

		return true;
	}

	// --- import / export ----------------------------------------------------

	exportJSON () {
		return JSON.stringify(this.doc, null, 2);
	}

	importJSON (input) {
		let raw = input;

		if (typeof input === 'string') {
			try {
				raw = JSON.parse(input);
			} catch (err) {
				throw new Error('Invalid surface JSON: ' + (err && err.message ? err.message : 'parse error'));
			}
		}

		const result = validateDoc(raw);

		if (!result.ok) {
			const detail = result.errors.map((e) => (e.path ? e.path + ': ' : '') + e.message).join('; ');
			throw new Error('Invalid surface document: ' + detail);
		}

		this._change((draft) => {
			for (const key of Object.keys(draft))
				delete draft[key];

			Object.assign(draft, result.doc);
		});

		this.issues = result.issues;
		return { doc: this.doc, issues: result.issues };
	}
}

function keyInfo (key, opts) {
	const scenes = Array.isArray(opts.scenes) ? opts.scenes : [];
	const inputs = Array.isArray(opts.inputs) ? opts.inputs : [];
	const names  = isPlainObject(opts.names) ? opts.names : {};
	const kinds  = isPlainObject(opts.kinds) ? opts.kinds : {};

	let kind = kinds[key] || null;
	let name = typeof names[key] === 'string' ? names[key] : null;

	if (typeof key === 'string' && key.startsWith('scene-name:')) {
		kind = kind || 'scene';

		if (!name)
			name = key.slice('scene-name:'.length);
	} else if (typeof key === 'string' && key.startsWith('input-name:')) {
		kind = kind || 'input';

		if (!name)
			name = key.slice('input-name:'.length);
	}

	const sc = scenes.find((s) => s && (s.sceneUuid === key || (s.sceneName && 'scene-name:' + s.sceneName === key)));

	if (sc) {
		kind = kind || 'scene';

		if (!name && sc.sceneName)
			name = sc.sceneName;
	}

	const inp = inputs.find((i) => i && (i.inputUuid === key || (i.inputName && 'input-name:' + i.inputName === key)));

	if (inp) {
		kind = kind || 'input';

		if (!name && inp.inputName)
			name = inp.inputName;
	}

	if (!kind)
		kind = 'scene';

	if (!name)
		name = typeof key === 'string' ? key : String(key);

	return { key, kind, name };
}

export function pageFromDashboard (wrViewDoc, dashboardId, opts = {}) {
	const data = wrViewDoc && wrViewDoc.data && typeof wrViewDoc.data === 'object'
		? wrViewDoc.data
		: wrViewDoc;

	if (!isPlainObject(data) || !Array.isArray(data.dashboards))
		throw new Error('pageFromDashboard: ViewState document has no dashboards');

	const dash = data.dashboards.find((d) => d && d.id === dashboardId);

	if (!dash)
		throw new Error('pageFromDashboard: dashboard "' + dashboardId + '" not found');

	const usedIds = new Set();

	for (const profile of data.profiles || []) {
		if (profile && typeof profile.id === 'string')
			usedIds.add(profile.id);

		for (const page of (profile && profile.pages) || []) {
			if (page && typeof page.id === 'string')
				usedIds.add(page.id);

			for (const tile of (page && page.tiles) || [])
				if (tile && typeof tile.id === 'string')
					usedIds.add(tile.id);
		}
	}

	const grid = { ...DEFAULT_GRID, ...(isPlainObject(opts.grid) ? opts.grid : {}) };
	const pageId = typeof opts.id === 'string' && opts.id !== '' ? opts.id : nextId('page', usedIds);
	const pageName = typeof opts.name === 'string' && opts.name !== '' ? opts.name : (dash.name || 'Dashboard');
	const tiles = [];
	const seenKeys = new Set();
	const items = Array.isArray(dash.items) ? dash.items : [];

	for (const key of items) {
		if (typeof key !== 'string' || key === '' || seenKeys.has(key))
			continue;

		seenKeys.add(key);

		const info = keyInfo(key, opts || {});
		const audio = info.kind === 'input' || info.kind === 'audio';
		let tile;

		if (audio) {
			tile = newTile('fader', {
				id: nextId('tile', usedIds),
				label: info.name,
				value: {
					bind : key,
					write: { adapter: 'obs', type: 'audio.volume', params: { input: key } },
				},
				feedback: [{ adapter: 'obs', type: 'audio.volume' }],
			});
		} else {
			tile = newTile('scene', {
				id: nextId('tile', usedIds),
				label: info.name,
				actions: {
					press: [{ adapter: 'obs', type: 'scene.preview', params: { scene: key } }],
				},
				value : { bind: key },
				feedback: [{ adapter: 'obs', type: 'scene.program' }],
			});
		}

		usedIds.add(tile.id);

		const slot = firstFreeSlot(tiles, grid, { w: tile.w, h: tile.h });

		tile.x = slot ? slot.x : 0;
		tile.y = slot ? slot.y : 0;
		tiles.push(tile);
	}

	return {
		id   : pageId,
		name : pageName,
		grid : clone(grid),
		tiles,
	};
}

export default SurfaceStore;
