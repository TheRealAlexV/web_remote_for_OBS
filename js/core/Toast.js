/**
 * Toast: small transient status messages.
 *
 * Lazily creates one aria-live container in document.body. Safe no-op when
 * document is absent (Node import/tests).
 */

const CONTAINER_ID = 'ctrlbox-toasts';

function ensureContainer () {
	if (typeof document === 'undefined' || !document || !document.body)
		return null;

	let box = document.getElementById(CONTAINER_ID);

	if (!box) {
		box = document.createElement('div');
		box.id = CONTAINER_ID;
		box.setAttribute('aria-live', 'polite');
		box.setAttribute('role', 'status');
		box.style.position = 'fixed';
		box.style.right = '12px';
		box.style.bottom = '12px';
		box.style.zIndex = '9999';
		box.style.display = 'flex';
		box.style.flexDirection = 'column';
		box.style.gap = '6px';
		box.style.pointerEvents = 'none';
		document.body.appendChild(box);
	}

	return box;
}

const LEVEL_COLORS = {
	info   : '#222',
	success: '#1b5e20',
	warn   : '#8a5a00',
	error  : '#8e1b1b',
};

export function toast (msg, level = 'info', opts = {}) {
	const box = ensureContainer();

	if (!box)
		return null;

	const el = document.createElement('div');
	el.className = 'ctrlbox-toast ctrlbox-toast-' + level;
	el.textContent = String(msg ?? '');
	el.style.background = LEVEL_COLORS[level] || LEVEL_COLORS.info;
	el.style.color = '#fff';
	el.style.padding = '8px 12px';
	el.style.borderRadius = '4px';
	el.style.fontSize = '13px';
	el.style.pointerEvents = 'auto';

	box.appendChild(el);

	const ms = Number.isFinite(opts.duration) ? opts.duration : (level === 'error' ? 5000 : 3000);

	if (typeof setTimeout === 'function' && ms > 0) {
		setTimeout(() => {
			if (el.parentNode)
				el.parentNode.removeChild(el);

			if (box.childNodes.length === 0 && box.parentNode)
				box.parentNode.removeChild(box);
		}, ms);
	}

	return el;
}

export default toast;
