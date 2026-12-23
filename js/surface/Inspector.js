/**
 * Inspector: property form built from ActionRegistry.describe() metadata.
 *
 * Tabs: Label, Style, Action (Press / Release / Long press sub-tabs), Feedback,
 * Safety. Footer: Test, Duplicate, Delete, Move earlier/later (mobile layout
 * fallback). Pure model builders (buildInspectorModel, buildAction,
 * buildBinding, paramFields) are exported for Node tests; no top-level DOM
 * access.
 */
import { TILE_TYPES } from './schema.js';
import { bindingLabel } from '../input/Midi.js';

export const CONFIRM_LABELS = [
	{ value: 'none', label: 'None' },
	{ value: 'twoClick', label: 'Two-click (3 s)' },
	{ value: 'hold', label: 'Hold 600 ms' },
];

export const STYLE_PRESETS = [
	{ value: 'default', label: 'Default' },
	{ value: 'accent', label: 'Accent' },
	{ value: 'danger-outline', label: 'Danger outline' },
];

export const STYLE_SIZES = [
	{ value: 'sm', label: 'Small' },
	{ value: 'md', label: 'Medium' },
	{ value: 'lg', label: 'Large' },
];

export const MONITOR_SOURCE_OPTIONS = [
	{ value: 'program', label: 'Program' },
	{ value: 'preview', label: 'Preview' },
	{ value: 'custom', label: 'Custom source…' },
];

/**
 * Classify a monitor tile's persisted source binding (style.source plus the
 * legacy aliases accepted by MonitorTile.resolveMonitorSource) into the
 * Inspector's program | preview | custom choice.
 */
export function normalizeMonitorSourceChoice (tile) {
	const style = (tile && typeof tile === 'object' && tile.style && typeof tile.style === 'object') ? tile.style : {};
	let raw = style.source;
	if (raw === undefined || raw === null) {
		if (style.monitorSource !== undefined)
			raw = style.monitorSource;
		else if (tile && tile.monitor && typeof tile.monitor === 'object' && tile.monitor.source !== undefined)
			raw = tile.monitor.source;
		else if (tile && tile.source !== undefined)
			raw = tile.source;
	}
	raw = typeof raw === 'string' ? raw.trim() : '';
	if (raw === 'preview')
		return { choice: 'preview', name: '' };
	if (raw === 'program' || raw === '')
		return { choice: 'program', name: '' };
	return { choice: 'custom', name: raw };
}

/** Build the tile patch for a chosen monitor source (null when custom name is empty). */
export function monitorSourcePatch (tile, choice, name) {
	if (choice === 'custom') {
		const trimmed = String(name === undefined || name === null ? '' : name).trim();
		if (!trimmed)
			return null;
		return { style: { source: trimmed } };
	}
	return { style: { source: choice === 'preview' ? 'preview' : 'program' } };
}

export const WHEN_OPTIONS = [
	{ value: 'truthy', label: 'Value is true' },
	{ value: 'falsy', label: 'Value is false' },
	{ value: 'equals', label: 'Value equals…' },
];

export const APPLY_OPTIONS = [
	{ value: 'state', label: 'Tile state (on/off)' },
	{ value: 'value', label: 'Numeric value' },
	{ value: 'text', label: 'Text value' },
];

function adapterList (describe) {
	return (describe && Array.isArray(describe.adapters)) ? describe.adapters : [];
}

/** Collect per-adapter feedback catalogs from adapter metadata plus action lists. */
export function feedbackCatalogs (describe, adapterFeedback) {
	const out = [];

	for (const adapter of adapterList(describe)) {
		const map = new Map();
		let raw = [];

		if (typeof adapterFeedback === 'function') {
			try { raw = adapterFeedback(adapter.id) || []; } catch { raw = []; }
		} else if (adapterFeedback && typeof adapterFeedback === 'object') {
			raw = adapterFeedback[adapter.id] || [];
		}

		for (const entry of Array.isArray(raw) ? raw : []) {
			if (entry && entry.type && !map.has(entry.type))
				map.set(entry.type, { type: entry.type, label: entry.label || entry.type, params: Array.isArray(entry.params) ? entry.params : [] });
		}

		for (const action of Array.isArray(adapter.actions) ? adapter.actions : []) {
			for (const entry of Array.isArray(action.feedback) ? action.feedback : []) {
				if (entry && entry.type && !map.has(entry.type))
					map.set(entry.type, { type: entry.type, label: entry.label || entry.type, params: Array.isArray(entry.params) ? entry.params : [] });
			}
			if (action && action.type && !map.has(action.type))
				map.set(action.type, { type: action.type, label: action.label || action.type, params: Array.isArray(action.params) ? action.params : [] });
		}

		if (adapter.id === 'http' && !map.has('poll')) {
			map.set('poll', {
				type: 'poll',
				label: 'HTTP poll',
				params: [
					{ name: 'endpoint', type: 'string', label: 'Endpoint id', required: true },
					{ name: 'method', type: 'select', label: 'Method', default: 'GET', options: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => ({ value: m, label: m })) },
					{ name: 'path', type: 'string', label: 'Path', default: '/' },
					{ name: 'jsonPath', type: 'string', label: 'JSONPath', default: '$' },
					{ name: 'everyMs', type: 'number', label: 'Poll every (ms)', default: 5000 },
				],
			});
		}

		out.push({ id: adapter.id, label: adapter.label || adapter.id, types: Array.from(map.values()) });
	}

	return out;
}

export function paramFields (params) {
	return (Array.isArray(params) ? params : []).map((p) => ({
		name    : p.name,
		type    : p.type || 'string',
		label   : p.label || p.name,
		required: !!p.required,
		default : p.default,
		options : Array.isArray(p.options) ? p.options : [],
		help    : p.help || '',
	})).filter((p) => typeof p.name === 'string' && p.name !== '');
}

function findActionMeta (describe, adapterId, type) {
	const adapter = adapterList(describe).find((a) => a.id === adapterId);
	if (!adapter) return null;
	return (adapter.actions || []).find((a) => a.type === type) || null;
}

export function actionSummary (action, describe) {
	if (!action) return '';
	const meta = findActionMeta(describe, action.adapter, action.type);
	const typeLabel = meta ? meta.label : action.type;
	const params = action.params && typeof action.params === 'object' ? action.params : {};
	const parts = Object.keys(params)
		.filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
		.map((k) => k + '=' + (typeof params[k] === 'object' ? JSON.stringify(params[k]) : String(params[k])));
	return (action.adapter || '?') + ' · ' + typeLabel + (parts.length ? ' (' + parts.join(', ') + ')' : '');
}

