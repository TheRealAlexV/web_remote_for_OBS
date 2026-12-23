/** ToggleTile: on/off tile; the "ON"/"OFF" word is the non-colour cue. */
import { createShell, applyShell } from './base.js';

export function create (tile, ctx) {
	const shell = createShell(tile, ctx);
	const ctrl = {
		type: 'toggle',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			const d = { ...(derived || {}) };
			const on = !!d.on;
			d.badge = d.badge || (on ? 'ON' : 'OFF');
			applyShell(ctx, shell, nextTile, d, { editing: ctx.isEditing && ctx.isEditing() });
		},
		destroy () {
			shell.root.remove();
		},
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create };
