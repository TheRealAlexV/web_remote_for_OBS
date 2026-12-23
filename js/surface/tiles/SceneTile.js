/** SceneTile: scene label with a text tally badge (PROGRAM / PREVIEW). */
import { createShell, applyShell } from './base.js';

export function create (tile, ctx) {
	const shell = createShell(tile, ctx);
	const ctrl = {
		type: 'scene',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			shell.root.dataset.tally = derived && derived.tallyState ? derived.tallyState : 'off';
			shell.hit.setAttribute('aria-pressed', derived && derived.tallyState !== 'off' ? 'true' : 'false');
		},
		destroy () { shell.root.remove(); },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