export function bindingSummary (binding) {
	if (!binding) return '';
	const params = binding.params && typeof binding.params === 'object' ? binding.params : {};
	const parts = Object.keys(params)
		.filter((k) => params[k] !== undefined && params[k] !== null && params[k] !== '')
		.map((k) => k + '=' + (typeof params[k] === 'object' ? JSON.stringify(params[k]) : String(params[k])));
	const extra = [];
	if (binding.when === 'falsy') extra.push('when false');
	if (binding.when === 'equals') extra.push('equals ' + binding.equals);
	if (binding.apply && binding.apply !== 'state') extra.push('apply ' + binding.apply);
	if (binding.everyMs) extra.push('every ' + binding.everyMs + 'ms');
	return (binding.adapter || 'obs') + ' · ' + (binding.type || '?') + (parts.length ? ' (' + parts.join(', ') + ')' : '') + (extra.length ? ' [' + extra.join(', ') + ']' : '');
}

/** Pure: build the whole form model from registry.describe() metadata. */
export function buildInspectorModel (tile, describe, adapterFeedback) {
	const t = tile || {};
	const style = t.style && typeof t.style === 'object' ? t.style : {};
	const safety = t.safety && typeof t.safety === 'object' ? t.safety : {};
	const actions = t.actions && typeof t.actions === 'object' ? t.actions : {};
	const meta = TILE_TYPES[t.type] || null;

	const phaseList = ['press', 'release', 'long'];

	const actionModel = {
		phases: phaseList,
		longMs: Number.isFinite(Number(style.longMs)) ? Number(style.longMs) : 800,
		items : {},
		adapters: adapterList(describe).map((adapter) => ({
			id     : adapter.id,
			label  : adapter.label || adapter.id,
			actions: (adapter.actions || []).map((action) => ({
				type    : action.type,
				label   : action.label || action.type,
				confirm : action.confirm || 'none',
				params  : paramFields(action.params),
				help    : action.help || '',
			})),
		})),
	};

	for (const phase of phaseList) {
		const list = Array.isArray(actions[phase]) ? actions[phase] : [];
		actionModel.items[phase] = list.map((action, index) => ({
			index,
			adapter: action.adapter || '',
			type   : action.type || '',
			params : action.params && typeof action.params === 'object' ? { ...action.params } : {},
			delayMs: action.delayMs,
			label  : actionSummary(action, describe),
		}));
	}

	const feedbackModel = {
		bindings: (Array.isArray(t.feedback) ? t.feedback : []).map((binding, index) => ({
			index,
			adapter: binding.adapter || 'obs',
			type   : binding.type || '',
			params : binding.params && typeof binding.params === 'object' ? { ...binding.params } : {},
			everyMs: binding.everyMs,
			when   : binding.when || 'truthy',
			equals : binding.equals === undefined ? '' : String(binding.equals),
			apply  : binding.apply || 'state',
			label  : bindingSummary(binding),
		})),
		catalogs: feedbackCatalogs(describe, adapterFeedback),
	};

	return {
		id            : t.id || '',
		type          : t.type || '',
		typeLabel     : meta ? meta.label : (t.type || 'Unknown'),
		position      : { x: Number(t.x) || 0, y: Number(t.y) || 0, w: Number(t.w) || 1, h: Number(t.h) || 1 },
		interactive   : meta ? !!meta.interactive : false,
		label         : { label: t.label || '', icon: t.icon || '', showLabel: style.showLabel !== false },
		style         : { preset: style.preset || 'default', size: style.size || 'md' },
		action        : actionModel,
		feedback      : feedbackModel,
		safety        : {
			confirm : safety.confirm || (meta && meta.safety ? meta.safety.confirm : 'none'),
			lockable: !!safety.lockable,
		},
		adapterLabels : Object.fromEntries(adapterList(describe).map((a) => [a.id, a.label || a.id])),
	};
}

export function defaultFieldValues (params, existing = {}) {
	const values = {};

	for (const field of paramFields(params)) {
		if (existing && existing[field.name] !== undefined) {
			const v = existing[field.name];
			values[field.name] = field.type === 'json'
				? (typeof v === 'string' ? v : JSON.stringify(v))
				: (field.type === 'boolean' ? !!v : String(v));
		} else if (field.type === 'boolean') {
			values[field.name] = field.default === true;
		} else if (field.type === 'json') {
			values[field.name] = field.default === undefined ? '' : JSON.stringify(field.default);
		} else {
			values[field.name] = field.default === undefined ? '' : String(field.default);
		}
	}

	return values;
}

export function coerceFieldValue (field, raw) {
	if (field.type === 'boolean')
		return { ok: true, value: raw === true || raw === 'true' || raw === 'on' || raw === 1 };

	if (field.type === 'number') {
		if (raw === '' || raw === undefined || raw === null) {
			if (field.required) return { ok: false, error: field.label + ' is required' };
			return { ok: true, value: undefined };
		}
		const n = Number(raw);
		if (!Number.isFinite(n)) return { ok: false, error: field.label + ' must be a number' };
		return { ok: true, value: n };
	}

	if (field.type === 'json') {
		if (raw === '' || raw === undefined || raw === null) {
			if (field.required) return { ok: false, error: field.label + ' is required' };
			return { ok: true, value: undefined };
		}
		if (typeof raw !== 'string') return { ok: true, value: raw };
		try { return { ok: true, value: JSON.parse(raw) }; }
		catch (err) { return { ok: false, error: field.label + ': invalid JSON' }; }
	}

	if (field.type === 'select') {
		const allowed = field.options.map((o) => String(o && typeof o === 'object' ? o.value : o));
		const val = raw === undefined || raw === null ? '' : String(raw);
		if (allowed.length && !allowed.includes(val)) {
			if (field.required || val !== '') return { ok: false, error: field.label + ' must be one of ' + allowed.join(', ') };
		}
		if (field.required && val === '') return { ok: false, error: field.label + ' is required' };
		return { ok: true, value: val === '' ? undefined : val };
	}

	const val = raw === undefined || raw === null ? '' : String(raw);
	if (field.required && val.trim() === '') return { ok: false, error: field.label + ' is required' };
	return { ok: true, value: val === '' ? undefined : val };
}

