/**
 * WebMIDI input: device discovery, one-shot MIDI learn and message matching.
 *
 * Node-safe: no top-level navigator/window access. The navigator-like object is
 * injectable so unit tests can drive a fake MIDI access.
 *
 * Binding shape persisted in a tile (tile.input.midi):
 *   { channel: 1..16, type: 'note' | 'cc', number: 0..127 }
 *
 * learn(targetId) resolves on the first note-on (velocity > 0) or CC message
 * and rejects on timeout, cancel or detach. Match ignores note-on velocity 0
 * (that is the note-off convention).
 */

export const DEFAULT_LEARN_TIMEOUT_MS = 15000;

export function parseMidiMessage (data) {
	if (!data || typeof data.length !== 'number' || data.length < 2)
		return null;

	const first = Number(data[0]);
	if (!Number.isFinite(first))
		return null;

	const kind = first & 0xf0;
	const channel = (first & 0x0f) + 1;
	const number = Number(data[1]) & 0x7f;
	const value = data.length > 2 ? (Number(data[2]) & 0x7f) : 0;

	if (kind === 0x90)
		return { channel, type: 'note', number, value, on: value > 0 };

	if (kind === 0xb0)
		return { channel, type: 'cc', number, value, on: true };

	return null;
}

export function match (messageData, binding) {
	if (!binding || (binding.type !== 'note' && binding.type !== 'cc'))
		return false;

	const msg = parseMidiMessage(messageData);
	if (!msg || msg.type !== binding.type)
		return false;

	if (Number(msg.number) !== Number(binding.number))
		return false;

	if (binding.channel !== undefined && binding.channel !== null && Number(binding.channel) !== msg.channel)
		return false;

	if (msg.type === 'note' && !msg.on)
		return false;

	return true;
}

export function bindingLabel (binding) {
	if (!binding)
		return '';
	const type = binding.type === 'cc' ? 'CC' : 'Note';
	return type + ' ' + binding.number + ' · Ch ' + binding.channel;
}

export class MidiInput {
	constructor (opts = {}) {
		this._nav = opts.navigator !== undefined
			? opts.navigator
			: (typeof navigator !== 'undefined' ? navigator : null);
		this._timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
			? Number(opts.timeoutMs)
			: DEFAULT_LEARN_TIMEOUT_MS;
		this._getBindings = typeof opts.getBindings === 'function' ? opts.getBindings : () => [];
		this._access = null;
		this._accessPromise = null;
		this._attached = false;
		this._inputs = [];
		this._messageListeners = new Set();
		this._triggerListeners = new Set();
		this._pendingLearn = null;
		this._stateHandler = () => {
			if (!this._attached) return;
			this._wireInputs();
		};
	}

	isSupported () {
		return !!(this._nav && typeof this._nav.requestMIDIAccess === 'function');
	}

	_unsupportedError () {
		return new Error('WebMIDI is not available in this browser (navigator.requestMIDIAccess missing)');
	}

	_getAccess () {
		if (!this.isSupported())
			return Promise.reject(this._unsupportedError());
		if (this._access)
			return Promise.resolve(this._access);
		if (!this._accessPromise) {
			this._accessPromise = Promise.resolve()
				.then(() => this._nav.requestMIDIAccess({ sysex: false }))
				.then((access) => {
					if (!access)
						throw new Error('WebMIDI access was not granted');
					this._access = access;
					if (this._attached)
						this._wireInputs();
					return access;
				})
				.catch((err) => {
					this._accessPromise = null;
					throw err;
				});
		}
		return this._accessPromise;
	}

	_inputList (access) {
		const out = [];
		if (!access || !access.inputs) return out;
		const values = typeof access.inputs.values === 'function'
			? access.inputs.values()
			: Object.values(access.inputs);
		for (const input of values)
			out.push(input);
		return out;
	}

	_wireInputs () {
		const access = this._access;
		const inputs = this._inputList(access);
		const handler = (ev) => this._handleInputMessage(ev);
		for (const input of inputs) {
			if (!input || typeof input !== 'object') continue;
			if (this._attached)
				input.onmidimessage = handler;
		}
		this._inputs = inputs.map((input) => ({
			id    : input.id || input.name || '',
			name  : input.name || input.id || 'MIDI input',
			manufacturer: input.manufacturer || '',
		}));
	}

