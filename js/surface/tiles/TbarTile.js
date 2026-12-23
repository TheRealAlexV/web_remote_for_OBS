/**
 * TbarTile: horizontal transition bar with a dragged handle. Releasing sends
 * the tile's press action with position (0..1) and release:true, then snaps
 * the handle back to 0. Wider cells (w >= 4) also show Cut/Auto buttons when
 * the matching press/release actions are configured.
 */
import { createShell } from './base.js';

export function tbarRatio (clientX, rect) {
	if (!rect || !(Number(rect.width) > 0))
		return 0;
	return Math.min(1, Math.max(0, (clientX - (rect.left || 0)) / rect.width));
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx);
	const track = doc.createElement('span');
	const handle = doc.createElement('span');
	const buttons = doc.createElement('span');

	track.className = 'cb-tbar__track';
	handle.className = 'cb-tbar__handle';
	handle.setAttribute('aria-hidden', 'true');
	buttons.className = 'cb-tbar__buttons';

	track.appendChild(handle);
	shell.parts.content.appendChild(track);
	shell.parts.content.appendChild(buttons);

	let ratio = 0;
	let dragging = false;

	const paint = () => {
		const bounded = Math.min(1, Math.max(0, ratio));
		shell.root.style.setProperty('--cb-tbar-ratio', bounded.toFixed(4));
		handle.style.setProperty('--cb-tbar-ratio', bounded.toFixed(4));
		handle.style.left = (bounded * 100) + '%';
		shell.hit.setAttribute('role', 'slider');
		shell.hit.setAttribute('aria-label', tile.label || 'T-Bar');
		shell.hit.setAttribute('aria-orientation', 'horizontal');
		shell.hit.setAttribute('aria-valuemin', '0');
		shell.hit.setAttribute('aria-valuemax', '100');
		shell.hit.setAttribute('aria-valuenow', String(Math.round(ratio * 100)));
	};

	const makeButtons = (nextTile) => {
		buttons.textContent = '';
		if (Number(nextTile.w) < 4) return;
		const press = Array.isArray(nextTile.actions && nextTile.actions.press) ? nextTile.actions.press : [];
		const release = Array.isArray(nextTile.actions && nextTile.actions.release) ? nextTile.actions.release : [];
		const add = (label, fn, title) => {
			const btn = doc.createElement('button');
			btn.type = 'button';
			btn.className = 'cb-btn cb-tbar__btn';
			btn.textContent = label;
			btn.title = title;
			btn.addEventListener('click', (ev) => {
				ev.stopPropagation();
				if (ctx.isEditing && ctx.isEditing()) { if (ctx.activate) ctx.activate(nextTile, ev); return; }
				fn(ev);
			});
			buttons.appendChild(btn);
		};
		if (press.length) add('Cut', (ev) => { ratio = 1; paint(); if (ctx.tbarCommit) ctx.tbarCommit(nextTile, 1, false); ratio = 0; paint(); }, 'Runs the Press action');
		if (release.length) add('Auto', () => { if (ctx.runPhase) ctx.runPhase(nextTile, 'release'); }, 'Runs the Release action');
	};

	const ctrl = {
		type: 'tbar',
		el  : shell.root,
		shell,
		get value () { return ratio; },
		update (nextTile, derived) {
			shell.parts.labelEl.textContent = nextTile.label || '';
			shell.parts.iconEl.hidden = !nextTile.icon;
			shell.root.dataset.state = derived && derived.state ? derived.state : 'idle';
			shell.root.dataset.stylePreset = (nextTile.style && nextTile.style.preset) || 'default';
			shell.root.dataset.styleSize = (nextTile.style && nextTile.style.size) || 'md';
			if (derived && (derived.state === 'locked' || derived.state === 'disabled'))
				shell.hit.setAttribute('aria-disabled', 'true');
			else
				shell.hit.removeAttribute('aria-disabled');
			makeButtons(nextTile);
			paint();
		},
		destroy () { shell.root.remove(); },
	};

	const onDown = (ev) => {
		if (ctx.isEditing && ctx.isEditing()) return;
		if (shell.hit.getAttribute('aria-disabled') === 'true') return;
		dragging = true;
		shell.root.dataset.dragging = 'true';
		ratio = tbarRatio(ev.clientX, shell.hit.getBoundingClientRect());
		paint();
		if (shell.hit.setPointerCapture) {
			try { shell.hit.setPointerCapture(ev.pointerId); } catch {}
		}
		ev.preventDefault();
	};
	const onMove = (ev) => {
		if (!dragging) return;
		ratio = tbarRatio(ev.clientX, shell.hit.getBoundingClientRect());
		paint();
		ev.preventDefault();
	};
	const onUp = () => {
		if (!dragging) return;
		dragging = false;
		delete shell.root.dataset.dragging;
		const committed = ratio;
		if (ctx.tbarCommit) ctx.tbarCommit(tile, committed, true);
		ratio = 0;
		paint();
	};

	shell.hit.addEventListener('pointerdown', onDown);
	shell.hit.addEventListener('pointermove', onMove);
	shell.hit.addEventListener('pointerup', onUp);
	shell.hit.addEventListener('pointercancel', () => { dragging = false; ratio = 0; paint(); });
	shell.hit.addEventListener('keydown', (ev) => {
		if (ctx.isEditing && ctx.isEditing()) return;
		if (['ArrowRight', 'ArrowUp'].includes(ev.key)) { ratio = Math.min(1, ratio + 0.05); paint(); ev.preventDefault(); ev.stopPropagation(); }
		else if (['ArrowLeft', 'ArrowDown'].includes(ev.key)) { ratio = Math.max(0, ratio - 0.05); paint(); ev.preventDefault(); ev.stopPropagation(); }
		else if (ev.key === 'Enter' || ev.key === ' ') {
			const committed = ratio > 0 ? ratio : 1;
			if (ctx.tbarCommit) ctx.tbarCommit(tile, committed, true);
			ratio = 0; paint(); ev.preventDefault(); ev.stopPropagation();
		}
	});
	shell.hit.addEventListener('click', (ev) => {
		if (ctx.isEditing && ctx.isEditing() && ctx.activate) ctx.activate(tile, ev);
	});

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create, tbarRatio };