export function buildAction (meta, rawValues = {}) {
	if (!meta) return { ok: false, errors: { _: 'Choose an action type' }, action: null };
	const fields = paramFields(meta.params);
	const values = rawValues || {};
	const params = {};
	const errors = {};

	for (const field of fields) {
		const result = coerceFieldValue(field, values[field.name]);
		if (!result.ok) { errors[field.name] = result.error; continue; }
		if (result.value !== undefined) params[field.name] = result.value;
	}

	if (Object.keys(errors).length > 0)
		return { ok: false, errors, action: null };

	return { ok: true, errors: {}, action: { adapter: meta.adapter || '', type: meta.type, params } };
}

export function buildActionForAdapter (describe, adapterId, type, rawValues = {}) {
	const meta = findActionMeta(describe, adapterId, type);
	if (!meta) return { ok: false, errors: { _: 'Unknown action type' }, action: null };
	const built = buildAction(meta, rawValues);
	if (built.action) built.action.adapter = adapterId;
	return built;
}

export function buildBinding (describe, catalogEntry, adapterId, type, rawValues = {}, options = {}) {
	if (!catalogEntry) return { ok: false, errors: { _: 'Choose a feedback type' }, binding: null };
	const fields = paramFields(catalogEntry.params);
	const values = rawValues || {};
	const params = {};
	const errors = {};

	for (const field of fields) {
		const result = coerceFieldValue(field, values[field.name]);
		if (!result.ok) { errors[field.name] = result.error; continue; }
		if (result.value !== undefined) params[field.name] = result.value;
	}

	if (Object.keys(errors).length > 0)
		return { ok: false, errors, binding: null };

	const binding = { adapter: adapterId, type: catalogEntry.type || type, params };

	if (options.when && options.when !== 'truthy') binding.when = options.when;
	if (options.when === 'equals') binding.equals = options.equals === undefined ? '' : String(options.equals);
	if (options.apply && options.apply !== 'state') binding.apply = options.apply;
	if (options.everyMs !== undefined && options.everyMs !== '' && Number.isFinite(Number(options.everyMs)))
		binding.everyMs = Number(options.everyMs);

	return { ok: true, errors: {}, binding };
}

export function h (doc, tag, attrs = {}, children = []) {
	const node = doc.createElement(tag);

	for (const [key, value] of Object.entries(attrs)) {
		if (value === undefined || value === null || value === false)
			continue;
		if (key === 'className') {
			node.className = value;
		} else if (key === 'text') {
			node.textContent = value;
		} else if (key === 'html') {
			node.innerHTML = value; // static trusted markup only
		} else if (key === 'dataset') {
			Object.assign(node.dataset, value);
		} else if (key === 'on') {
			for (const [ev, fn] of Object.entries(value)) node.addEventListener(ev, fn);
		} else if (key === 'attrs') {
			for (const [a, v] of Object.entries(value)) {
				if (v !== false && v !== null && v !== undefined) node.setAttribute(a, v === true ? '' : String(v));
			}
		} else if (key in node && (typeof value !== 'string' || key === 'value')) {
			node[key] = value;
		} else {
			node.setAttribute(key, String(value));
		}
	}

	for (const child of Array.isArray(children) ? children : [children]) {
		if (child === null || child === undefined || child === false) continue;
		node.appendChild(typeof child === 'string' ? doc.createTextNode(child) : child);
	}

	return node;
}

export class Inspector {
	constructor (opts = {}) {
		this.opts = opts;
		this.el = null;
		this._tile = null;
		this._locked = false;
		this._tab = 'label';
		this._phase = 'press';
		this._actionForm = null;    // { adapter, type, values: {}, editingIndex, errors: {} }
		this._feedbackForm = null;  // { adapter, type, values: {}, options: {}, editingIndex, errors: {} }
		this._midiPending = false;
		this._midiError = '';
		this._renderedTile = false;
	}

	mount (el) {
		this.el = el;
		if (el) {
			el.classList.add('cb-inspector');
			el.setAttribute('aria-label', 'Tile inspector');
			this.render();
		}
		return this;
	}

	setLocked (locked) {
		this._locked = !!locked;
		if (this.el) this.render();
	}

	setTile (tile, opts = {}) {
		const changed = !this._tile || !tile || this._tile.id !== tile.id;
		this._tile = tile || null;
		if (changed) {
			if (this._midiPending && typeof this.opts.onMidiCancel === 'function')
				this.opts.onMidiCancel();
			this._midiPending = false;
			this._midiError = '';
			this._actionForm = null;
			this._feedbackForm = null;
		}
		if (this.el) this.render();
	}

	clear () {
		if (this._midiPending && typeof this.opts.onMidiCancel === 'function')
			this.opts.onMidiCancel();
		this._midiPending = false;
		this._midiError = '';
		this._tile = null;
		this._actionForm = null;
		this._feedbackForm = null;
		if (this.el) this.render();
	}

	describeAll () {
		if (this.opts.registry && typeof this.opts.registry.describe === 'function')
			return this.opts.registry.describe();
		return { adapters: [] };
	}

	adapterFeedback (adapterId) {
		const reg = this.opts.registry;
		if (!reg || typeof reg.getAdapter !== 'function') return [];
		const adapter = reg.getAdapter(adapterId);
		return adapter && Array.isArray(adapter.feedback) ? adapter.feedback : [];
	}

	model () {
		if (!this._tile) return null;
		return buildInspectorModel(this._tile, this.describeAll(), (id) => this.adapterFeedback(id));
	}

	_patch (patch, rerender) {
		if (!this._tile) return;
		if (this._locked) return;
		const fn = this.opts.onPatch;
		let merged = null;
		if (typeof fn === 'function')
			merged = fn(this._tile.id, patch);
		this._tile = merged && typeof merged === 'object' ? merged : { ...this._tile, ...patch };
		if (rerender) this.render();
	}

	focusTest () {
		if (!this.el) return;
		const btn = this.el.querySelector('.cb-inspector__test');
		if (btn) btn.focus();
	}

