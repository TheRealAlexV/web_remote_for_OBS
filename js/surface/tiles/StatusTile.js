/**
 * StatusTile: read-only icon + text value (e.g. "Streaming 02:14:09").
 * data-level ok|warn|crit always carries a text prefix too ("! " / "!! ").
 */
import { createShell, applyShell, formatSeconds } from './base.js';

export function statusFromDerived (tile, derived) {
	const style = (tile && tile.style) || {};
	let level = 'ok';
	let text = '';

	if (derived && typeof derived.text === 'string' && derived.text !== '')
		text = derived.text;
	else if (derived && typeof derived.value === 'number' && Number.isFinite(derived.value)) {
		const warnAt = Number.isFinite(Number(style.warn)) ? Number(style.warn) : null;
		const critAt = Number.isFinite(Number(style.crit)) ? Number(style.crit) : null;
		if (style.format === 'time')
			text = formatSeconds(derived.value);
		else
			text = String(Math.round(derived.value * 100) / 100);
		if (critAt !== null && derived.value >= critAt) level = 'crit';
		else if (warnAt !== null && derived.value >= warnAt) level = 'warn';
	} else if (derived && derived.text === null && style.fallbackText)
		text = String(style.fallbackText);

	const prefix = level === 'crit' ? '!! ' : level === 'warn' ? '! ' : '';
	return { level, text: prefix + text };
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx, { interactive: false });
	const valueEl = doc.createElement('span');

	valueEl.className = 'cb-status__value';
	shell.parts.content.appendChild(valueEl);

	const ctrl = {
		type: 'status',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			const info = statusFromDerived(nextTile, derived);
			valueEl.textContent = info.text;
			shell.root.dataset.level = info.level;
			shell.root.setAttribute('role', 'status');
			shell.root.setAttribute('aria-live', 'off');
			shell.root.setAttribute('aria-label', [nextTile.label, info.text].filter(Boolean).join(': '));
		},
		destroy () { shell.root.remove(); },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create, statusFromDerived };
