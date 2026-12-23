/**
 * Shared tile rendering helpers and pure state derivation.
 *
 * No top-level DOM access: everything here imports cleanly in Node.
 * Tile state contract (documents/ctrlbox-ux.md):
 *   root .cb-tile carries data-state (one of idle|on|armed|holding|success|
 *   error|disabled|locked), data-selected, data-editing, data-tally, plus a
 *   non-colour cue in .cb-tile__badge (ON / PROGRAM / PREVIEW / check / x / !).
 */

export const INTERACTIVE_TYPES = new Set(['button', 'toggle', 'fader', 'knob', 'scene', 'tbar', 'media']);

export const STATE_PRIORITY = ['locked', 'disabled', 'error', 'success', 'holding', 'armed', 'on', 'idle'];

const NUMERIC_FEEDBACK = /(^|\.)(volume|level)$/i;

// Feedback types that represent a boolean on/off condition. Only these (or a
// literal boolean feedback value) may light a non-scene tile; value-style
// feedback (volume/level/stats/HTTP text) keeps feeding value/text only.
const BOOLEAN_FEEDBACK_TYPES = new Set([
	'scene.isProgram',
	'scene.isPreview',
	'stream.active',
	'record.active',
	'record.paused',
	'vcam.active',
	'input.muted',
	'filter.enabled',
	'sceneItem.enabled',
	'studio.enabled',
	'dsk.active',
]);

/** Coerce any feedback value to a boolean. Numbers: non-zero is on. */
export function feedbackTruthy (value) {
	if (value === null || value === undefined)
		return false;
	if (typeof value === 'boolean')
		return value;
	if (typeof value === 'number')
		return Number.isFinite(value) && value !== 0;
	if (typeof value === 'string')
		return value !== '' && value !== '0' && value.toLowerCase() !== 'false' && value.toLowerCase() !== 'off';
	if (Array.isArray(value))
		return value.some((item) => feedbackTruthy(item));
	if (typeof value === 'object')
		return feedbackTruthy(value.enabled ?? value.active ?? value.on ?? value.ok ?? false);
	return !!value;
}

/** Apply a binding's when/equals mapping (UX Feedback tab "when" select). */
export function whenMatches (value, binding = {}) {
	const when = binding && binding.when ? binding.when : 'truthy';
	if (when === 'falsy')
		return !feedbackTruthy(value);
	if (when === 'equals')
		return String(value === undefined || value === null ? '' : value) === String(binding.equals ?? '');
	return feedbackTruthy(value);
}

export function bindingIsNumeric (binding) {
	return !!(binding && typeof binding.type === 'string' && NUMERIC_FEEDBACK.test(binding.type));
}

/**
 * deriveTile(tile, entries, opts)
 *   entries: [{ binding, value }] — one per tile.feedback binding (normalised).
 *   opts: { action: 'idle'|'armed'|'holding'|'success'|'error', locked, disabled, editing }
 * Returns { state, on, value, text, level, tally, tallyState, badge, ... }.
 */
