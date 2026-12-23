/**
 * MediaTile: image/media source tile with a name strip and a "No preview"
 * placeholder. Value may arrive as derived.url (http/css source) or style.src.
 */
import { createShell } from './base.js';

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx);
	const img = doc.createElement('img');
	const placeholder = doc.createElement('span');

	img.className = 'cb-media__img';
	img.alt = '';
	img.hidden = true;
	placeholder.className = 'cb-media__placeholder';
	placeholder.textContent = 'No preview';
	shell.parts.content.appendChild(img);
	shell.parts.content.appendChild(placeholder);

	const ctrl = {
		type: 'media',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			shell.parts.labelEl.textContent = nextTile.label || '';
			shell.parts.iconEl.hidden = !nextTile.icon;
			shell.root.dataset.state = derived && derived.state ? derived.state : 'idle';
			shell.root.dataset.stylePreset = (nextTile.style && nextTile.style.preset) || 'default';
			shell.root.dataset.styleSize = (nextTile.style && nextTile.style.size) || 'md';
			const url = derived && typeof derived.url === 'string' ? derived.url
				: typeof nextTile.style.src === 'string' ? nextTile.style.src : '';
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
			if (derived && (derived.state === 'locked' || derived.state === 'disabled'))
				shell.hit.setAttribute('aria-disabled', 'true');
			else
				shell.hit.removeAttribute('aria-disabled');
		},
		destroy () { shell.root.remove(); },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
