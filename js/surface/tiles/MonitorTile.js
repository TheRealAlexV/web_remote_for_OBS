/**
 * MonitorTile: live preview image with a name strip. Shows "No preview" when
 * no image is bound. Optional click runs the tile's press action when present.
 */
import { createShell, applyShell } from './base.js';

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const clickable = Array.isArray(tile.actions && tile.actions.press) && tile.actions.press.length > 0;
	const shell = createShell(tile, ctx, { interactive: clickable });
	const img = doc.createElement('img');
	const strip = doc.createElement('span');
	const placeholder = doc.createElement('span');

	img.className = 'cb-monitor__img';
	img.alt = '';
	img.hidden = true;
	strip.className = 'cb-monitor__name';
	placeholder.className = 'cb-monitor__placeholder';
	placeholder.textContent = 'No preview';

	shell.parts.labelEl.remove();
	shell.parts.content.textContent = '';
	shell.parts.content.appendChild(img);
	shell.parts.content.appendChild(placeholder);
	shell.parts.content.appendChild(strip);

	const ctrl = {
		type: 'monitor',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			const url = derived && typeof derived.url === 'string' ? derived.url
				: derived && typeof derived.preview === 'string' ? derived.preview
				: typeof nextTile.style.src === 'string' ? nextTile.style.src : '';
			strip.textContent = nextTile.label || '';
			if (url) {
				img.hidden = false;
				placeholder.hidden = true;
				if (img.getAttribute('src') !== url) img.setAttribute('src', url);
				shell.root.dataset.available = 'true';
			} else {
				img.hidden = true;
				img.removeAttribute('src');
				placeholder.hidden = false;
				shell.root.dataset.available = 'false';
			}
			shell.root.setAttribute('role', 'img');
			shell.root.setAttribute('aria-label', (nextTile.label || 'Monitor') + (url ? ' preview' : ' (no preview)'));
		},
		destroy () { shell.root.remove(); },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