export function deriveTile (tile, entries = [], opts = {}) {
	const list = Array.isArray(entries) ? entries : [];
	let on = false;
	let value = null;
	let level = null;
	let text = null;
	let program = false;
	let preview = false;

	for (const entry of list) {
		if (!entry)
			continue;

		const binding = entry.binding || {};
		const val = entry.value;
		const type = typeof binding.type === 'string' ? binding.type : '';

		if (/isProgram|scene\.program/i.test(type)) {
			program = whenMatches(val, binding);
			continue;
		}
		if (/isPreview|scene\.preview/i.test(type)) {
			preview = whenMatches(val, binding);
			continue;
		}
		if (typeof val === 'number' && Number.isFinite(val)) {
			value = val;
			continue;
		}
		if (Array.isArray(val) && (typeof val[0] === 'number' || Array.isArray(val[0]))) {
			value = Array.isArray(val[0]) ? val[0][0] : val[0];
			level = val;
			continue;
		}
		if (typeof val === 'string' && (binding.apply === 'text' || /status|text|poll/i.test(type))) {
			text = val;
		}

		if (binding.apply === 'value' || bindingIsNumeric(binding)) {
			if (typeof val === 'number' && Number.isFinite(val))
				value = val;
			continue;
		}

		if (whenMatches(val, binding) && (BOOLEAN_FEEDBACK_TYPES.has(type) || typeof val === 'boolean'))
			on = true;
	}

	let tallyState = 'off';

	if (program && preview)
		tallyState = 'both';
	else if (program)
		tallyState = 'program';
	else if (preview)
		tallyState = 'preview';

	const interactive = INTERACTIVE_TYPES.has(tile && tile.type);
	const actionState = opts.action && opts.action !== 'idle' ? opts.action : null;
	// Feedback truthiness drives the rendered state and active flag, while
	// precedence stays locked > disabled > action > feedback. Scene tally keeps
	// its program/preview behaviour; other tiles with program/preview feedback
	// (e.g. a button bound to scene.isPreview) are lit the same way.
	const tallyOn = tallyState !== 'off';
	const feedbackOn = on || tallyOn;
	let state = 'idle';

	if (opts.locked)
		state = 'locked';
	else if (opts.disabled || (tile && tile.inert))
		state = 'disabled';
	else if (actionState)
		state = actionState;
	else if (interactive && feedbackOn)
		state = 'on';

	const stateBadge = state === 'locked' ? 'LOCKED'
		: state === 'disabled' ? 'DISABLED'
		: state === 'holding' ? 'HOLD'
		: state === 'armed' ? 'ARMED'
		: state === 'success' ? '✓'
		: state === 'error' ? '✕'
		: '';
	const tallyBadge = tallyState === 'program' ? 'PROGRAM'
		: tallyState === 'preview' ? 'PREVIEW'
		: tallyState === 'both' ? 'PROGRAM + PREVIEW'
		: stateBadge;

	return {
		state,
		on     : interactive && feedbackOn,
		active : feedbackOn,
		value,
		level,
		text,
		tally  : { program, preview, state: tallyState },
		tallyState,
		badge  : tallyBadge,
	};
}

export function formatNumber (value, step = 0.01) {
	const n = Number(value);
	if (!Number.isFinite(n)) return '';
	const decimals = step >= 1 ? 0 : step >= 0.1 ? 1 : 2;
	return n.toFixed(decimals).replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1');
}

export function sceneBadge (program, preview) {
	if (program && preview)
		return 'PROGRAM + PREVIEW';
	if (program)
		return 'PROGRAM';
	if (preview)
		return 'PREVIEW';
	return '';
}

export function formatSeconds (seconds) {
	const s = Number.isFinite(Number(seconds)) ? Math.max(0, Math.floor(Number(seconds))) : 0;
	const hh = String(Math.floor(s / 3600)).padStart(2, '0');
	const mm = String(Math.floor((s % 3600) / 60)).padStart(2, '0');
	const ss = String(s % 60).padStart(2, '0');
	return `${hh}:${mm}:${ss}`;
}

/** Fixed, dependency-free stroke icons (24px viewBox, currentColor). */
export const ICON_PATHS = {
	play     : 'M7 5l12 7-12 7z',
	stop     : 'M6 6h12v12H6z',
	circle   : 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16z',
	record   : 'M12 5a7 7 0 1 0 0 14 7 7 0 0 0 0-14z',
	volume   : 'M4 9v6h4l5 4V5L8 9H4z',
	mic      : 'M12 4a3 3 0 0 0-3 3v5a3 3 0 0 0 6 0V7a3 3 0 0 0-3-3zM6 12v1a6 6 0 0 0 12 0v-1M12 19v3',
	eye      : 'M2 12s4-7 10-7 10 7 10 7-4 7-10 7-10-7-10-7zM12 9a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
	lock     : 'M7 11V8a5 5 0 0 1 10 0v3M5 11h14v9H5z',
	clock    : 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16zM12 8v4l3 2',
	camera   : 'M4 8h4l2-2h4l2 2h4v11H4zM12 10a3 3 0 1 0 0 6 3 3 0 0 0 0-6z',
	radio    : 'M12 12a1 1 0 1 0 0 .01M8 8a6 6 0 0 0 0 8M16 8a6 6 0 0 1 0 8',
	film     : 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
	type     : 'M5 6h14M12 6v13M9 19h6',
	sliders  : 'M5 7h14M5 17h14M9 5v4M15 15v4',
	grid     : 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
	link     : 'M10 14a4 4 0 0 0 5 0l3-3a4 4 0 0 0-6-6l-1 1M14 10a4 4 0 0 0-5 0l-3 3a4 4 0 0 0 6 6l1-1',
	check    : 'M5 12l4 4 10-10',
	cross    : 'M6 6l12 12M18 6L6 18',
	alert    : 'M12 4l9 16H3zM12 10v4M12 17v.5',
	marker   : 'M4 5h16v6H4zM4 13h10v6H4z',
};

