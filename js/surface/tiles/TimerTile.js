/**
 * TimerTile: mono HH:MM:SS display. Sources: stream / record / countdown
 * (tile.style.mode, tile.style.seconds). Read-only. Ticks only while mounted.
 */
import { createShell, applyShell, formatSeconds } from './base.js';

export function create (tile, ctx) {
	const shell = createShell(tile, ctx, { interactive: false });
	const valueEl = doc_create('time');

	function doc_create (tag) {
		return (ctx && ctx.document ? ctx.document : globalThis.document || null)?.createElement(tag);
	}

	valueEl.className = 'cb-timer__value';
	shell.parts.content.appendChild(valueEl);
	shell.root.dataset.mode = (tile.style && tile.style.mode) || 'stream';

	const state = { tile: tile, derived: null };
	const render = () => {
		let seconds = null;
		const mode = (state.tile && state.tile.style && state.tile.style.mode) || 'stream';

		if (mode === 'countdown') {
			const total = Number(state.tile && state.tile.style && state.tile.style.seconds);
			if (Number.isFinite(total) && total > 0) {
				const elapsed = (typeof ctx.now === 'function' ? Number(ctx.now()) : Date.now()) - startedAt;
				seconds = Math.max(0, Math.floor(total - elapsed / 1000));
			}
		} else if (state.derived && typeof state.derived.value === 'number' && Number.isFinite(state.derived.value)) {
			seconds = state.derived.value;
		}

		const text = seconds === null ? '--:--:--' : formatSeconds(seconds);
		valueEl.textContent = text;
		valueEl.setAttribute('datetime', 'PT' + (seconds === null ? 0 : Math.max(0, Math.floor(seconds))) + 'S');
		shell.root.dataset.state = (state.derived && state.derived.state) || 'idle';
	};

	let startedAt = (typeof ctx.now === 'function' ? Number(ctx.now()) : Date.now());
	let timer = null;

	const ctrl = {
		type: 'timer',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			state.tile = nextTile;
			state.derived = derived || null;
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			shell.root.dataset.mode = (nextTile.style && nextTile.style.mode) || 'stream';
			render();
		},
		destroy () {
			if (timer !== null) {
				clearInterval(timer);
				timer = null;
			}
			shell.root.remove();
		},
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	timer = setInterval(render, 1000);
	if (timer && typeof timer.unref === 'function') timer.unref();
	return ctrl;
}

export default { create };
