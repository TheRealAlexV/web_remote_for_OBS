/**
 * CtrlBox action registry.
 *
 * An action descriptor is plain data:
 *
 *	{ adapter: 'obs' | 'http', type: '<string>', params: { ... }, delayMs?: number }
 *
 * run(action, ctx) gates the call in this order:
 *	1. LOCK     ctx.settings.lock and the tile is lockable -> refused.
 *	2. CONFIRM  tile/action confirm policy: 'twoClick' arms for 3000 ms and
 *	            executes on the second press; 'hold' needs 600 ms held.
 *	3. RUN      adapter.run(action, ctx), raced against an 8000 ms timeout.
 *	4. REPORT   ctx.flash(tile.id, ok) and ctx.toast(message, level) on failure
 *	            (or when the adapter returns a toast/message on success).
 *
 * Execution context (ctx) — every external interaction is injectable:
 *
 *	{
 *		wrc: { call(requestType, requestData), safeCall(requestType, requestData) },
 *		settings: {
 *			lock?: boolean,               // global edit lock (LOCK gate)
 *			endpoints?: Endpoint[],       // HTTP endpoints (httpAdapter)
 *			screenshotDir?: string,       // OBS SaveSourceScreenshot directory
 *			vars?: { [key]: value },      // base template variables
 *			token?: string,               // optional CtrlBox server bearer token
 *			origin?: string               // optional proxy origin override
 *		},
 *		endpoints?: Endpoint[],           // overrides settings.endpoints
 *		vars?: { [key]: value },          // per-call {{var}} values
 *		toast?: (msg, level) => void,     // level: 'error' | 'warn' | 'success' | 'info'
 *		flash?: (tileId, ok) => void,     // clear the ~400 ms flash in the caller
 *		setArmed?: (tileId, bool) => void,// twoClick armed visual
 *		tile?: {
 *			id: string,
 *			label?: string,
 *			lockable?: boolean,           // default true; false skips the LOCK gate
 *			safety?: {
 *				confirm?: 'none' | 'twoClick' | 'hold', // overrides action default
 *				lockable?: boolean
 *			}
 *		},
 *		state?: ObsState-like,            // see obsAdapter.js; function also accepted
 *		fetch?: typeof fetch,             // httpAdapter transport
 *		now?: () => number,               // ms clock (default Date.now)
 *		setTimeout?: (fn, ms) => handle,  // timers (default global setTimeout)
 *		clearTimeout?: (handle) => void,
 *		sleep?: (ms) => Promise<void>,    // sequence delays (default setTimeout)
 *		holdMs?: number,                  // 'hold' measured duration
 *		pressStartedAt?: number,          // 'hold' start timestamp from ctx.now()
 *		requestId?: string,               // template variable
 *		origin?: string                   // proxy origin override
 *	}
 */

export const ACTION_TIMEOUT_MS = 8000;
export const CONFIRM_ARM_MS = 3000;
export const HOLD_MS = 600;

const CONFIRM_MODES = new Set(['none', 'twoClick', 'hold']);
const PARAM_TYPES = new Set(['string', 'number', 'boolean', 'select', 'json', 'color']);

function nowOf (ctx) {
	const value = typeof ctx.now === 'function' ? ctx.now() : ctx.now;
	return typeof value === 'number' && Number.isFinite(value) ? value : Date.now();
}

function schedule (ctx, fn, ms) {
	if (typeof ctx.setTimeout === 'function')
		return ctx.setTimeout(fn, ms);
	return globalThis.setTimeout(fn, ms);
}

function cancel (ctx, handle) {
	if (handle === undefined || handle === null)
		return;
	if (typeof ctx.clearTimeout === 'function')
		ctx.clearTimeout(handle);
	else
		globalThis.clearTimeout(handle);
}

function sleep (ctx, ms) {
	if (typeof ctx.sleep === 'function')
		return Promise.resolve(ctx.sleep(ms));
	return new Promise((resolve) => schedule(ctx, resolve, ms));
}

function errorText (err) {
	if (!err)
		return 'Action failed';
	if (typeof err === 'string')
		return err;
	if (err.message)
		return String(err.message);
	return String(err);
}

function tileKey (tile) {
	return (tile && tile.id !== undefined && tile.id !== null) ? `tile:${tile.id}` : 'tile:__default__';
}

function cleanParam (param) {
	if (!param || typeof param !== 'object')
		return null;
	const out = {
		name: String(param.name),
		type: PARAM_TYPES.has(param.type) ? param.type : 'string',
		label: param.label !== undefined ? String(param.label) : String(param.name),
	};
	if (param.required)
		out.required = true;
	if (param.default !== undefined && param.default !== null)
		out.default = param.default;
	if (param.options !== undefined)
		out.options = Array.isArray(param.options) ? param.options : [];
	if (param.help)
		out.help = String(param.help);
	return out;
}

