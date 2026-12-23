/**
 * Hotkeys: keyboard shortcuts for the Remote view (and the tally page if used).
 *
 * Public API for L8:
 *   const hotkeys = new Hotkeys({ transition, studioMode, fullscreen, scene });
 *   hotkeys.attach(window);   // listens for keydown
 *   hotkeys.detach();
 *
 * The handlers map keys are action names. For scene selection the handler
 * receives { action: 'scene', index: 0..9, shift: bool } where index 0 is the
 * first scene button (key "1"), ..., 8 is key "9" and 9 is key "0" — matching
 * the original WebRemote behaviour. Transition / studio / fullscreen handlers
 * receive the same mapped object.
 *
 * mapKey(eventLike, bindings, options) is pure and Node-testable. Defaults
 * preserve the current shortcuts:
 *   t -> transition, s -> studio mode, f -> fullscreen, 1..9,0 -> scene 1..10.
 *
 * By default key events from editable elements (input, textarea, select,
 * contenteditable) and events with Ctrl/Alt/Meta held are ignored. Shift is
 * kept because the old scene shortcut used Shift to select the preview scene.
 */

export const DEFAULT_BINDINGS = Object.freeze({
	t: Object.freeze({ action: 'transition' }),
	s: Object.freeze({ action: 'studioMode' }),
	f: Object.freeze({ action: 'fullscreen' }),
	1: Object.freeze({ action: 'scene', index: 0 }),
	2: Object.freeze({ action: 'scene', index: 1 }),
	3: Object.freeze({ action: 'scene', index: 2 }),
	4: Object.freeze({ action: 'scene', index: 3 }),
	5: Object.freeze({ action: 'scene', index: 4 }),
	6: Object.freeze({ action: 'scene', index: 5 }),
	7: Object.freeze({ action: 'scene', index: 6 }),
	8: Object.freeze({ action: 'scene', index: 7 }),
	9: Object.freeze({ action: 'scene', index: 8 }),
	0: Object.freeze({ action: 'scene', index: 9 }),
});

const EDITABLE_TAGS = new Set(['input', 'textarea', 'select']);

function tagNameOf (node) {
	if (!node)
		return '';
	const tag = node.tagName || node.nodeName;
	return typeof tag === 'string' ? tag.toLowerCase() : '';
}

function isContentEditableNode (node) {
	if (!node || typeof node !== 'object')
		return false;
	if (node.isContentEditable === true)
		return true;
	if (typeof node.getAttribute === 'function') {
		const attr = node.getAttribute('contenteditable');
		if (attr !== null && attr !== undefined && attr !== 'false')
			return true;
	}
	return false;
}

/** True when a key event originates in a field or contenteditable region. */
export function isEditableTarget (target) {
	if (!target || typeof target !== 'object')
		return false;
	let node = target;
	let depth = 0;
	while (node && depth < 24) {
		if (EDITABLE_TAGS.has(tagNameOf(node)))
			return true;
		if (isContentEditableNode(node))
			return true;
		node = node.parentElement || node.parentNode || null;
		depth += 1;
	}
	return false;
}

function keyFromCode (code) {
	if (typeof code !== 'string')
		return null;
	let m = code.match(/^Key([A-Z])$/i);
	if (m)
		return m[1].toLowerCase();
	m = code.match(/^Digit([0-9])$/);
	if (m)
		return m[1];
	return null;
}

function keyFromKeyCode (keyCode) {
	const n = Number(keyCode);
	if (!Number.isFinite(n))
		return null;
	if (n >= 48 && n <= 57)
		return String(n - 48);
	if (n >= 65 && n <= 90)
		return String.fromCharCode(n).toLowerCase();
	if (n >= 96 && n <= 105)
		return String(n - 96);
	return null;
}

function candidateKeys (eventLike) {
	const out = [];
	const push = (value) => {
		if (typeof value !== 'string')
			return;
		const key = value.length === 1 ? value.toLowerCase() : value.toLowerCase();
		if (key && key !== 'unidentified' && !out.includes(key))
			out.push(key);
	};
	push(eventLike.key);
	push(keyFromCode(eventLike.code));
	push(keyFromKeyCode(eventLike.keyCode));
	return out;
}

function toBindingMap (bindings) {
	if (bindings instanceof Map) {
		const map = new Map();
		for (const [key, value] of bindings)
			map.set(String(key).toLowerCase(), value);
		return map;
	}
	const map = new Map();
	if (!bindings || typeof bindings !== 'object')
		return map;
	for (const key of Object.keys(bindings))
		map.set(String(key).toLowerCase(), bindings[key]);
	return map;
}

/**
 * Pure mapping from an event-like object to { key, action, shift, index? }.
 * Returns null for ignored events, unmapped keys, modifiers unless allowed.
 */
export function mapKey (eventLike, bindings = DEFAULT_BINDINGS, options = {}) {
	if (!eventLike || typeof eventLike !== 'object')
		return null;
	if (isEditableTarget(eventLike.target))
		return null;
	if (!options.allowModifiers) {
		if (eventLike.ctrlKey || eventLike.altKey || eventLike.metaKey)
			return null;
	}

	const table = toBindingMap(bindings);
	const keys = candidateKeys(eventLike);
	for (const key of keys) {
		if (!table.has(key))
			continue;
		const raw = table.get(key);
		const spec = typeof raw === 'string' ? { action: raw } : raw;
		if (!spec || typeof spec !== 'object' || typeof spec.action !== 'string' || !spec.action)
			return null;
		const result = {
			key,
			action: spec.action,
			shift: !!eventLike.shiftKey,
		};
		if (spec.index !== undefined)
			result.index = spec.index;
		if (spec.payload !== undefined)
			result.payload = spec.payload;
		return result;
	}
	return null;
}

/**
 * Keyboard shortcut dispatcher.
 * options.bindings overrides DEFAULT_BINDINGS; options.allowModifiers lets
 * Ctrl/Alt/Meta combos through when a caller wants them.
 */
export default class Hotkeys {
	constructor (handlers = {}, options = {}) {
		this.handlers = handlers || {};
		this.bindings = options.bindings || DEFAULT_BINDINGS;
		this.allowModifiers = !!options.allowModifiers;
		this.eventType = options.eventType || 'keydown';
		this.target = null;
		this._listener = (event) => this.handle(event);
	}

	attach (target = (typeof window !== 'undefined' ? window : null)) {
		if (!target || typeof target.addEventListener !== 'function')
			return this;
		this.detach();
		this.target = target;
		target.addEventListener(this.eventType, this._listener, false);
		return this;
	}

	detach () {
		if (this.target && typeof this.target.removeEventListener === 'function')
			this.target.removeEventListener(this.eventType, this._listener, false);
		this.target = null;
		return this;
	}

	/**
	 * Handle one event-like object. Returns the mapped result or null.
	 * Calls preventDefault when mapped (if the event supports it) and invokes
	 * the matching handler by action name.
	 */
	handle (eventLike) {
		const mapped = mapKey(eventLike, this.bindings, { allowModifiers: this.allowModifiers });
		if (!mapped)
			return null;
		if (typeof eventLike.preventDefault === 'function')
			eventLike.preventDefault();
		const handler = this.handlers[mapped.action];
		if (typeof handler === 'function')
			handler(mapped);
		return mapped;
	}
}
