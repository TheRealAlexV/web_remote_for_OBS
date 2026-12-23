/**
 * Palette: grouped tile catalog (OBS / Control / Display / HTTP).
 *
 * Every item is a real <button> that adds at Grid.firstFreeSlot on click /
 * Enter / Space, and draggable="true" for pointer drag onto the canvas via
 * HTML5 drag-and-drop. Touch and keyboard users never need to drag.
 *
 * HTML is built only in render(); the module imports cleanly in Node.
 */
import { TILE_TYPES } from './schema.js';

export const PALETTE_GROUPS = [
	{
		id   : 'obs',
		title: 'OBS',
		items: [
			{ id: 'scene', type: 'scene', label: 'Scene', icon: 'film', hint: 'Scene tile with tally badge' },
			{ id: 'toggle', type: 'toggle', label: 'Toggle', icon: 'power', hint: 'On/off action tile' },
			{ id: 'fader', type: 'fader', label: 'Fader', icon: 'sliders', hint: 'Volume / level slider' },
			{ id: 'knob', type: 'knob', label: 'Knob', icon: 'circle', hint: 'Rotary control' },
			{ id: 'meter', type: 'meter', label: 'Meter', icon: 'volume', hint: 'Audio level meter' },
		],
	},
	{
		id   : 'control',
		title: 'Control',
		items: [
			{ id: 'button', type: 'button', label: 'Button', icon: 'play', hint: 'Press action tile' },
			{ id: 'tbar', type: 'tbar', label: 'T-Bar', icon: 'marker', hint: 'Transition bar' },
			{ id: 'timer', type: 'timer', label: 'Timer', icon: 'clock', hint: 'Stream / record uptime' },
		],
	},
	{
		id   : 'display',
		title: 'Display',
		items: [
			{ id: 'monitor', type: 'monitor', label: 'Monitor', icon: 'eye', hint: 'Live preview image' },
			{ id: 'media', type: 'media', label: 'Media', icon: 'camera', hint: 'Media source preview' },
			{ id: 'label', type: 'label', label: 'Label', icon: 'type', hint: 'Plain text heading' },
			{ id: 'status', type: 'status', label: 'Status', icon: 'radio', hint: 'Read-only value text' },
		],
	},
	{
		id   : 'http',
		title: 'HTTP',
		items: [
			{
				id    : 'http-request',
				type  : 'button',
				label : 'HTTP request',
				icon  : 'link',
				hint  : 'Button that sends an HTTP request',
				preset: {
					label : 'HTTP',
					actions: {
						press: [{ adapter: 'http', type: 'request', params: { method: 'GET', path: '/' } }],
					},
				},
			},
			{
				id    : 'http-status',
				type  : 'status',
				label : 'HTTP poll',
				icon  : 'link',
				hint  : 'Status tile polling an HTTP endpoint',
				preset: {
					label   : 'HTTP status',
					feedback: [{ adapter: 'http', type: 'poll', params: { method: 'GET', path: '/', everyMs: 5000 } }],
				},
			},
		],
	},
];

export function paletteItem (id) {
	for (const group of PALETTE_GROUPS) {
		const found = group.items.find((item) => item.id === id);
		if (found)
			return { ...found, group: group.id };
	}
	return null;
}

export function paletteItemForType (type) {
	for (const group of PALETTE_GROUPS) {
		const found = group.items.find((item) => item.type === type && !item.preset);
		if (found)
			return found;
	}
	return null;
}

export function createTileOverrides (item) {
	const overrides = { type: item.type };

	if (item.preset) {
		const p = item.preset;
		if (p.label !== undefined) overrides.label = p.label;
		if (p.actions !== undefined) overrides.actions = JSON.parse(JSON.stringify(p.actions));
		if (p.feedback !== undefined) overrides.feedback = JSON.parse(JSON.stringify(p.feedback));
		if (p.value !== undefined) overrides.value = JSON.parse(JSON.stringify(p.value));
		if (p.style !== undefined) overrides.style = JSON.parse(JSON.stringify(p.style));
		if (p.safety !== undefined) overrides.safety = JSON.parse(JSON.stringify(p.safety));
		if (p.icon !== undefined) overrides.icon = p.icon;
	} else if (TILE_TYPES[item.type]) {
		overrides.label = item.label;
	}

	return overrides;
}

export class Palette {
	constructor (opts = {}) {
		this.opts = opts;
		this.el = null;
		this.canvasEl = null;
		this._dragging = null;
		this._bound = {};
		this._rendered = false;
	}