	render () {
		if (!this.el) return;
		const doc = this.el.ownerDocument;
		const el = this.el;

		el.textContent = '';
		el.classList.add('cb-inspector');

		if (!this._tile) {
			el.appendChild(h(doc, 'p', { className: 'cb-inspector__empty', text: 'Select a tile to edit it' }));
			return;
		}

		const m = this.model();
		const locked = this._locked;

		// tabs
		const tabDefs = [
			{ id: 'label', label: 'Label' },
			{ id: 'style', label: 'Style' },
			{ id: 'action', label: 'Action' },
			{ id: 'feedback', label: 'Feedback' },
			{ id: 'input', label: 'Input' },
			{ id: 'safety', label: 'Safety' },
		];
		const tabs = h(doc, 'div', { className: 'cb-inspector__tabs', attrs: { role: 'tablist', 'aria-label': 'Tile properties' } });
		for (const tab of tabDefs) {
			const btn = h(doc, 'button', {
				type: 'button',
				className: 'cb-inspector__tab',
				text: tab.label,
				dataset: { tab: tab.id },
				attrs: {
					role: 'tab',
					'aria-selected': tab.id === this._tab ? 'true' : 'false',
					'aria-controls': 'cb-inspector-panel',
					tabindex: tab.id === this._tab ? '0' : '-1',
				},
				on: {
					click: () => { this._tab = tab.id; this.render(); },
					keydown: (ev) => {
						if (ev.key !== 'ArrowRight' && ev.key !== 'ArrowLeft') return;
						ev.preventDefault();
						const idx = tabDefs.findIndex((t) => t.id === this._tab);
						const next = (idx + (ev.key === 'ArrowRight' ? 1 : -1) + tabDefs.length) % tabDefs.length;
						this._tab = tabDefs[next].id;
						this.render();
						const focus = this.el.querySelector('.cb-inspector__tab[data-tab="' + this._tab + '"]');
						if (focus) focus.focus();
					},
				},
			});
			tabs.appendChild(btn);
		}
		el.appendChild(tabs);

		el.appendChild(h(doc, 'div', {
			className: 'cb-inspector__meta',
			text: m.typeLabel + ' · ' + m.position.w + '×' + m.position.h + ' · col ' + (m.position.x + 1) + ', row ' + (m.position.y + 1),
		}));

		if (locked)
			el.appendChild(h(doc, 'p', { className: 'cb-inspector__locked', text: 'Locked — unlock to edit.' }));

		const panel = h(doc, 'div', {
			className: 'cb-inspector__panel',
			attrs: { id: 'cb-inspector-panel', role: 'tabpanel', 'aria-label': this._tab },
		});

		if (this._tab === 'label') this._renderLabel(doc, panel, m, locked);
		else if (this._tab === 'style') this._renderStyle(doc, panel, m, locked);
		else if (this._tab === 'action') this._renderAction(doc, panel, m, locked);
		else if (this._tab === 'feedback') this._renderFeedback(doc, panel, m, locked);
		else if (this._tab === 'input') this._renderInput(doc, panel, m, locked);
		else if (this._tab === 'safety') this._renderSafety(doc, panel, m, locked);

		el.appendChild(panel);
		el.appendChild(this._renderFooter(doc, m, locked));
	}

	_field (doc, labelText, control, help, error) {
		const wrap = h(doc, 'div', { className: 'cb-field' });
		wrap.appendChild(h(doc, 'label', { className: 'cb-field__label', text: labelText }));
		wrap.appendChild(control);
		if (help) wrap.appendChild(h(doc, 'p', { className: 'cb-field__help', text: help }));
		if (error) wrap.appendChild(h(doc, 'p', { className: 'cb-field__error', attrs: { role: 'alert' }, text: error }));
		return wrap;
	}

	_input (doc, type, value, opts = {}) {
		const input = h(doc, 'input', {
			type,
			className: 'cb-input' + (opts.className ? ' ' + opts.className : ''),
			value: value === undefined || value === null ? '' : String(value),
			attrs: { 'aria-label': opts.ariaLabel || '', disabled: opts.disabled ? true : false },
		});
		if (opts.placeholder) input.placeholder = opts.placeholder;
		if (opts.min !== undefined) input.min = String(opts.min);
		if (opts.max !== undefined) input.max = String(opts.max);
		if (opts.step !== undefined) input.step = String(opts.step);
		return input;
	}

	_select (doc, options, value, opts = {}) {
		const select = h(doc, 'select', { className: 'cb-input', attrs: { 'aria-label': opts.ariaLabel || '', disabled: opts.disabled ? true : false } });
		for (const opt of options) {
			const valueOpt = typeof opt === 'object' ? opt.value : opt;
			const labelOpt = typeof opt === 'object' ? opt.label : opt;
			const node = h(doc, 'option', { value: String(valueOpt), text: String(labelOpt) });
			if (String(valueOpt) === String(value)) node.selected = true;
			select.appendChild(node);
		}
		return select;
	}

	_renderLabel (doc, panel, m, locked) {
		const labelInput = this._input(doc, 'text', m.label.label, { disabled: locked, placeholder: 'Tile label', ariaLabel: 'Label' });
		labelInput.addEventListener('input', () => {
			if (!this._tile) return;
			this._tile = { ...this._tile, label: labelInput.value };
			this._patch({ label: labelInput.value }, false);
		});
		panel.appendChild(this._field(doc, 'Text', labelInput));

		const iconInput = this._input(doc, 'text', m.label.icon, { disabled: locked, placeholder: 'e.g. play, camera, clock', ariaLabel: 'Icon' });
		iconInput.addEventListener('change', () => this._patch({ icon: iconInput.value.trim() || null }, false));
		panel.appendChild(this._field(doc, 'Icon', iconInput, 'Icon name from the built-in set (play, stop, volume, mic, eye, lock, clock, camera, radio, film, label, sliders).'));

		const showLabel = h(doc, 'input', { type: 'checkbox', className: 'cb-checkbox', attrs: { disabled: locked ? true : false } });
		showLabel.checked = m.label.showLabel;
		showLabel.addEventListener('change', () => this._patch({ style: { showLabel: showLabel.checked } }, false));
		panel.appendChild(this._field(doc, 'Show label', showLabel));

		if (this._tile && this._tile.type === 'monitor')
			this._renderMonitorSource(doc, panel, locked);
	}