export function iconSvg (doc, name) {
	const key = typeof name === 'string' ? name.trim().toLowerCase() : '';
	if (!key)
		return null;

	const path = ICON_PATHS[key];
	if (!doc)
		return null;
	const svg = doc.createElementNS('http://www.w3.org/2000/svg', 'svg');

	svg.setAttribute('viewBox', '0 0 24 24');
	svg.setAttribute('class', 'cb-tile__glyph');
	svg.setAttribute('aria-hidden', 'true');
	svg.setAttribute('fill', path === 'M7 5l12 7-12 7z' ? 'currentColor' : 'none');
	svg.setAttribute('stroke', 'currentColor');
	svg.setAttribute('stroke-width', '2');
	svg.setAttribute('stroke-linecap', 'round');
	svg.setAttribute('stroke-linejoin', 'round');

	if (path) {
		const p = doc.createElementNS('http://www.w3.org/2000/svg', 'path');
		p.setAttribute('d', path);
		svg.appendChild(p);
	} else {
		const text = doc.createElementNS('http://www.w3.org/2000/svg', 'text');
		text.setAttribute('x', '12');
		text.setAttribute('y', '16');
		text.setAttribute('text-anchor', 'middle');
		text.setAttribute('font-size', '12');
		text.textContent = key.slice(0, 3);
		svg.appendChild(text);
	}

	return svg;
}

export function getDoc (ctx) {
	return (ctx && ctx.document) || globalThis.document || null;
}

export function makeEl (ctx, tag, className, text) {
	const doc = getDoc(ctx);

	if (!doc)
		throw new Error('Tile rendering needs a DOM (create() is browser-only)');

	const node = doc.createElement(tag);

	if (className)
		node.className = className;
	if (text !== undefined && text !== null)
		node.textContent = String(text);
	return node;
}

/** Render the icon element for a tile (called when icon changes). */
export function renderIcon (ctx, iconEl, name) {
	const doc = getDoc(ctx);

	if (!iconEl || !doc)
		return;

	iconEl.textContent = '';
	const svg = iconSvg(doc, name);

	if (svg)
		iconEl.appendChild(svg);
	else if (name)
		iconEl.textContent = String(name);
}

/**
 * Create the common tile shell. Returns { root, hit, parts, bindPress }.
 * `hit` is a real <button> for interactive tiles, or null for read-only ones
 * (monitor/label/status/meter render a div body).
 */