	mount (el) {
		this.el = el;
		if (!el) return this;
		this._render();
		return this;
	}

	_render () {
		const el = this.el;
		if (!el) return;
		const doc = el.ownerDocument;
		el.textContent = '';
		el.classList.add('cb-palette');
		el.setAttribute('aria-label', 'Tile palette');

		const heading = doc.createElement('div');
		heading.className = 'cb-palette__heading';
		heading.textContent = 'Tiles';
		el.appendChild(heading);

		for (const group of PALETTE_GROUPS) {
			const section = doc.createElement('section');
			section.className = 'cb-palette__group';
			section.dataset.group = group.id;

			const h = doc.createElement('h3');
			h.textContent = group.title;
			section.appendChild(h);

			const list = doc.createElement('div');
			list.className = 'cb-palette__items';
			list.setAttribute('role', 'group');
			list.setAttribute('aria-label', group.title);

			for (const item of group.items) {
				const btn = doc.createElement('button');
				btn.type = 'button';
				btn.className = 'cb-palette__item';
				btn.dataset.type = item.type;
				btn.dataset.itemId = item.id;
				btn.dataset.group = group.id;
				btn.draggable = true;
				btn.title = item.hint + ' — click to add, or drag onto the canvas';
				btn.setAttribute('aria-label', 'Add ' + item.label + ' tile. ' + item.hint);
				btn.textContent = item.label;

				btn.addEventListener('click', (ev) => {
					ev.preventDefault();
					const full = paletteItem(item.id);
					if (this.opts.onAdd) this.opts.onAdd(full);
				});
				btn.addEventListener('dragstart', (ev) => this._onDragStart(ev, item));
				btn.addEventListener('dragend', (ev) => this._onDragEnd(ev));
				list.appendChild(btn);
			}

			section.appendChild(list);
			el.appendChild(section);
		}

		this._rendered = true;
	}

	/** Bind HTML5 drop targets on the canvas (called by SurfaceApp on mount). */
	bindCanvas (canvasEl) {
		if (!canvasEl || this.canvasEl === canvasEl)
			return;
		this.unbindCanvas();
		this.canvasEl = canvasEl;
		const b = this._bound;

		b.dragover = (ev) => {
			const item = this._currentItem(ev);
			if (!item) return;
			ev.preventDefault();
			if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
			if (this.opts.onDragPreview) this.opts.onDragPreview(item, ev.clientX, ev.clientY);
		};
		b.dragleave = (ev) => {
			if (!canvasEl.contains(ev.relatedTarget) && this.opts.onDragPreview)
				this.opts.onDragPreview(null, 0, 0);
		};
		b.drop = (ev) => {
			const item = this._currentItem(ev);
			if (!item) return;
			ev.preventDefault();
			this._dragging = null;
			if (this.opts.onDragPreview) this.opts.onDragPreview(null, 0, 0);
			if (this.opts.onDropAt) this.opts.onDropAt(item, ev.clientX, ev.clientY);
		};

		canvasEl.addEventListener('dragover', b.dragover);
		canvasEl.addEventListener('dragleave', b.dragleave);
		canvasEl.addEventListener('drop', b.drop);
	}

	unbindCanvas () {
		if (!this.canvasEl) return;
		const b = this._bound;
		this.canvasEl.removeEventListener('dragover', b.dragover);
		this.canvasEl.removeEventListener('dragleave', b.dragleave);
		this.canvasEl.removeEventListener('drop', b.drop);
		this.canvasEl = null;
	}

	_currentItem (ev) {
		let id = this._dragging;
		if (!id && ev && ev.dataTransfer && ev.dataTransfer.getData) {
			try {
				id = ev.dataTransfer.getData('application/x-ctrlbox-tile');
			} catch { id = null; }
		}
		return id ? paletteItem(id) : null;
	}

	_onDragStart (ev, item) {
		this._dragging = item.id;
		if (ev.dataTransfer) {
			ev.dataTransfer.effectAllowed = 'copy';
			try {
				ev.dataTransfer.setData('application/x-ctrlbox-tile', item.id);
				ev.dataTransfer.setData('text/plain', item.id);
			} catch { /* ignore */ }
		}
		if (this.opts.onDragStart) this.opts.onDragStart(item);
	}

	_onDragEnd () {
		this._dragging = null;
		if (this.opts.onDragPreview) this.opts.onDragPreview(null, 0, 0);
	}

	destroy () {
		this.unbindCanvas();
		if (this.el) this.el.textContent = '';
		this.el = null;
	}
}

export default Palette;