	_renderMonitorSource (doc, panel, locked) {
		const current = normalizeMonitorSourceChoice(this._tile);
		const select = this._select(doc, MONITOR_SOURCE_OPTIONS, current.choice, { disabled: locked, ariaLabel: 'Monitor source' });
		select.id = 'cb_inspector_monitor_source';
		const custom = this._input(doc, 'text', current.name, { disabled: locked, placeholder: 'Scene or source name', ariaLabel: 'Monitor custom source name' });
		custom.id = 'cb_inspector_monitor_source_name';
		const customField = this._field(doc, 'Custom source name', custom, 'Exact scene or source name in OBS (saved as tile.style.source).');
		const showCustom = (on) => { customField.hidden = !on; };
		showCustom(current.choice === 'custom');

		const commitCustom = () => {
			if (!this._tile || select.value !== 'custom')
				return;
			const patch = monitorSourcePatch(this._tile, 'custom', custom.value);
			if (!patch) {
				// No empty custom binding: revert the select to the real stored choice.
				const actual = normalizeMonitorSourceChoice(this._tile);
				select.value = actual.choice;
				showCustom(actual.choice === 'custom');
				custom.removeAttribute('aria-invalid');
				return;
			}
			custom.removeAttribute('aria-invalid');
			this._patch(patch, false);
		};

		select.addEventListener('change', () => {
			if (!this._tile) return;
			const choice = select.value === 'custom' ? 'custom' : (select.value === 'preview' ? 'preview' : 'program');
			showCustom(choice === 'custom');
			if (choice === 'custom') {
				const patch = monitorSourcePatch(this._tile, 'custom', custom.value);
				if (!patch) {
					if (typeof custom.focus === 'function') custom.focus();
					return;
				}
				custom.removeAttribute('aria-invalid');
				this._patch(patch, false);
				return;
			}
			const patch = monitorSourcePatch(this._tile, choice, '');
			if (patch) this._patch(patch, false);
		});
		custom.addEventListener('change', commitCustom);

		panel.appendChild(this._field(doc, 'Monitor source', select, 'Program, preview, or a specific scene/source name.'));
		panel.appendChild(customField);
	}

	_renderStyle (doc, panel, m, locked) {
		const preset = this._select(doc, STYLE_PRESETS, m.style.preset, { disabled: locked, ariaLabel: 'Colour preset' });
		preset.addEventListener('change', () => this._patch({ style: { preset: preset.value } }, false));
		panel.appendChild(this._field(doc, 'Tile colour preset', preset, 'Presets use design tokens only: default, accent (teal fill), danger outline.'));

		const size = this._select(doc, STYLE_SIZES, m.style.size, { disabled: locked, ariaLabel: 'Font size' });
		size.addEventListener('change', () => this._patch({ style: { size: size.value } }, false));
		panel.appendChild(this._field(doc, 'Font size', size));
	}

	_paramControls (doc, fields, values, errors, locked, idPrefix) {
		const nodes = [];
		const controls = {};

		for (const field of fields) {
			const value = values[field.name];
			let control;

			if (field.type === 'boolean') {
				control = h(doc, 'input', { type: 'checkbox', className: 'cb-checkbox', attrs: { disabled: locked ? true : false } });
				control.checked = value === true || value === 'true';
			} else if (field.type === 'select') {
				control = this._select(doc, field.options, value === undefined ? (field.default ?? '') : value, { disabled: locked });
			} else if (field.type === 'json') {
				control = h(doc, 'textarea', { className: 'cb-input cb-textarea', text: value === undefined ? '' : String(value), attrs: { rows: 2, disabled: locked ? true : false, placeholder: '{}' } });
			} else {
				control = this._input(doc, field.type === 'number' ? 'number' : 'text', value, {
					disabled : locked,
					placeholder: field.default !== undefined ? String(field.default) : '',
					ariaLabel : field.label,
				});
			}

			control.id = idPrefix + '-' + field.name;
			control.dataset.param = field.name;
			controls[field.name] = control;
			nodes.push(this._field(doc, field.label + (field.required ? ' *' : ''), control, field.help, errors && errors[field.name]));
		}

		return { nodes, controls };
	}

	_readParamValues (fields, controls) {
		const values = {};
		for (const field of fields) {
			const c = controls[field.name];
			if (!c) continue;
			if (field.type === 'boolean') values[field.name] = c.checked;
			else values[field.name] = c.value;
		}
		return values;
	}

