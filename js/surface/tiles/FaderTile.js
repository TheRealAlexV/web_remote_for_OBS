/**
 * FaderTile: ARIA slider (vertical when h >= 2, horizontal on a 1-row strip).
 * Pointer drag + Arrow/Page keys. The value commits through ctx.commitValue.
 */
import { createShell, formatNumber } from './base.js';

export function faderValueFromPointer (clientX, clientY, rect, horizontal) {
	const bottom = (typeof rect.bottom !== 'undefined') ? rect.bottom : ((rect.top || 0) + (rect.height || 0));
	const size = horizontal ? (rect.width || 1) : (bottom - (rect.top || 0));
	const pos = horizontal ? (clientX - (rect.left || 0)) : (bottom - clientY);
	return Math.min(1, Math.max(0, pos / size));
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx);
	const horizontal = Number(tile.h) === 1;
	const thumb = doc.createElement('span');
	const valueEl = doc.createElement('span');
	const track = doc.createElement('span');

	thumb.className = 'cb-fader__thumb';
	track.className = 'cb-fader__track';
	valueEl.className = 'cb-tile__value';

	track.appendChild(thumb);
	shell.parts.content.appendChild(track);
	shell.parts.content.appendChild(valueEl);
	shell.root.dataset.orientation = horizontal ? 'horizontal' : 'vertical';

	let bounds = { min: 0, max: 1, step: 0.01, unit: '' };
	let current = 0;
	let dragging = false;

	const clamp = (v) => {
		const n = Number(v);
		if (!Number.isFinite(n)) return bounds.min;
		return Math.min(bounds.max, Math.max(bounds.min, n));
	};
	const snap = (v) => {
		const step = bounds.step > 0 ? bounds.step : 0.01;
		return clamp(Math.round((v - bounds.min) / step) * step + bounds.min);
	};
	const unit = () => (bounds.unit ? ' ' + bounds.unit : '');

	const paint = () => {
		const ratio = bounds.max === bounds.min ? 0 : (current - bounds.min) / (bounds.max - bounds.min);
		const bounded = Math.min(1, Math.max(0, ratio));
		shell.root.style.setProperty('--cb-fader-ratio', String(bounded));
		thumb.style.setProperty('--cb-fader-ratio', String(bounded));
		if (horizontal) {
			thumb.style.left = (bounded * 100) + '%';
			thumb.style.bottom = '';
		} else {
			thumb.style.bottom = (bounded * 100) + '%';
			thumb.style.left = '';
		}
		valueEl.textContent = formatNumber(current, bounds.step) + unit();
		shell.hit.setAttribute('aria-valuemin', String(bounds.min));
		shell.hit.setAttribute('aria-valuemax', String(bounds.max));
		shell.hit.setAttribute('aria-valuenow', String(current));
		shell.hit.setAttribute('aria-valuetext', valueEl.textContent);
	};

	const setValue = (v, commit) => {
		const next = snap(v);
		if (next === current)
			return;
		current = next;
		paint();
		if (commit && ctx.commitValue)
			ctx.commitValue(tile, current);
	};

	const range = (nextTile) => {
		const style = (nextTile && nextTile.style) || {};
		const isVolume = /volume|audio|level/i.test(String((nextTile.value && nextTile.value.bind) || ''));
		const min = Number.isFinite(Number(style.min)) ? Number(style.min) : (isVolume ? -60 : 0);
		const max = Number.isFinite(Number(style.max)) ? Number(style.max) : (isVolume ? 0 : 1);
		const step = Number.isFinite(Number(style.step)) && Number(style.step) > 0 ? Number(style.step) : (isVolume ? 1 : 0.01);
		const u = typeof style.unit === 'string' ? style.unit : (isVolume ? 'dB' : '');
		return { min, max, step, unit: u };
	};

	const ctrl = {
		type: 'fader',
		el  : shell.root,
		shell,
		get value () { return current; },
		update (nextTile, derived) {
			bounds = range(nextTile);
			if (derived && typeof derived.value === 'number' && Number.isFinite(derived.value))
				current = dragging ? clamp(current) : snap(derived.value);

			shell.parts.labelEl.textContent = nextTile.label || '';
			shell.parts.iconEl.hidden = !nextTile.icon;
			shell.root.dataset.state = derived && derived.state ? derived.state : 'idle';
			shell.root.dataset.stylePreset = (nextTile.style && nextTile.style.preset) || 'default';
			shell.root.dataset.styleSize = (nextTile.style && nextTile.style.size) || 'md';
			shell.hit.setAttribute('role', 'slider');
			shell.hit.setAttribute('aria-label', nextTile.label || 'Fader');
			shell.hit.setAttribute('aria-orientation', horizontal ? 'horizontal' : 'vertical');
			if (derived && (derived.state === 'locked' || derived.state === 'disabled'))
				shell.hit.setAttribute('aria-disabled', 'true');
			else
				shell.hit.removeAttribute('aria-disabled');
			paint();
		},
		destroy () {
			shell.root.remove();
		},
	};

	const onDown = (ev) => {
		if (ctx.isEditing && ctx.isEditing())
			return;
		if (shell.hit.getAttribute('aria-disabled') === 'true')
			return;
		dragging = true;
		shell.root.dataset.dragging = 'true';
		const rect = shell.hit.getBoundingClientRect();
		setValue(bounds.min + faderValueFromPointer(ev.clientX, ev.clientY, rect, horizontal) * (bounds.max - bounds.min), false);
		if (shell.hit.setPointerCapture) {
			try { shell.hit.setPointerCapture(ev.pointerId); } catch {}
		}
		ev.preventDefault();
	};
	const onMove = (ev) => {
		if (!dragging)
			return;
		const rect = shell.hit.getBoundingClientRect();
		setValue(bounds.min + faderValueFromPointer(ev.clientX, ev.clientY, rect, horizontal) * (bounds.max - bounds.min), false);
		ev.preventDefault();
	};
	const onUp = (ev) => {
		if (!dragging)
			return;
		dragging = false;
		delete shell.root.dataset.dragging;
		if (ctx.commitValue)
			ctx.commitValue(tile, current);
	};

	shell.hit.addEventListener('pointerdown', onDown);
	shell.hit.addEventListener('pointermove', onMove);
	shell.hit.addEventListener('pointerup', onUp);
	shell.hit.addEventListener('pointercancel', onUp);
	shell.hit.addEventListener('click', (ev) => {
		ev.stopPropagation();
		if (ctx.isEditing && ctx.isEditing())
			ctx.activate(tile, ev);
	});
	shell.hit.addEventListener('keydown', (ev) => {
		if (ctx.isEditing && ctx.isEditing())
			return;
		const page = ev.key === 'PageUp' ? 10 : ev.key === 'PageDown' ? -10 : 1;
		let delta = 0;
		const plus = horizontal ? ['ArrowRight', 'ArrowUp'] : ['ArrowUp', 'ArrowRight'];
		const minus = horizontal ? ['ArrowLeft', 'ArrowDown'] : ['ArrowDown', 'ArrowLeft'];

		if (plus.includes(ev.key)) delta = page;
		else if (minus.includes(ev.key)) delta = -page;
		else if (ev.key === 'Home') { setValue(bounds.min, true); ev.preventDefault(); return; }
		else if (ev.key === 'End') { setValue(bounds.max, true); ev.preventDefault(); return; }
		else return;

		setValue(current + delta * bounds.step, true);
		ev.preventDefault();
		ev.stopPropagation();
	});

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create, faderValueFromPointer };
