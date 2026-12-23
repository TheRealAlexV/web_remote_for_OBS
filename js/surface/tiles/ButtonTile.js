/** ButtonTile: momentary action tile (label + optional icon). */
import { createShell, applyShell } from './base.js';

export function create (tile, ctx) {
	const shell = createShell(tile, ctx);
	const ctrl = {
		type: 'button',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
		},
		destroy () {
			shell.root.remove();
		},
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