	async listInputs () {
		if (!this.isSupported())
			return [];
		const access = await this._getAccess();
		return this._inputList(access).map((input) => ({
			id    : input.id || input.name || '',
			name  : input.name || input.id || 'MIDI input',
			manufacturer: input.manufacturer || '',
		}));
	}

	async attach () {
		if (!this.isSupported())
			throw this._unsupportedError();
		const access = await this._getAccess();
		this._attached = true;
		if (typeof access.addEventListener === 'function')
			access.addEventListener('statechange', this._stateHandler);
		else if ('onstatechange' in access)
			access.onstatechange = this._stateHandler;
		this._wireInputs();
		return this._inputs.slice();
	}

	detach (reason = 'MIDI input detached') {
		this._attached = false;
		const access = this._access;
		if (access) {
			if (typeof access.removeEventListener === 'function')
				access.removeEventListener('statechange', this._stateHandler);
			if ('onstatechange' in access && access.onstatechange === this._stateHandler)
				access.onstatechange = null;
		}
		for (const input of this._inputList(access)) {
			if (input && input.onmidimessage)
				input.onmidimessage = null;
		}
		this._inputs = [];
		this.cancelLearn(reason);
	}

	_handleInputMessage (ev) {
		const raw = ev && ev.data !== undefined ? ev.data : ev;
		if (!raw || typeof raw.length !== 'number')
			return;

		const bytes = raw instanceof Uint8Array ? raw : new Uint8Array(raw);
		const parsed = parseMidiMessage(bytes);
		if (!parsed)
			return;

		if (this._pendingLearn && (parsed.type === 'cc' || (parsed.type === 'note' && parsed.on))) {
			const pending = this._pendingLearn;
			this._pendingLearn = null;
			if (pending.timer)
				clearTimeout(pending.timer);
			pending.resolve({ channel: parsed.channel, type: parsed.type, number: parsed.number });
			return;
		}

		const info = { data: bytes, parsed, inputId: ev && ev.target ? ev.target.id : undefined };
		for (const cb of [...this._messageListeners]) {
			try { cb(info); } catch { /* listener error must not stop routing */ }
		}

		let entries = [];
		try { entries = this._getBindings() || []; } catch { entries = []; }
		for (const entry of [...entries]) {
			if (!entry || typeof entry.targetId !== 'string')
				continue;
			if (!match(bytes, entry.binding))
				continue;
			for (const cb of [...this._triggerListeners]) {
				try { cb(entry.targetId, entry.binding, bytes); } catch { /* listener error must not stop routing */ }
			}
		}
	}

	learn (targetId, opts = {}) {
		if (!this.isSupported())
			return Promise.reject(this._unsupportedError());

		if (this._pendingLearn)
			this.cancelLearn('MIDI learn superseded');

		const timeoutMs = Number.isFinite(Number(opts.timeoutMs)) && Number(opts.timeoutMs) > 0
			? Number(opts.timeoutMs)
			: this._timeoutMs;

		return new Promise((resolve, reject) => {
			const pending = { targetId: targetId === undefined ? null : targetId, resolve, reject, timer: null };

			pending.timer = setTimeout(() => {
				if (this._pendingLearn !== pending) return;
				this._pendingLearn = null;
				reject(new Error('MIDI learn timed out after ' + timeoutMs + ' ms'));
			}, timeoutMs);
			this._pendingLearn = pending;

			const fail = (err) => {
				if (this._pendingLearn !== pending) return;
				this._pendingLearn = null;
				if (pending.timer) clearTimeout(pending.timer);
				reject(err);
			};

			this.attach().catch(fail);
		});
	}

	cancelLearn (reason = 'MIDI learn cancelled') {
		const pending = this._pendingLearn;
		if (!pending) return;
		this._pendingLearn = null;
		if (pending.timer) clearTimeout(pending.timer);
		pending.reject(new Error(reason));
	}

	onMessage (cb) {
		if (typeof cb !== 'function') return () => {};
		this._messageListeners.add(cb);
		return () => this._messageListeners.delete(cb);
	}

	onTrigger (cb) {
		if (typeof cb !== 'function') return () => {};
		this._triggerListeners.add(cb);
		return () => this._triggerListeners.delete(cb);
	}

	setBindingSource (fn) {
		this._getBindings = typeof fn === 'function' ? fn : () => [];
	}

	destroy () {
		this.detach('MIDI input destroyed');
		this._messageListeners.clear();
		this._triggerListeners.clear();
	}
}

export default MidiInput;