	_renderAction (doc, panel, m, locked) {
		const phases = [
			{ id: 'press', label: 'Press' },
			{ id: 'release', label: 'Release' },
			{ id: 'long', label: 'Long press' },
		];
		const subtabs = h(doc, 'div', { className: 'cb-inspector__subtabs', attrs: { role: 'tablist', 'aria-label': 'Action phase' } });
		for (const phase of phases) {
			subtabs.appendChild(h(doc, 'button', {
				type: 'button',
				className: 'cb-inspector__subtab',
				text: phase.label,
				dataset: { phase: phase.id },
				attrs: { role: 'tab', 'aria-selected': phase.id === this._phase ? 'true' : 'false' },
				on: {
					click: () => {
						this._phase = phase.id;
						this._actionForm = null;
						this.render();
					},
				},
			}));
		}
		panel.appendChild(subtabs);

		const items = m.action.items[this._phase] || [];
		const list = h(doc, 'ul', { className: 'cb-inspector__list' });
		if (items.length === 0) {
			list.appendChild(h(doc, 'li', { className: 'cb-inspector__list-empty', text: 'No actions yet.' }));
		}
		for (const item of items) {
			const row = h(doc, 'li', { className: 'cb-inspector__list-item' });
			row.appendChild(h(doc, 'span', { className: 'cb-inspector__list-label', text: item.label }));
			const tools = h(doc, 'span', { className: 'cb-inspector__list-tools' });
			tools.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--small', text: 'Edit',
				attrs: { disabled: locked ? true : false },
				on: {
					click: () => {
						const adapter = m.action.adapters.find((a) => a.id === item.adapter);
						const meta = adapter && adapter.actions.find((a) => a.type === item.type);
						this._actionForm = {
							adapter     : item.adapter,
							type        : item.type,
							editingIndex: item.index,
							values      : defaultFieldValues(meta ? meta.params : [], item.params),
							errors      : {},
						};
						this.render();
					},
				},
			}));
			tools.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--small', text: 'Remove',
				attrs: { disabled: locked ? true : false },
				on: {
					click: () => {
						const next = items.filter((x) => x.index !== item.index).map((x) => ({
							adapter: x.adapter, type: x.type, params: x.params, ...(x.delayMs !== undefined ? { delayMs: x.delayMs } : {}),
						}));
						this._actionForm = null;
						this._patch({ actions: { [this._phase]: next } }, true);
					},
				},
			}));
			row.appendChild(tools);
			list.appendChild(row);
		}
		panel.appendChild(list);

		if (this._phase === 'long') {
			const msInput = this._input(doc, 'number', m.action.longMs, { disabled: locked, min: 300, max: 3000, step: 50, ariaLabel: 'Long press milliseconds' });
			msInput.addEventListener('change', () => {
				const n = Number(msInput.value);
				if (!Number.isFinite(n) || n < 300 || n > 3000) {
					msInput.setAttribute('aria-invalid', 'true');
					return;
				}
				msInput.removeAttribute('aria-invalid');
				this._patch({ style: { longMs: Math.round(n) } }, false);
			});
			panel.appendChild(this._field(doc, 'Long press time (ms)', msInput, 'Allowed range 300–3000 ms.'));
		}

		// add/edit form
		const adapters = m.action.adapters;
		if (adapters.length === 0) {
			panel.appendChild(h(doc, 'p', { className: 'cb-field__help', text: 'No action adapters are registered.' }));
			return;
		}

		const form = this._actionForm;
		const editing = !!form && form.editingIndex !== undefined && form.editingIndex !== null;
		const box = h(doc, 'div', { className: 'cb-inspector__form' });
		box.appendChild(h(doc, 'h4', { text: editing ? 'Edit action' : 'Add action' }));

		const working = form || { adapter: adapters[0].id, type: adapters[0].actions[0] ? adapters[0].actions[0].type : '', editingIndex: null, values: {}, errors: {} };

		const adapterSel = this._select(doc, adapters.map((a) => ({ value: a.id, label: a.label })), working.adapter, { disabled: locked, ariaLabel: 'Adapter' });
		const typeAdapter = adapters.find((a) => a.id === working.adapter) || adapters[0];
		const typeSel = this._select(doc, (typeAdapter.actions || []).map((a) => ({ value: a.type, label: a.label })), working.type, { disabled: locked, ariaLabel: 'Action type' });

		const pickMeta = () => {
			const ad = adapters.find((a) => a.id === (form ? form.adapter : working.adapter)) || adapters[0];
			const meta = ad.actions.find((a) => a.type === (form ? form.type : working.type)) || ad.actions[0] || null;
			return { ad, meta };
		};

		adapterSel.addEventListener('change', () => {
			const ad = adapters.find((a) => a.id === adapterSel.value) || adapters[0];
			const type = ad.actions[0] ? ad.actions[0].type : '';
			this._actionForm = { adapter: ad.id, type, editingIndex: editing ? working.editingIndex : null, values: {}, errors: {} };
			this.render();
		});
		typeSel.addEventListener('change', () => {
			const ad = adapters.find((a) => a.id === working.adapter) || adapters[0];
			const meta = ad.actions.find((a) => a.type === typeSel.value);
			this._actionForm = {
				adapter     : working.adapter,
				type        : typeSel.value,
				editingIndex: editing ? working.editingIndex : null,
				values      : defaultFieldValues(meta ? meta.params : [], {}),
				errors      : {},
			};
			this.render();
		});

		box.appendChild(this._field(doc, 'Adapter', adapterSel));
		box.appendChild(this._field(doc, 'Type', typeSel));

		const { ad, meta } = pickMeta();
		const fields = meta ? meta.params : [];
		const values = form ? form.values : defaultFieldValues(fields, {});
		const controlsResult = this._paramControls(doc, fields, values, form ? form.errors : {}, locked, 'cb-action-' + this._phase);
		for (const node of controlsResult.nodes) box.appendChild(node);

		if (meta && meta.help) box.appendChild(h(doc, 'p', { className: 'cb-field__help', text: meta.help }));
		if (form && form.errors && form.errors._)
			box.appendChild(h(doc, 'p', { className: 'cb-field__error', attrs: { role: 'alert' }, text: form.errors._ }));

		const actionsRow = h(doc, 'div', { className: 'cb-inspector__form-actions' });
		actionsRow.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--primary', text: editing ? 'Save action' : 'Add action',
			attrs: { disabled: locked ? true : false },
			on: {
				click: () => {
					const vals = this._readParamValues(fields, controlsResult.controls);
					const built = buildActionForAdapter(this.describeAll(), working.adapter, working.type, vals);
					if (!built.ok) {
						this._actionForm = { ...working, values: vals, errors: built.errors };
						this.render();
						return;
					}
					const next = items.map((x) => ({ adapter: x.adapter, type: x.type, params: x.params, ...(x.delayMs !== undefined ? { delayMs: x.delayMs } : {}) }));
					if (editing) next.splice(working.editingIndex, 1, built.action);
					else next.push(built.action);
					this._actionForm = null;
					this._patch({ actions: { [this._phase]: next } }, true);
				},
			},
		}));
		if (editing) {
			actionsRow.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn', text: 'Cancel', attrs: { disabled: locked ? true : false },
				on: { click: () => { this._actionForm = null; this.render(); } },
			}));
		}
		box.appendChild(actionsRow);
		panel.appendChild(box);
	}

	_renderFeedback (doc, panel, m, locked) {
		const bindings = m.feedback.bindings;
		const list = h(doc, 'ul', { className: 'cb-inspector__list' });
		if (bindings.length === 0)
			list.appendChild(h(doc, 'li', { className: 'cb-inspector__list-empty', text: 'No feedback bindings yet.' }));

		for (const item of bindings) {
			const row = h(doc, 'li', { className: 'cb-inspector__list-item' });
			row.appendChild(h(doc, 'span', { className: 'cb-inspector__list-label', text: item.label }));
			const tools = h(doc, 'span', { className: 'cb-inspector__list-tools' });
			tools.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--small', text: 'Edit', attrs: { disabled: locked ? true : false },
				on: {
					click: () => {
						const catalog = m.feedback.catalogs.find((c) => c.id === item.adapter);
						const entry = catalog && catalog.types.find((t) => t.type === item.type);
						this._feedbackForm = {
							adapter     : item.adapter,
							type        : item.type,
							editingIndex: item.index,
							values      : defaultFieldValues(entry ? entry.params : [], item.params),
							options     : { when: item.when, equals: item.equals, apply: item.apply, everyMs: item.everyMs === undefined ? '' : String(item.everyMs) },
							errors      : {},
						};
						this.render();
					},
				},
			}));
			tools.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn cb-btn--small', text: 'Remove', attrs: { disabled: locked ? true : false },
				on: {
					click: () => {
						const next = bindings.filter((x) => x.index !== item.index).map((x) => ({
							adapter: x.adapter, type: x.type, params: x.params,
							...(x.everyMs !== undefined ? { everyMs: x.everyMs } : {}),
							...(x.when && x.when !== 'truthy' ? { when: x.when } : {}),
							...(x.when === 'equals' ? { equals: x.equals } : {}),
							...(x.apply && x.apply !== 'state' ? { apply: x.apply } : {}),
						}));
						this._feedbackForm = null;
						this._patch({ feedback: next }, true);
					},
				},
			}));
			row.appendChild(tools);
			list.appendChild(row);
		}
		panel.appendChild(list);

		const catalogs = m.feedback.catalogs;
		if (catalogs.length === 0) {
			panel.appendChild(h(doc, 'p', { className: 'cb-field__help', text: 'No feedback adapters are registered.' }));
			return;
		}

		const form = this._feedbackForm;
		const editing = !!form && form.editingIndex !== undefined && form.editingIndex !== null;
		const working = form || {
			adapter: catalogs[0].id,
			type   : catalogs[0].types[0] ? catalogs[0].types[0].type : '',
			editingIndex: null,
			values : {},
			options: { when: 'truthy', equals: '', apply: 'state', everyMs: '' },
			errors : {},
		};

		const box = h(doc, 'div', { className: 'cb-inspector__form' });
		box.appendChild(h(doc, 'h4', { text: editing ? 'Edit binding' : 'Add binding' }));

		const adapterSel = this._select(doc, catalogs.map((c) => ({ value: c.id, label: c.label })), working.adapter, { disabled: locked, ariaLabel: 'Feedback adapter' });
		const catalog = catalogs.find((c) => c.id === working.adapter) || catalogs[0];
		const typeSel = this._select(doc, catalog.types.map((t) => ({ value: t.type, label: t.label })), working.type, { disabled: locked, ariaLabel: 'Feedback type' });

		adapterSel.addEventListener('change', () => {
			const cat = catalogs.find((c) => c.id === adapterSel.value) || catalogs[0];
			const type = cat.types[0] ? cat.types[0].type : '';
			this._feedbackForm = {
				...working,
				adapter: cat.id,
				type,
				values: defaultFieldValues(cat.types[0] ? cat.types[0].params : [], {}),
				options: { ...working.options },
				errors: {},
			};
			this.render();
		});
		typeSel.addEventListener('change', () => {
			const entry = catalog.types.find((t) => t.type === typeSel.value);
			this._feedbackForm = {
				...working,
				type: typeSel.value,
				values: defaultFieldValues(entry ? entry.params : [], {}),
				options: { ...working.options },
				errors: {},
			};
			this.render();
		});

		box.appendChild(this._field(doc, 'Adapter', adapterSel));
		box.appendChild(this._field(doc, 'Feedback type', typeSel));

		const entry = catalog.types.find((t) => t.type === working.type) || catalog.types[0];
		const fields = entry ? entry.params : [];
		const values = form ? form.values : defaultFieldValues(fields, {});
		const options = form ? form.options : { when: 'truthy', equals: '', apply: 'state', everyMs: '' };
		const controlsResult = this._paramControls(doc, fields, values, form ? form.errors : {}, locked, 'cb-feedback-' + entry?.type);
		for (const node of controlsResult.nodes) box.appendChild(node);

		const whenSel = this._select(doc, WHEN_OPTIONS, options.when || 'truthy', { disabled: locked, ariaLabel: 'When value matches' });
		box.appendChild(this._field(doc, 'When', whenSel, 'How the feedback value maps to the tile state.'));
		const applySel = this._select(doc, APPLY_OPTIONS, options.apply || 'state', { disabled: locked, ariaLabel: 'Apply as' });
		box.appendChild(this._field(doc, 'Apply as', applySel, 'State drives on/off; value drives faders/knobs; text drives status/labels.'));

		const equalsInput = this._input(doc, 'text', options.equals || '', { disabled: locked, ariaLabel: 'Equals value', placeholder: 'expected value' });
		if ((options.when || 'truthy') === 'equals')
			box.appendChild(this._field(doc, 'Equals', equalsInput));

		const everyInput = this._input(doc, 'number', options.everyMs === undefined ? '' : options.everyMs, { disabled: locked, min: 0, step: 100, ariaLabel: 'Poll interval ms' });
		box.appendChild(this._field(doc, 'Poll every (ms)', everyInput, 'Optional for OBS bindings; required for HTTP polling.'));

		if (form && form.errors && form.errors._)
			box.appendChild(h(doc, 'p', { className: 'cb-field__error', attrs: { role: 'alert' }, text: form.errors._ }));

		const actionsRow = h(doc, 'div', { className: 'cb-inspector__form-actions' });
		actionsRow.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--primary', text: editing ? 'Save binding' : 'Add binding',
			attrs: { disabled: locked ? true : false },
			on: {
				click: () => {
					const vals = this._readParamValues(fields, controlsResult.controls);
					const opts = {
						when    : whenSel.value,
						equals  : equalsInput.value,
						apply   : applySel.value,
						everyMs : everyInput.value,
					};
					const built = buildBinding(this.describeAll(), entry, working.adapter, working.type, vals, opts);
					if (!built.ok) {
						this._feedbackForm = { ...working, values: vals, options: opts, errors: built.errors };
						this.render();
						return;
					}
					const next = bindings.map((x) => ({
						adapter: x.adapter, type: x.type, params: x.params,
						...(x.everyMs !== undefined ? { everyMs: x.everyMs } : {}),
						...(x.when && x.when !== 'truthy' ? { when: x.when } : {}),
						...(x.when === 'equals' ? { equals: x.equals } : {}),
						...(x.apply && x.apply !== 'state' ? { apply: x.apply } : {}),
					}));
					if (editing) next.splice(working.editingIndex, 1, built.binding);
					else next.push(built.binding);
					this._feedbackForm = null;
					this._patch({ feedback: next }, true);
				},
			},
		}));
		if (editing) {
			actionsRow.appendChild(h(doc, 'button', {
				type: 'button', className: 'cb-btn', text: 'Cancel', attrs: { disabled: locked ? true : false },
				on: { click: () => { this._feedbackForm = null; this.render(); } },
			}));
		}
		box.appendChild(actionsRow);
		panel.appendChild(box);
	}

	_renderSafety (doc, panel, m, locked) {
		const confirm = this._select(doc, CONFIRM_LABELS, m.safety.confirm, { disabled: locked, ariaLabel: 'Confirm mode' });
		confirm.addEventListener('change', () => this._patch({ safety: { confirm: confirm.value } }, false));
		panel.appendChild(this._field(doc, 'Confirm', confirm, 'Two-click arms the tile for 3 seconds and runs on the second press. Hold needs 600 ms held.'));

		const lockable = h(doc, 'input', { type: 'checkbox', className: 'cb-checkbox', attrs: { disabled: locked ? true : false } });
		lockable.checked = m.safety.lockable;
		lockable.addEventListener('change', () => this._patch({ safety: { lockable: lockable.checked } }, false));
		panel.appendChild(this._field(doc, 'Lockable', lockable, 'When the Lock button is on, all tiles are locked (data-state=locked); unlock to tap them again.'));
	}

	_renderInput (doc, panel, m, locked) {
		const tile = this._tile;
		const binding = tile && tile.input && tile.input.midi ? tile.input.midi : null;
		const info = typeof this.opts.midiState === 'function'
			? this.opts.midiState()
			: { supported: false, reason: 'WebMIDI is not available in this editor.' };
		const supported = !!(info && info.supported);

		panel.appendChild(h(doc, 'p', {
			className: 'cb-inspector__hint',
			text: 'Bind a MIDI controller note or CC to this tile. The binding runs only in Run mode, not while editing.',
		}));

		const bindingText = binding ? bindingLabel(binding) : 'No MIDI control bound.';
		panel.appendChild(this._field(doc, 'Current MIDI binding', h(doc, 'p', {
			className: 'cb-inspector__binding' + (binding ? '' : ' cb-inspector__binding--none'),
			text: bindingText,
		})));

		const status = h(doc, 'p', { className: 'cb-inspector__midi-status', attrs: { role: 'status' } });
		if (this._midiError) status.textContent = this._midiError;
		else if (this._midiPending) status.textContent = 'Move a note or CC control on your MIDI device…';
		panel.appendChild(status);

		if (!supported) {
			const reason = (info && info.reason) || 'WebMIDI is not available in this browser.';
			panel.appendChild(h(doc, 'button', {
				type: 'button',
				className: 'cb-btn cb-btn--small',
				text: 'MIDI Learn',
				attrs: { disabled: true, 'aria-label': 'MIDI Learn (unavailable)' },
			}));
			panel.appendChild(h(doc, 'p', { className: 'cb-field__help', text: reason + ' — MIDI learning is disabled.' }));
			return;
		}

		const row = h(doc, 'div', { className: 'cb-inspector__row' });
		const learnText = this._midiPending ? 'Cancel MIDI learn' : (binding ? 'Re-learn MIDI' : 'MIDI Learn');
		row.appendChild(h(doc, 'button', {
			type: 'button',
			className: 'cb-btn cb-btn--small',
			text: learnText,
			attrs: { disabled: locked ? true : false, 'aria-label': learnText },
			on: { click: () => this._onMidiLearnClick() },
		}));

		if (binding) {
			row.appendChild(h(doc, 'button', {
				type: 'button',
				className: 'cb-btn cb-btn--small',
				text: 'Forget binding',
				attrs: { disabled: locked ? true : false, 'aria-label': 'Forget MIDI binding' },
				on: {
					click: () => {
						if (this._locked || !this._tile) return;
						if (this._midiPending && typeof this.opts.onMidiCancel === 'function')
							this.opts.onMidiCancel();
						this._midiPending = false;
						this._midiError = '';
						if (typeof this.opts.onMidiClear === 'function')
							this.opts.onMidiClear(this._tile.id);
					},
				},
			}));
		}
		panel.appendChild(row);
	}

	_onMidiLearnClick () {
		if (this._locked || !this._tile) return;

		if (this._midiPending) {
			this._midiPending = false;
			this._midiError = '';
			if (typeof this.opts.onMidiCancel === 'function')
				this.opts.onMidiCancel();
			this.render();
			return;
		}

		const tileId = this._tile.id;
		this._midiPending = true;
		this._midiError = '';
		this.render();

		Promise.resolve()
			.then(() => (typeof this.opts.onMidiLearn === 'function' ? this.opts.onMidiLearn(tileId) : null))
			.then((binding) => {
				this._midiPending = false;
				if (this._tile && this._tile.id === tileId)
					this._midiError = binding ? '' : 'MIDI learn returned no binding';
				this.render();
			})
			.catch((err) => {
				this._midiPending = false;
				if (this._tile && this._tile.id === tileId)
					this._midiError = err && err.message ? err.message : 'MIDI learn failed';
				this.render();
			});
	}

	_renderFooter (doc, m, locked) {
		const footer = h(doc, 'footer', { className: 'cb-inspector__actions' });
		const press = m.action.items.press || [];
		const canTest = press.length > 0 && !locked;
		const testTitle = locked ? 'Unlock to test' : press.length === 0 ? 'Add a Press action to test' : 'Runs this action now on OBS / the configured adapter';

		const testBtn = h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--primary cb-inspector__test', text: 'Test',
			attrs: { disabled: canTest ? false : true, title: testTitle },
			on: { click: () => { if (canTest && this.opts.onTest && this._tile) this.opts.onTest(this._tile); } },
		});
		footer.appendChild(testBtn);

		footer.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn', text: 'Duplicate',
			attrs: { disabled: locked ? true : false },
			on: { click: () => { if (this.opts.onDuplicate && this._tile) this.opts.onDuplicate(this._tile.id); } },
		}));
		footer.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--danger', text: 'Delete',
			attrs: { disabled: locked ? true : false },
			on: { click: () => { if (this.opts.onDelete && this._tile) this.opts.onDelete(this._tile.id); } },
		}));

		const reorder = h(doc, 'div', { className: 'cb-inspector__reorder' });
		const canEarlier = !locked && this.opts.canMoveEarlier ? !!this.opts.canMoveEarlier(this._tile) : !locked;
		const canLater = !locked && this.opts.canMoveLater ? !!this.opts.canMoveLater(this._tile) : !locked;
		reorder.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small', text: 'Move earlier',
			attrs: { disabled: canEarlier ? false : true },
			on: { click: () => { if (this.opts.onMoveOrder) this.opts.onMoveOrder(-1); } },
		}));
		reorder.appendChild(h(doc, 'button', {
			type: 'button', className: 'cb-btn cb-btn--small', text: 'Move later',
			attrs: { disabled: canLater ? false : true },
			on: { click: () => { if (this.opts.onMoveOrder) this.opts.onMoveOrder(1); } },
		}));
		footer.appendChild(reorder);
		footer.appendChild(h(doc, 'p', { className: 'cb-inspector__mobile-hint', text: 'Drag layout editing needs a larger screen. Use Move earlier / later.' }));
		footer.appendChild(h(doc, 'p', { className: 'cb-inspector__test-note', text: 'Test runs this tile’s Press action now on the configured adapter.' }));
		return footer;
	}

	destroy () {
		if (this.el) this.el.textContent = '';
		this.el = null;
		this._tile = null;
	}
}

export default Inspector;