function cleanFeedback (adapter, item) {
	let source = item;
	if (typeof item === 'string') {
		const catalog = Array.isArray(adapter.feedback) ? adapter.feedback : [];
		source = catalog.find((entry) => entry && entry.type === item) || { type: item, label: item, params: [] };
	}
	if (!source || typeof source !== 'object' || !source.type)
		return null;
	return {
		type: String(source.type),
		label: source.label !== undefined ? String(source.label) : String(source.type),
		params: Array.isArray(source.params) ? source.params.map(cleanParam).filter(Boolean) : [],
	};
}

export class ActionRegistry {
	constructor (options = {}) {
		this.adapters = new Map();
		this.armed = new Map(); // tile key -> { at, timer, token }
		// Gate flags exist so tests can prove each gate check fails when removed.
		this.gates = { lock: true, confirm: true, timeout: true, ...(options.gates || {}) };
	}

	registerAdapter (adapter) {
		if (!adapter || typeof adapter !== 'object')
			throw new TypeError('adapter must be an object');
		if (typeof adapter.id !== 'string' || !adapter.id)
			throw new TypeError('adapter.id must be a non-empty string');
		if (typeof adapter.run !== 'function')
			throw new TypeError(`adapter ${adapter.id} needs a run(action, ctx) function`);
		const normalized = {
			id: adapter.id,
			label: adapter.label || adapter.id,
			actions: Array.isArray(adapter.actions) ? adapter.actions : [],
			feedback: Array.isArray(adapter.feedback) ? adapter.feedback : [],
			run: adapter.run,
		};
		this.adapters.set(normalized.id, normalized);
		return normalized;
	}

	getAdapter (id) {
		return this.adapters.get(id) || null;
	}

	describe () {
		return {
			adapters: [...this.adapters.values()].map((adapter) => ({
				id: adapter.id,
				label: adapter.label,
				actions: adapter.actions.map((action) => {
					const out = {
						type: action.type,
						label: action.label || action.type,
						confirm: CONFIRM_MODES.has(action.confirm) ? action.confirm : 'none',
						params: Array.isArray(action.params) ? action.params.map(cleanParam).filter(Boolean) : [],
						feedback: Array.isArray(action.feedback) ? action.feedback.map((item) => cleanFeedback(adapter, item)).filter(Boolean) : [],
					};
					if (action.help)
						out.help = String(action.help);
					return out;
				}),
			})),
		};
	}

	async run (action, ctx = {}) {
		ctx = ctx || {};
		if (!action || typeof action !== 'object' || !action.adapter || !action.type)
			return this._report(ctx, action, { ok: false, error: 'Invalid action descriptor' });

		const adapter = this.getAdapter(action.adapter);
		if (!adapter)
			return this._report(ctx, action, { ok: false, error: `Unknown adapter: ${action.adapter}` });

		const meta = this._actionMeta(adapter, action.type);

		if (this.gates.lock) {
			const refused = this._gateLock(ctx);
			if (refused)
				return refused;
		}

		if (this.gates.confirm) {
			const confirm = this._confirmMode(meta, ctx);
			if (confirm === 'twoClick') {
				const pending = this._gateTwoClick(ctx);
				if (pending)
					return pending;
			} else if (confirm === 'hold') {
				const held = this._gateHold(ctx);
				if (held)
					return held;
			}
		}

		const raw = await this._execute(adapter, action, ctx);
		const result = this._normalize(raw);
		return this._report(ctx, action, result);
	}

	async runSequence (actions, ctx = {}) {
		ctx = ctx || {};
		const list = Array.isArray(actions) ? actions : [];
		const results = [];
		for (let i = 0; i < list.length; i++) {
			const action = list[i];
			const res = await this.run(action, ctx);
			results.push(res);
			if (!res.ok)
				return { ok: false, error: res.error || 'Action failed', failedIndex: i, results };
			if (i < list.length - 1) {
				const delay = action && typeof action === 'object' ? Number(action.delayMs) : 0;
				if (Number.isFinite(delay) && delay > 0)
					await sleep(ctx, delay);
			}
		}
		return { ok: true, results };
	}

	_actionMeta (adapter, type) {
		return adapter.actions.find((entry) => entry && entry.type === type) || null;
	}

