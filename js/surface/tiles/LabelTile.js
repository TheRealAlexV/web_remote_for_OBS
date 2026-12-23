/** LabelTile: plain text, no border/background, not focusable (UX section 3). */
import { createShell, applyShell } from './base.js';

export function create (tile, ctx) {
	const shell = createShell(tile, ctx, { interactive: false });
	const ctrl = {
		type: 'label',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			shell.parts.badgeEl.hidden = true;
			shell.root.dataset.styleSize = (nextTile.style && nextTile.style.size) || 'md';
		},
		destroy () { shell.root.remove(); },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
