/**
 * Bus: tiny synchronous event emitter.
 *
 * on(event, cb) returns an unsubscribe function. A throwing listener is
 * isolated so one broken handler cannot stop the rest.
 */
export class Bus {
	constructor () {
		this._handlers = new Map();
	}

	on (event, cb) {
		if (typeof cb !== 'function')
			return () => {};

		let set = this._handlers.get(event);

		if (!set) {
			set = new Set();
			this._handlers.set(event, set);
		}

		set.add(cb);

		let active = true;

		return () => {
			if (!active)
				return;

			active = false;
			this.off(event, cb);
		};
	}

	off (event, cb) {
		const set = this._handlers.get(event);

		if (!set)
			return;

		if (cb === undefined) {
			this._handlers.delete(event);
			return;
		}

		set.delete(cb);

		if (set.size === 0)
			this._handlers.delete(event);
	}

	emit (event, ...args) {
		const set = this._handlers.get(event);

		if (!set)
			return;

		for (const cb of Array.from(set)) {
			try {
				cb(...args);
			} catch {}
		}
	}

	clear () {
		this._handlers.clear();
	}
}

export default Bus;