	_confirmMode (meta, ctx) {
		const tile = ctx.tile || {};
		const explicit = (tile.safety && tile.safety.confirm) || tile.confirm;
		const mode = explicit || (meta && meta.confirm) || 'none';
		return CONFIRM_MODES.has(mode) ? mode : 'none';
	}

	_gateLock (ctx) {
		const tile = ctx.tile || {};
		const lockable = tile.lockable !== false && (!tile.safety || tile.safety.lockable !== false);
		if (ctx.settings && ctx.settings.lock && lockable)
			return { ok: false, refused: true, gate: 'lock', error: 'Tile is locked' };
		return null;
	}

	_gateTwoClick (ctx) {
		const tile = ctx.tile || null;
		const tileId = tile ? tile.id : null;
		const key = tileKey(tile);
		const now = nowOf(ctx);
		const setArmed = (value) => {
			if (typeof ctx.setArmed === 'function') {
				try { ctx.setArmed(tileId, value); } catch { /* caller-owned */ }
			}
		};

		const current = this.armed.get(key);
		if (current) {
			const age = now - current.at;
			if (age >= 0 && age <= CONFIRM_ARM_MS) {
				// Second press inside the window: clear the arm, execute.
				cancel(ctx, current.timer);
				this.armed.delete(key);
				setArmed(false);
				return null;
			}
			// Expired (clock advanced before the cleanup timer ran): clear and re-arm.
			cancel(ctx, current.timer);
			this.armed.delete(key);
			setArmed(false);
		}

		const token = {};
		const timer = schedule(ctx, () => {
			const active = this.armed.get(key);
			if (active && active.token === token) {
				this.armed.delete(key);
				setArmed(false);
			}
		}, CONFIRM_ARM_MS);

		this.armed.set(key, { at: now, timer, token });
		setArmed(true);
		return {
			ok: true,
			pending: true,
			armed: true,
			gate: 'confirm',
			confirm: 'twoClick',
			expiresInMs: CONFIRM_ARM_MS,
		};
	}

	_gateHold (ctx) {
		const now = nowOf(ctx);
		let held = null;
		if (ctx.holdMs !== undefined && ctx.holdMs !== null)
			held = Number(ctx.holdMs);
		else if (ctx.pressStartedAt !== undefined && ctx.pressStartedAt !== null)
			held = now - Number(ctx.pressStartedAt);
		if (Number.isFinite(held) && held >= HOLD_MS)
			return null;
		return {
			ok: false,
			refused: true,
			gate: 'confirm',
			confirm: 'hold',
			heldMs: Number.isFinite(held) ? held : 0,
			requiredMs: HOLD_MS,
			error: `Hold for ${HOLD_MS} ms`,
		};
	}

	_execute (adapter, action, ctx) {
		if (!this.gates.timeout) {
			return Promise.resolve()
				.then(() => adapter.run(action, ctx))
				.then((res) => res, (err) => ({ ok: false, error: errorText(err) }));
		}
		return new Promise((resolve) => {
			let done = false;
			let timer = null;
			const finish = (value) => {
				if (done)
					return;
				done = true;
				cancel(ctx, timer);
				resolve(value);
			};
			timer = schedule(ctx, () => {
				if (done)
					return;
				done = true;
				resolve({
					ok: false,
					timeout: true,
					error: `Action timed out after ${ACTION_TIMEOUT_MS} ms`,
				});
			}, ACTION_TIMEOUT_MS);
			Promise.resolve()
				.then(() => adapter.run(action, ctx))
				.then(
					(res) => finish(res),
					(err) => finish({ ok: false, error: errorText(err) })
				);
		});
	}

	_normalize (raw) {
		if (raw === undefined || raw === null)
			return { ok: true };
		if (typeof raw !== 'object')
			return { ok: true, data: raw };
		const result = { ...raw };
		const ok = result.ok !== false && result.timeout !== true;
		result.ok = ok;
		if (!ok && !result.error)
			result.error = result.timeout ? `Action timed out after ${ACTION_TIMEOUT_MS} ms` : 'Action failed';
		return result;
	}

	_report (ctx, action, result) {
		const tile = ctx && ctx.tile ? ctx.tile : null;
		const tileId = tile ? tile.id : null;
		if (ctx && typeof ctx.flash === 'function') {
			try { ctx.flash(tileId, !!result.ok); } catch { /* caller-owned */ }
		}
		if (ctx && typeof ctx.toast === 'function') {
			try {
				if (!result.ok)
					ctx.toast(result.error || 'Action failed', 'error');
				else if (result.toast || result.message)
					ctx.toast(result.toast || result.message, 'success');
			} catch { /* caller-owned */ }
		}
		return result;
	}
}

export default ActionRegistry;
