/**
 * MeterTile: audio level bar(s) drawn through js/VUMeter.js when canvas 2D is
 * available, with a text readout and a non-colour "CLIP" marker. Read-only.
 */
import { createShell, applyShell } from './base.js';
import { VUMeter } from '../../VUMeter.js';

export function meterLevels (value) {
	if (Array.isArray(value)) {
		const out = [];
		for (const channel of value) {
			if (Array.isArray(channel))
				out.push(channel.filter((v) => typeof v === 'number'));
			else if (typeof channel === 'number' && Number.isFinite(channel))
				out.push([channel, channel, channel]);
		}
		return out;
	}
	if (typeof value === 'number' && Number.isFinite(value))
		return [[value, value, value]];
	return [];
}

export function meterDbText (levels) {
	const list = Array.isArray(levels) ? levels : [];
	let max = 0;
	for (const ch of list) {
		const m = Array.isArray(ch) ? Number(ch[0]) : Number(ch);
		if (Number.isFinite(m) && m > max) max = m;
	}
	if (!(max > 0)) return '-inf dB';
	const db = 20 * Math.log10(max);
	const clip = max > 1 ? ' CLIP' : '';
	return db.toFixed(1) + ' dB' + clip;
}

export function create (tile, ctx) {
	const doc = (ctx && ctx.document) || (typeof globalThis !== 'undefined' ? globalThis.document : null);
	if (!doc)
		throw new Error('create() requires a DOM (ctx.document or globalThis.document)');
	const shell = createShell(tile, ctx, { interactive: false });
	const canvas = (globalThis.document || ctx.document).createElement('canvas');
	const readout = doc.createElement('span');

	canvas.className = 'cb-meter__canvas';
	canvas.setAttribute('aria-hidden', 'true');
	readout.className = 'cb-tile__value cb-meter__readout';
	shell.parts.content.appendChild(canvas);
	shell.parts.content.appendChild(readout);
	shell.root.dataset.orientation = Number(tile.h) === 1 ? 'horizontal' : 'vertical';

	let vu = null;
	try {
		if (typeof canvas.getContext === 'function')
			vu = new VUMeter(canvas, -60, 1200);
	} catch {
		vu = null;
	}

	let lastAria = -1;
	let current = 0;

	const ctrl = {
		type: 'meter',
		el  : shell.root,
		shell,
		update (nextTile, derived) {
			applyShell(ctx, shell, nextTile, derived, { editing: ctx.isEditing && ctx.isEditing() });
			const raw = derived ? derived.value : null;
			const levels = meterLevels(raw);
			current = levels.length ? Number(levels[0][0]) : 0;

			if (vu) {
				vu.set(levels);
				try { vu.draw(); } catch { /* canvas unavailable */ }
			}

			const text = meterDbText(levels);
			readout.textContent = text;
			shell.root.dataset.clip = current > 1 ? 'true' : 'false';
			shell.root.dataset.level = current > 0.9 ? 'clip' : current > 0.5 ? 'warn' : 'ok';
			shell.root.setAttribute('role', 'meter');
			shell.root.setAttribute('aria-label', nextTile.label || 'Audio meter');
			shell.root.setAttribute('aria-valuemin', '-60');
			shell.root.setAttribute('aria-valuemax', '0');
			const aria = Math.round(Math.max(-60, Math.min(0, current > 0 ? 20 * Math.log10(current) : -60)) * 2) / 2;
			if (aria !== lastAria) {
				lastAria = aria;
				shell.root.setAttribute('aria-valuenow', String(aria));
				shell.root.setAttribute('aria-valuetext', text);
			}
		},
		destroy () { shell.root.remove(); vu = null; },
	};

	ctrl.update(tile, ctx.getDerived ? ctx.getDerived(tile) : { state: 'idle' });
	return ctrl;
}

export default { create, meterLevels, meterDbText };
