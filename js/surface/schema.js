/**
 * CtrlBox surface document model (schema v1).
 *
 * Shape:
 *   {
 *     v: 1,
 *     activeProfile: <profile id>,
 *     profiles: [{
 *       id, name, activePage: <page id>,
 *       pages: [{
 *         id, name,
 *         grid: { cols: 12, rowH: 64, gap: 8 },
 *         tiles: [{
 *           id, type, x, y, w, h,
 *           label, icon, style,
 *           safety: { confirm: 'twoClick' | 'hold' | 'none', lockable: bool },
 *           actions: { press: [], release: [], long: [] },
 *           value: { bind, write },
 *           feedback: []
 *         }]
 *       }]
 *     }]
 *   }
 *
 * Tile types are declared in TILE_TYPES. Documents containing an unknown tile
 * type are accepted: the tile is kept and flagged `inert: true` instead of
 * being dropped, so a newer build's tile survives a round-trip through an
 * older one. IDs are unique across the document; nextId() / newId() generate
 * deterministic IDs without randomness.
 */

export const DEFAULT_GRID = { cols: 12, rowH: 64, gap: 8 };

export const TILE_TYPES = {
	button : { label: 'Button',  defaultSize: { w: 2, h: 1 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
	toggle : { label: 'Toggle',  defaultSize: { w: 2, h: 1 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
	fader  : { label: 'Fader',   defaultSize: { w: 1, h: 3 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
	knob   : { label: 'Knob',    defaultSize: { w: 2, h: 2 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
	meter  : { label: 'Meter',   defaultSize: { w: 1, h: 3 }, interactive: false, safety: { confirm: 'none',     lockable: false } },
	scene  : { label: 'Scene',   defaultSize: { w: 3, h: 2 }, interactive: true,  safety: { confirm: 'twoClick', lockable: true  } },
	monitor: { label: 'Monitor', defaultSize: { w: 4, h: 3 }, interactive: false, safety: { confirm: 'none',     lockable: false } },
	label  : { label: 'Label',   defaultSize: { w: 3, h: 1 }, interactive: false, safety: { confirm: 'none',     lockable: false } },
	status : { label: 'Status',  defaultSize: { w: 2, h: 1 }, interactive: false, safety: { confirm: 'none',     lockable: false } },
	tbar   : { label: 'T-Bar',   defaultSize: { w: 1, h: 4 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
	timer  : { label: 'Timer',   defaultSize: { w: 2, h: 1 }, interactive: false, safety: { confirm: 'none',     lockable: false } },
	media  : { label: 'Media',   defaultSize: { w: 3, h: 2 }, interactive: true,  safety: { confirm: 'none',     lockable: false } },
};

const CONFIRM_MODES = ['twoClick', 'hold', 'none'];
const ACTION_KEYS = ['press', 'release', 'long'];

let idCounter = 0;

function isPlainObject (value) {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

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

export function newId (prefix = 'id') {
	idCounter += 1;
	return prefix + '-' + idCounter;
}

/**
 * nextId(prefix, existing): lowest-numbered `<prefix>-N` not present in
 * `existing` (array or Set of ids). Deterministic and collision free.
 */
export function nextId (prefix = 'id', existing = []) {
	const used = existing instanceof Set ? existing : new Set(Array.isArray(existing) ? existing : []);

	for (let n = 1; ; n++) {
		const id = prefix + '-' + n;

		if (!used.has(id))
			return id;
	}
}

function mergePlain (base, patch) {
	const out = isPlainObject(base) ? clone(base) : {};

	if (!isPlainObject(patch))
		return out;

	for (const [key, value] of Object.entries(patch)) {
		if (value === undefined)
			continue;

		if (isPlainObject(value) && isPlainObject(out[key]))
			out[key] = mergePlain(out[key], value);
		else
			out[key] = clone(value);
	}

	return out;
}

function normalizeActions (raw, path, issues) {
	const out = { press: [], release: [], long: [] };

	if (raw === undefined)
		return out;

	if (!isPlainObject(raw)) {
		issues.push({ path, code: 'actions-type', severity: 'warn', message: 'actions must be an object; reset to empty lists' });
		return out;
	}

	for (const key of ACTION_KEYS) {
		if (raw[key] === undefined)
			continue;

		if (!Array.isArray(raw[key])) {
			issues.push({ path: path + '.' + key, code: 'actions-list', severity: 'warn', message: 'action list must be an array; reset to []' });
			continue;
		}

		out[key] = clone(raw[key]);
	}

	return out;
}

export function newTile (type, overrides = {}) {
	const tileType = typeof type === 'string' && type !== '' ? type : 'button';
	const meta = TILE_TYPES[tileType];
	const size = meta && meta.defaultSize ? meta.defaultSize : { w: 2, h: 1 };
	const safety = meta && meta.safety ? meta.safety : { confirm: 'none', lockable: false };

	const base = {
		id      : nextId(tileType),
		type    : tileType,
		x       : 0,
		y       : 0,
		w       : size.w,
		h       : size.h,
		label   : meta ? meta.label : tileType,
		icon    : null,
		style   : {},
		safety  : { confirm: safety.confirm, lockable: safety.lockable },
		actions : { press: [], release: [], long: [] },
		value   : { bind: null, write: null },
		feedback: [],
	};

	if (!isPlainObject(overrides))
		return base;

	const out = { ...base };

	for (const [key, value] of Object.entries(overrides)) {
		if (value === undefined)
			continue;

		if (key === 'style' || key === 'safety' || key === 'actions' || key === 'value')
			out[key] = mergePlain(base[key], value);
		else if (key === 'feedback')
			out[key] = clone(value);
		else
			out[key] = clone(value);
	}

	if (out.type !== tileType)
		out.type = tileType;

	return out;
}

export function newPage (name = 'Page') {
	return {
		id   : nextId('page'),
		name : typeof name === 'string' && name !== '' ? name : 'Page',
		grid : { ...DEFAULT_GRID },
		tiles: [],
	};
}

export function newProfile (name = 'Profile') {
	return {
		id        : nextId('profile'),
		name      : typeof name === 'string' && name !== '' ? name : 'Profile',
		activePage: null,
		pages     : [],
	};
}

function normalizeTile (raw, path, seenIds, issues, fail) {
	if (!isPlainObject(raw)) {
		fail(path, 'tile must be an object');
		return null;
	}

	if (typeof raw.type !== 'string' || raw.type === '') {
		fail(path + '.type', 'tile.type must be a non-empty string');
		return null;
	}

	const type = raw.type;
	const meta = TILE_TYPES[type];
	const defaultSize = meta ? meta.defaultSize : { w: 2, h: 1 };
	const defaultSafety = meta ? meta.safety : { confirm: 'none', lockable: false };

	let id = raw.id;

	if (typeof id !== 'string' || id === '' || seenIds.has(id)) {
		const prefix = type.replace(/[^a-z0-9]+/gi, '-').toLowerCase() || 'tile';
		id = nextId(prefix, seenIds);
		issues.push({
			path,
			code     : 'tile-id',
			severity : 'warn',
			message  : typeof raw.id === 'string' && raw.id !== '' ? 'duplicate tile id regenerated' : 'missing tile id generated',
		});
	}

	seenIds.add(id);

	const normInt = (value, min, fallback, field) => {
		const n = Number(value);

		if (value !== undefined && (!Number.isFinite(n) || n < min || Math.floor(n) !== n)) {
			issues.push({ path: path + '.' + field, code: 'tile-number', severity: 'warn', message: field + ' must be an integer >= ' + min + '; using ' + fallback });
			return fallback;
		}

		return value === undefined ? fallback : n;
	};

	const x = normInt(raw.x, 0, 0, 'x');
	const y = normInt(raw.y, 0, 0, 'y');
	const w = normInt(raw.w, 1, defaultSize.w, 'w');
	const h = normInt(raw.h, 1, defaultSize.h, 'h');

	let confirm = defaultSafety.confirm;

	if (raw.safety && isPlainObject(raw.safety) && raw.safety.confirm !== undefined) {
		if (CONFIRM_MODES.includes(raw.safety.confirm))
			confirm = raw.safety.confirm;
		else
			issues.push({ path: path + '.safety.confirm', code: 'safety-confirm', severity: 'warn', message: 'unknown confirm mode; using ' + defaultSafety.confirm });
	}

	let lockable = defaultSafety.lockable;

	if (raw.safety && isPlainObject(raw.safety) && raw.safety.lockable !== undefined)
		lockable = raw.safety.lockable === true;

	const style = isPlainObject(raw.style) ? clone(raw.style) : {};

	if (raw.style !== undefined && !isPlainObject(raw.style))
		issues.push({ path: path + '.style', code: 'style-type', severity: 'warn', message: 'style must be an object; reset to {}' });

	const actions = normalizeActions(raw.actions, path + '.actions', issues);

	let value = { bind: null, write: null };

	if (isPlainObject(raw.value)) {
		value = {
			bind : raw.value.bind !== undefined ? clone(raw.value.bind) : null,
			write: raw.value.write !== undefined ? clone(raw.value.write) : null,
		};
	} else if (raw.value !== undefined) {
		issues.push({ path: path + '.value', code: 'value-type', severity: 'warn', message: 'value must be an object; reset to {bind:null, write:null}' });
	}

	let feedback = [];

	if (Array.isArray(raw.feedback))
		feedback = clone(raw.feedback);
	else if (raw.feedback !== undefined)
		issues.push({ path: path + '.feedback', code: 'feedback-type', severity: 'warn', message: 'feedback must be an array; reset to []' });

	// MIDI bindings live on the tile as tile.input = { midi: { channel, type, number } }.
	// Only the known shape is kept; other input fields are dropped like any unknown field.
	let inputMidi = null;

	if (isPlainObject(raw.input) && isPlainObject(raw.input.midi)) {
		const m = raw.input.midi;
		const type = m.type === 'note' || m.type === 'cc' ? m.type : null;
		const channel = Number(m.channel);
		const number = Number(m.number);
		const okChannel = Number.isInteger(channel) && channel >= 1 && channel <= 16;
		const okNumber = Number.isInteger(number) && number >= 0 && number <= 127;
		if (type && okChannel && okNumber)
			inputMidi = { channel, type, number };
		else
			issues.push({ path: path + '.input.midi', code: 'midi-binding', severity: 'warn', message: 'invalid MIDI binding dropped' });
	}

	const tile = {
		id,
		type,
		x, y, w, h,
		label   : typeof raw.label === 'string' ? raw.label : (meta ? meta.label : type),
		icon    : typeof raw.icon === 'string' ? raw.icon : null,
		style,
		safety  : { confirm, lockable },
		actions,
		value,
		feedback,
	};

	if (inputMidi)
		tile.input = { midi: inputMidi };

	if (meta)
		tile.inert = false;
	else {
		tile.inert = true;
		issues.push({
			path,
			code    : 'unknown-tile-type',
			severity: 'warn',
			message : 'unknown tile type "' + type + '" preserved as inert',
		});
	}

	return tile;
}

/**
 * validateDoc(input) -> { ok, doc, issues, errors }
 *
 * Structural failures (not an object, missing/non-array profiles, non-object
 * profile/page/tile, tile without a type, unsupported newer version) reject
 * the document: ok=false, doc=null, errors non-empty. Everything else is
 * normalised in place with issues reported. Unknown tile types are kept and
 * marked inert. Unknown extra fields are dropped.
 */
export function validateDoc (input) {
	const issues = [];
	const errors = [];

	const fail = (path, message) => {
		errors.push({ path, message });
	};

	if (!isPlainObject(input)) {
		fail('', 'document must be a JSON object');
		return { ok: false, doc: null, issues, errors };
	}

	if (input.v !== undefined && input.v !== 1) {
		if (typeof input.v === 'number' && input.v > 1) {
			fail('v', 'unsupported schema version ' + input.v + ' (this build reads v1)');
			return { ok: false, doc: null, issues, errors };
		}

		issues.push({ path: 'v', code: 'version', severity: 'warn', message: 'missing or invalid v; normalized to 1' });
	}

	if (!Array.isArray(input.profiles)) {
		fail('profiles', 'profiles must be an array');
		return { ok: false, doc: null, issues, errors };
	}

	const seenIds = new Set();
	const ensureId = (rawId, prefix, path) => {
		let id = rawId;

		if (typeof id !== 'string' || id === '' || seenIds.has(id)) {
			id = nextId(prefix, seenIds);
			issues.push({
				path,
				code     : 'id',
				severity : 'warn',
				message  : typeof rawId === 'string' && rawId !== '' ? 'duplicate id regenerated' : 'missing id generated',
			});
		}

		seenIds.add(id);
		return id;
	};

	const profiles = [];

	input.profiles.forEach((rawProfile, pi) => {
		const pPath = 'profiles[' + pi + ']';

		if (!isPlainObject(rawProfile)) {
			fail(pPath, 'profile must be an object');
			return;
		}

		const profile = {
			id        : ensureId(rawProfile.id, 'profile', pPath + '.id'),
			name      : typeof rawProfile.name === 'string' && rawProfile.name !== '' ? rawProfile.name : 'Profile',
			activePage: null,
			pages     : [],
		};

		if (rawProfile.pages !== undefined && !Array.isArray(rawProfile.pages)) {
			fail(pPath + '.pages', 'pages must be an array');
			return;
		}

		const rawPages = Array.isArray(rawProfile.pages) ? rawProfile.pages : [];

		rawPages.forEach((rawPage, gi) => {
			const gPath = pPath + '.pages[' + gi + ']';

			if (!isPlainObject(rawPage)) {
				fail(gPath, 'page must be an object');
				return;
			}

			const page = {
				id   : ensureId(rawPage.id, 'page', gPath + '.id'),
				name : typeof rawPage.name === 'string' && rawPage.name !== '' ? rawPage.name : 'Page',
				grid : { ...DEFAULT_GRID },
				tiles: [],
			};

			if (isPlainObject(rawPage.grid)) {
				const g = rawPage.grid;
				const num = (value, min, fallback, field, integer) => {
					const n = Number(value);
					const okNum = Number.isFinite(n) && n >= min && (!integer || Math.floor(n) === n);

					if (value !== undefined && !okNum) {
						issues.push({ path: gPath + '.grid.' + field, code: 'grid', severity: 'warn', message: 'invalid grid.' + field + '; using ' + fallback });
						return fallback;
					}

					return value === undefined ? fallback : n;
				};

				page.grid = {
					cols: num(g.cols, 1, DEFAULT_GRID.cols, 'cols', true),
					rowH: num(g.rowH, 1, DEFAULT_GRID.rowH, 'rowH', false),
					gap : num(g.gap, 0, DEFAULT_GRID.gap, 'gap', false),
				};
			} else if (rawPage.grid !== undefined) {
				issues.push({ path: gPath + '.grid', code: 'grid', severity: 'warn', message: 'grid must be an object; using defaults' });
			}

			if (rawPage.tiles !== undefined && !Array.isArray(rawPage.tiles)) {
				fail(gPath + '.tiles', 'tiles must be an array');
				return;
			}

			const rawTiles = Array.isArray(rawPage.tiles) ? rawPage.tiles : [];

			rawTiles.forEach((rawTile, ti) => {
				const tile = normalizeTile(rawTile, gPath + '.tiles[' + ti + ']', seenIds, issues, fail);

				if (tile)
					page.tiles.push(tile);
			});

			profile.pages.push(page);
		});

		const pageIds = profile.pages.map((p) => p.id);

		if (typeof rawProfile.activePage === 'string' && pageIds.includes(rawProfile.activePage)) {
			profile.activePage = rawProfile.activePage;
		} else {
			if (pageIds.length > 0 && rawProfile.activePage !== undefined && rawProfile.activePage !== null)
				issues.push({ path: pPath + '.activePage', code: 'active-page', severity: 'warn', message: 'activePage does not match a page; using first page' });

			profile.activePage = pageIds.length > 0 ? pageIds[0] : null;
		}

		profiles.push(profile);
	});

	if (errors.length > 0)
		return { ok: false, doc: null, issues, errors };

	const profileIds = profiles.map((p) => p.id);
	let activeProfile = null;

	if (typeof input.activeProfile === 'string' && profileIds.includes(input.activeProfile)) {
		activeProfile = input.activeProfile;
	} else {
		if (profiles.length > 0 && input.activeProfile !== undefined && input.activeProfile !== null)
			issues.push({ path: 'activeProfile', code: 'active-profile', severity: 'warn', message: 'activeProfile does not match a profile; using first profile' });

		activeProfile = profileIds.length > 0 ? profileIds[0] : null;
	}

	return {
		ok  : true,
		doc : { v: 1, activeProfile, profiles },
		issues,
		errors: [],
	};
}

export default {
	TILE_TYPES,
	DEFAULT_GRID,
	newId,
	nextId,
	newTile,
	newPage,
	newProfile,
	validateDoc,
};
