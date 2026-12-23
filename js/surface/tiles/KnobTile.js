/**
 * KnobTile: round dial with a vertical drag and full ARIA slider keyboard
 * support. Dial geometry mirrors the existing .knob-dial look in style.css,
 * using --cb-* tokens only (CSS lives in css/ctrlbox-surface.css).
 */
import { createShell, formatNumber } from './base.js';

export function knobValueFromDrag (startValue, startY, currentY, min, max, rangePx = 160) {
	const delta = (startY - currentY) / rangePx;
	return Math.min(max, Math.max(min, startValue + delta * (max - min)));
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx);
	const dial = doc.createElement('span');
	const needle = doc.createElement('span');
	const valueEl = doc.createElement('span');

	dial.className = 'knob-dial cb-knob__dial';
	needle.className = 'cb-knob__needle';
	valueEl.className = 'cb-tile__value cb-knob__value';
	dial.appendChild(needle);
	dial.setAttribute('aria-hidden', 'true');

	shell.parts.content.appendChild(dial);
	shell.parts.content.appendChild(valueEl);

	let bounds = { min: 0, max: 1, step: 0.01, unit: '' };
	let current = 0;
	let drag = null;

	const clamp = (v) => Math.min(bounds.max, Math.max(bounds.min, Number.isFinite(Number(v)) ? Number(v) : bounds.min));
	const snap = (v) => {
		const step = bounds.step > 0 ? bounds.step : 0.01;
		return clamp(Math.round((clamp(v) - bounds.min) / step) * step + bounds.min);
	};
	const range = (nextTile) => {
		const style = (nextTile && nextTile.style) || {};
		const isVolume = /volume|audio|level/i.test(String((nextTile.value && nextTile.value.bind) || ''));
		const u = typeof style.unit === 'string' ? style.unit : (isVolume ? 'dB' : '');
		return {
			min : Number.isFinite(Number(style.min)) ? Number(style.min) : (isVolume ? -60 : 0),
			max : Number.isFinite(Number(style.max)) ? Number(style.max) : (isVolume ? 0 : 1),
			step: Number.isFinite(Number(style.step)) && Number(style.step) > 0 ? Number(style.step) : (isVolume ? 1 : 0.01),
			unit: u,
		};
	};
	const paint = () => {
		const ratio = bounds.max === bounds.min ? 0 : (current - bounds.min) / (bounds.max - bounds.min);
		const deg = -135 + 270 * Math.min(1, Math.max(0, ratio));
		shell.root.style.setProperty('--cb-knob-angle', deg.toFixed(2) + 'deg');
		shell.root.style.setProperty('--cb-knob-ratio', Math.min(1, Math.max(0, ratio)).toFixed(4));
		valueEl.textContent = formatNumber(current, bounds.step) + (bounds.unit ? ' ' + bounds.unit : '');
		shell.hit.setAttribute('aria-valuemin', String(bounds.min));
		shell.hit.setAttribute('aria-valuemax', String(bounds.max));
		shell.hit.setAttribute('aria-valuenow', String(current));
		shell.hit.setAttribute('aria-valuetext', valueEl.textContent);
	};
	const setValue = (v, commit) => {
		const next = snap(v);
		if (next === current) return;
		current = next;
		paint();
		if (commit && ctx.commitValue) ctx.commitValue(tile, current);
	};

	const ctrl = {
		type: 'knob',
		el  : shell.root,
		shell,
		get value () { return current; },
		update (nextTile, derived) {
			bounds = range(nextTile);
			if (derived && typeof derived.value === 'number' && Number.isFinite(derived.value))
				current = drag ? clamp(current) : snap(derived.value);
			shell.parts.labelEl.textContent = nextTile.label || '';
			shell.parts.iconEl.hidden = !nextTile.icon;
			shell.root.dataset.state = derived && derived.state ? derived.state : 'idle';
			shell.root.dataset.stylePreset = (nextTile.style && nextTile.style.preset) || 'default';
			shell.root.dataset.styleSize = (nextTile.style && nextTile.style.size) || 'md';
			shell.hit.setAttribute('role', 'slider');
			shell.hit.setAttribute('aria-label', nextTile.label || 'Knob');
			if (derived && (derived.state === 'locked' || derived.state === 'disabled'))
				shell.hit.setAttribute('aria-disabled', 'true');
			else
				shell.hit.removeAttribute('aria-disabled');
			paint();
		},
		destroy () { shell.root.remove(); },
	};

	shell.hit.addEventListener('pointerdown', (ev) => {
		if (ctx.isEditing && ctx.isEditing()) return;
		if (shell.hit.getAttribute('aria-disabled') === 'true') return;
		drag = { y: ev.clientY, value: current };
		shell.root.dataset.dragging = 'true';
		if (shell.hit.setPointerCapture) {
			try { shell.hit.setPointerCapture(ev.pointerId); } catch {}
		}
		ev.preventDefault();
	});
	shell.hit.addEventListener('pointermove', (ev) => {
		if (!drag) return;
		setValue(knobValueFromDrag(drag.value, drag.y, ev.clientY, bounds.min, bounds.max), false);
		ev.preventDefault();
	});
	const endDrag = () => {
		if (!drag) return;
		drag = null;
		delete shell.root.dataset.dragging;
		if (ctx.commitValue) ctx.commitValue(tile, current);
	};
	shell.hit.addEventListener('pointerup', endDrag);
	shell.hit.addEventListener('pointercancel', endDrag);
	shell.hit.addEventListener('click', (ev) => {
		ev.stopPropagation();
		if (ctx.isEditing && ctx.isEditing()) ctx.activate(tile, ev);
	});
	shell.hit.addEventListener('keydown', (ev) => {
		if (ctx.isEditing && ctx.isEditing()) return;
		const page = ev.key === 'PageUp' ? 10 : ev.key === 'PageDown' ? -10 : 1;
		let delta = 0;
		if (ev.key === 'ArrowUp' || ev.key === 'ArrowRight') delta = page;
		else if (ev.key === 'ArrowDown' || ev.key === 'ArrowLeft') delta = -page;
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

export default { create, knobValueFromDrag };