export function createShell (tile, ctx, opts = {}) {
	const doc = getDoc(ctx);
	const interactive = opts.interactive === true
		|| (opts.interactive !== false && INTERACTIVE_TYPES.has(tile.type));
	const root = doc.createElement('div');

	root.className = 'cb-tile cb-tile--' + tile.type;
	root.dataset.tileId = tile.id;
	root.dataset.type = tile.type;
	root.dataset.state = 'idle';

	const body = doc.createElement(interactive ? 'button' : 'div');
	body.className = 'cb-tile__hit' + (interactive ? '' : ' cb-tile__hit--static');

	if (interactive) {
		body.type = 'button';
		body.dataset.tileHit = '1';
	}

	const iconEl = doc.createElement('span');
	iconEl.className = 'cb-tile__icon';
	iconEl.setAttribute('aria-hidden', 'true');

	const labelEl = doc.createElement('span');
	labelEl.className = 'cb-tile__label';

	const badgeEl = doc.createElement('span');
	badgeEl.className = 'cb-tile__badge';

	const progressEl = doc.createElement('span');
	progressEl.className = 'cb-tile__progress';
	progressEl.setAttribute('aria-hidden', 'true');

	const content = doc.createElement('span');
	content.className = 'cb-tile__content cb-tile__content--' + tile.type;

	body.appendChild(content);
	content.appendChild(iconEl);
	content.appendChild(labelEl);
	content.appendChild(badgeEl);
	body.appendChild(progressEl);
	root.appendChild(body);
	root.appendChild(progressEl);

	const parts = { root, body, content, iconEl, labelEl, badgeEl, progressEl };

	labelEl.textContent = tile.label || '';

	if (tile.icon)
		renderIcon(ctx, iconEl, tile.icon);

	if (interactive && ctx && typeof ctx.pressStart === 'function') {
		body.addEventListener('pointerdown', (ev) => {
			if (ctx.isEditing && ctx.isEditing()) return;
			if (body.setPointerCapture) {
				try { body.setPointerCapture(ev.pointerId); } catch {}
			}
			ctx.pressStart(tile, ev);
		});
		body.addEventListener('pointerup', (ev) => {
			if (ctx.isEditing && ctx.isEditing()) return;
			ctx.pressEnd(tile, ev);
		});
		body.addEventListener('pointercancel', (ev) => {
			if (ctx.isEditing && ctx.isEditing()) return;
			ctx.pressEnd(tile, ev, true);
		});
		body.addEventListener('click', (ev) => {
			if (ctx.isEditing && ctx.isEditing())
				return;
			if (ctx.activate) ctx.activate(tile, ev);
		});
	} else if (!interactive && ctx && ctx.activate && opts.clickable) {
		body.addEventListener('click', (ev) => {
			if (ctx.isEditing && ctx.isEditing())
				return;
			if (ctx.activate) ctx.activate(tile, ev);
		});
	}

	return { root, hit: interactive ? body : null, parts, interactive };
}

/** Apply derived state to the common shell parts. */
export function applyShell (ctx, shell, tile, derived, opts = {}) {
	const { root, hit, parts } = shell;
	const state = derived && derived.state ? derived.state : 'idle';

	root.dataset.state = state;
	root.dataset.tally = derived && derived.tallyState ? derived.tallyState : 'off';
	root.dataset.stylePreset = (tile.style && tile.style.preset) || 'default';
	root.dataset.styleSize = (tile.style && tile.style.size) || 'md';

	if (derived && derived.label !== undefined && derived.label !== null)
		parts.labelEl.textContent = String(derived.label);
	else
		parts.labelEl.textContent = tile.label || '';

	if (tile.icon !== shell._icon) {
		shell._icon = tile.icon;
		renderIcon(ctx, parts.iconEl, tile.icon);
	}

	parts.iconEl.hidden = !tile.icon;

	const badge = derived && derived.badge ? String(derived.badge) : '';

	if (parts.badgeEl.textContent !== badge)
		parts.badgeEl.textContent = badge;

	parts.badgeEl.hidden = !badge;

	if (hit) {
		if (tile.type === 'toggle' || tile.type === 'scene' || tile.type === 'media' || tile.type === 'button') {
			if (derived && (tile.type === 'toggle' || tile.type === 'scene') && derived.on)
				hit.setAttribute('aria-pressed', 'true');
			else
				hit.removeAttribute('aria-pressed');
		}
		if (state === 'disabled' || state === 'locked')
			hit.setAttribute('aria-disabled', 'true');
		else
			hit.removeAttribute('aria-disabled');
	}

	if (state === 'disabled' || state === 'locked') {
		root.dataset.disabled = 'true';
	} else {
		delete root.dataset.disabled;
	}

	if (derived && derived.holdMs)
		root.style.setProperty('--cb-hold-ms', Math.max(0, Number(derived.holdMs)) + 'ms');
	else
		root.style.removeProperty('--cb-hold-ms');

	if (opts.editing !== undefined)
		root.dataset.editing = opts.editing ? 'true' : 'false';

	return root;
}

export function applySelection (root, selected) {
	if (selected)
		root.dataset.selected = 'true';
	else
		delete root.dataset.selected;
}

export default {
	INTERACTIVE_TYPES,
	STATE_PRIORITY,
	feedbackTruthy,
	whenMatches,
	bindingIsNumeric,
	deriveTile,
	sceneBadge,
	formatSeconds,
	createShell,
	applyShell,
	applySelection,
	iconSvg,
	renderIcon,
	makeEl,
};
