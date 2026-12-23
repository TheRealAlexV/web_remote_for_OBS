/**
 * ObsState: one event-fed cache that every app mode reads.
 *
 * Dependency-injected by design: pass a WebRemoteConnection-like object
 * ({call, on, off}) or call attach(wrc). No DOM, no top-level browser globals,
 * so the module imports cleanly in Node and tests can feed events directly.
 */

const VENDOR_DSK = 'downstream-keyer';

export const TRACKED_EVENTS = [
	'CurrentProgramSceneChanged',
	'CurrentPreviewSceneChanged',
	'StudioModeStateChanged',
	'StreamStateChanged',
	'RecordStateChanged',
	'VirtualCamStateChanged',
	'ReplayBufferStateChanged',
	'InputMuteStateChanged',
	'InputVolumeChanged',
	'InputCreated',
	'InputRemoved',
	'InputNameChanged',
	'SourceFilterEnableStateChanged',
	'SceneItemEnableStateChanged',
	'SceneItemCreated',
	'SceneItemRemoved',
	'SceneTransitionStarted',
	'SceneTransitionEnded',
	'CurrentSceneTransitionChanged',
	'CurrentSceneTransitionDurationChanged',
	'VendorEvent',
	'MediaInputPlaybackEnded',
];

function inputKey (uuid, name) {
	return uuid || (name ? 'name:' + name : null);
}

export default class ObsState {
	constructor (wrc = null, options = {}) {
		this.program = { uuid: null, name: '' };
		this.preview = { uuid: null, name: '' };
		this.studioMode = false;

		this.stream = { active: false, state: null };
		this.record = { active: false, state: null, path: null };
		this.virtualcam = { active: false, state: null };
		this.replay = { active: false, state: null };

		this.sceneNames = new Map();   // uuid -> name
		this.sceneUuids = new Map();   // name -> uuid

		this.inputs = new Map();       // key -> {uuid, name, kind, muted, volume, volumeDb}
		this.filters = new Map();      // `${source}\0${filter}` -> {sourceName, filterName, enabled}
		this.sceneItems = new Map();   // `${sceneKey}\0${itemId}` -> {...}

		this.transition = {
			currentName: null,
			currentUuid: null,
			durationMs: null,
			activeName: null,
			inProgress: false,
		};

		this.dskScenes = new Map();    // dsk_name -> {name, scene, channel, oldScene}
		this.lastMediaEnded = null;    // {inputName, inputUuid}
		this.stats = options.stats || null;

		this._listeners = new Map();
		this._wrc = null;
		this._handlers = new Map();

		if (wrc)
			this.attach(wrc);
	}

	on (event, cb) {
		if (!this._listeners.has(event))
			this._listeners.set(event, new Set());
		this._listeners.get(event).add(cb);
		return () => {
			const set = this._listeners.get(event);
			if (set) set.delete(cb);
		};
	}

	_emit (event, payload) {
		const set = this._listeners.get(event);
		if (set) {
			for (const cb of [...set]) {
				try { cb(payload); } catch (e) { /* listener failure must not break state */ }
			}
		}
		if (event !== 'change') {
			const all = this._listeners.get('change');
			if (all) {
				for (const cb of [...all]) {
					try { cb({ type: event, data: payload, state: this }); } catch (e) { /* ignore */ }
				}
			}
		}
	}

	attach (wrc) {
		if (this._wrc === wrc)
			return this;
		this.detach();
		this._wrc = wrc || null;
		if (!wrc || typeof wrc.on !== 'function')
			return this;
		for (const type of TRACKED_EVENTS) {
			const handler = (data) => this.handleEvent(type, data);
			this._handlers.set(type, handler);
			wrc.on(type, handler);
		}
		// some sources deliver a single wildcard event channel
		if (typeof wrc.on === 'function') {
			const any = (type, data) => {
				if (typeof type === 'string')
					this.handleEvent(type, data);
				else if (type && typeof type === 'object')
					this.handleEvent(type.eventType || type.type, type.data || type);
			};
			// only register wildcard when explicitly supported by the injected source
			if (wrc.wildcard === true) {
				this._handlers.set('*', any);
				wrc.on('*', any);
			}
		}
		return this;
	}

	detach () {
		if (this._wrc && typeof this._wrc.off === 'function') {
			for (const [type, handler] of this._handlers)
				this._wrc.off(type, handler);
		}
		this._handlers.clear();
		this._wrc = null;
		return this;
	}

	ingest (type, data) {
		return this.handleEvent(type, data);
	}

	handleEvent (type, data) {
		const d = data || {};
		let changed = true;

		switch (type) {
			case 'CurrentProgramSceneChanged': {
				this.program = {
					uuid: d.sceneUuid || this.sceneUuids.get(d.sceneName) || null,
					name: d.sceneName || (d.sceneUuid ? this.sceneNames.get(d.sceneUuid) : '') || '',
				};
				break;
			}
			case 'CurrentPreviewSceneChanged': {
				this.preview = {
					uuid: d.sceneUuid || this.sceneUuids.get(d.sceneName) || null,
					name: d.sceneName || (d.sceneUuid ? this.sceneNames.get(d.sceneUuid) : '') || '',
				};
				break;
			}
			case 'StudioModeStateChanged': {
				this.studioMode = !!d.studioModeEnabled;
				break;
			}
			case 'StreamStateChanged': {
				this.stream = { active: !!d.outputActive, state: d.outputState ?? null };
				break;
			}
			case 'RecordStateChanged': {
				this.record = { active: !!d.outputActive, state: d.outputState ?? null, path: d.outputPath ?? this.record.path ?? null };
				break;
			}
			case 'VirtualCamStateChanged': {
				this.virtualcam = { active: !!d.outputActive, state: d.outputState ?? null };
				break;
			}
			case 'ReplayBufferStateChanged': {
				this.replay = { active: !!d.outputActive, state: d.outputState ?? null };
				break;
			}
			case 'InputCreated': {
				const rec = this._ensureInput(d.inputUuid, d.inputName);
				if (rec)
					rec.kind = d.inputKind ?? rec.kind ?? null;
				break;
			}
			case 'InputRemoved': {
				const key = this._findInputKey(d.inputUuid, d.inputName);
				if (key)
					this.inputs.delete(key);
				break;
			}
			case 'InputNameChanged': {
				const key = this._findInputKey(d.inputUuid, d.oldInputName) || this._findInputKey(d.inputUuid, null);
				if (key) {
					const rec = this.inputs.get(key);
					const oldName = rec.name;
					rec.name = d.inputName || rec.name;
					if (!rec.uuid && d.inputName) {
						this.inputs.delete(key);
						if (oldName && this.inputs.get('name:' + oldName) === rec)
							this.inputs.delete('name:' + oldName);
						rec.name = d.inputName;
						this.inputs.set('name:' + d.inputName, rec);
					}
				} else if (d.inputName) {
					this._ensureInput(d.inputUuid, d.inputName);
				}
				break;
			}
			case 'InputMuteStateChanged': {
				const rec = this._ensureInput(d.inputUuid, d.inputName);
				if (rec)
					rec.muted = !!d.inputMuted;
				break;
			}
			case 'InputVolumeChanged': {
				const rec = this._ensureInput(d.inputUuid, d.inputName);
				if (rec) {
					const mul = d.inputVolumeMul !== undefined ? d.inputVolumeMul
						: (d.inputVolumeMb !== undefined ? d.inputVolumeMb : rec.volume);
					rec.volume = typeof mul === 'number' ? mul : rec.volume;
					if (d.inputVolumeDb !== undefined)
						rec.volumeDb = d.inputVolumeDb;
				}
				break;
			}
			case 'SourceFilterEnableStateChanged': {
				const key = `${d.sourceName}\0${d.filterName}`;
				this.filters.set(key, {
					sourceName: d.sourceName,
					filterName: d.filterName,
					enabled: !!d.filterEnabled,
				});
				break;
			}
			case 'SceneItemEnableStateChanged': {
				const key = this._sceneItemKey(d.sceneUuid, d.sceneName, d.sceneItemId);
				const prev = this.sceneItems.get(key);
				this.sceneItems.set(key, {
					sceneUuid: d.sceneUuid || (prev && prev.sceneUuid) || null,
					sceneName: d.sceneName || (prev && prev.sceneName) || '',
					sceneItemId: d.sceneItemId,
					sourceName: (prev && prev.sourceName) || null,
					sourceUuid: (prev && prev.sourceUuid) || null,
					enabled: !!d.sceneItemEnabled,
					index: prev ? prev.index : null,
				});
				break;
			}
			case 'SceneItemCreated': {
				const key = this._sceneItemKey(d.sceneUuid, d.sceneName, d.sceneItemId);
				const prev = this.sceneItems.get(key);
				this.sceneItems.set(key, {
					sceneUuid: d.sceneUuid || null,
					sceneName: d.sceneName || '',
					sceneItemId: d.sceneItemId,
					sourceName: d.sourceName || null,
					sourceUuid: d.sourceUuid || null,
					enabled: prev ? prev.enabled : true,
					index: d.sceneItemIndex ?? null,
				});
				break;
			}
			case 'SceneItemRemoved': {
				const key = this._sceneItemKey(d.sceneUuid, d.sceneName, d.sceneItemId);
				this.sceneItems.delete(key);
				break;
			}
			case 'SceneTransitionStarted': {
				this.transition.activeName = d.transitionName ?? null;
				this.transition.inProgress = true;
				break;
			}
			case 'SceneTransitionEnded': {
				this.transition.inProgress = false;
				this.transition.activeName = d.transitionName ?? this.transition.activeName;
				break;
			}
			case 'CurrentSceneTransitionChanged': {
				this.transition.currentName = d.transitionName ?? null;
				if (d.transitionUuid !== undefined)
					this.transition.currentUuid = d.transitionUuid ?? null;
				break;
			}
			case 'CurrentSceneTransitionDurationChanged': {
				this.transition.durationMs = d.transitionDuration ?? null;
				break;
			}
			case 'VendorEvent': {
				if (d.vendorName === VENDOR_DSK && d.eventType === 'dsk_scene_changed') {
					this._applyDskChange(d.eventData || d.data || {});
				} else {
					changed = false;
				}
				break;
			}
			case 'MediaInputPlaybackEnded': {
				this.lastMediaEnded = { inputName: d.inputName ?? null, inputUuid: d.inputUuid ?? null };
				break;
			}
			default:
				changed = false;
				break;
		}

		if (changed)
			this._emit(type, d);
		return changed;
	}

	_applyDskChange (d) {
		const name = d.dsk_name;
		if (!name)
			return;
		const prev = this.dskScenes.get(name) || {};
		this.dskScenes.set(name, {
			name,
			channel: d.dsk_channel ?? prev.channel ?? null,
			scene: d.new_scene ?? '',
			oldScene: d.old_scene ?? prev.scene ?? null,
		});
		this._emit('dsk_scene_changed', d);
	}

	_ensureInput (uuid, name) {
		if (!uuid && !name)
			return null;
		let key = this._findInputKey(uuid, name);
		if (!key) {
			key = inputKey(uuid, name);
			this.inputs.set(key, {
				uuid: uuid || null,
				name: name || '',
				kind: null,
				muted: false,
				volume: 1,
				volumeDb: 0,
			});
		}
		const rec = this.inputs.get(key);
		if (uuid && !rec.uuid)
			rec.uuid = uuid;
		if (name && !rec.name)
			rec.name = name;
		return rec;
	}

	_findInputKey (uuid, name) {
		if (uuid && this.inputs.has(uuid))
			return uuid;
		for (const [key, rec] of this.inputs) {
			if (uuid && rec.uuid === uuid)
				return key;
			if (name && rec.name === name)
				return key;
		}
		if (!uuid && name && this.inputs.has('name:' + name))
			return 'name:' + name;
		return null;
	}

	findInput (ref) {
		if (ref === null || ref === undefined)
			return null;
		return this.inputs.get(this._findInputKey(ref, ref)) || null;
	}

	_sceneItemKey (sceneUuid, sceneName, itemId) {
		const sceneKey = sceneUuid || ('name:' + (sceneName || ''));
		return `${sceneKey}\0${itemId}`;
	}

	// --- typed getters -------------------------------------------------

	_refMatches (scene, ref) {
		if (!ref || !scene)
			return false;
		if (typeof ref === 'object') {
			if (ref.sceneUuid && scene.uuid === ref.sceneUuid) return true;
			if (ref.sceneName && scene.name === ref.sceneName) return true;
			if (ref.uuid && scene.uuid === ref.uuid) return true;
			if (ref.name && scene.name === ref.name) return true;
			return false;
		}
		return (scene.uuid !== null && scene.uuid === ref) || (scene.name !== '' && scene.name === ref);
	}

	isProgram (ref) {
		return this._refMatches(this.program, ref);
	}

	isPreview (ref) {
		return this._refMatches(this.preview, ref);
	}

	inputMuted (ref) {
		const rec = this.findInput(ref);
		return rec ? !!rec.muted : null;
	}

	inputVolume (ref) {
		const rec = this.findInput(ref);
		return rec ? rec.volume : null;
	}

	inputVolumeDb (ref) {
		const rec = this.findInput(ref);
		return rec ? rec.volumeDb : null;
	}

	filterEnabled (sourceName, filterName) {
		const f = this.filters.get(`${sourceName}\0${filterName}`);
		return f ? f.enabled : null;
	}

	sceneItemEnabled (sceneRef, sceneItemId) {
		const refUuid = typeof sceneRef === 'object'
			? (sceneRef.sceneUuid || sceneRef.uuid || null)
			: (this.sceneUuids.get(sceneRef) || sceneRef);
		const refName = typeof sceneRef === 'object'
			? (sceneRef.sceneName || sceneRef.name || null)
			: sceneRef;
		for (const item of this.sceneItems.values()) {
			if (item.sceneItemId !== sceneItemId)
				continue;
			if (refUuid && item.sceneUuid === refUuid)
				return item.enabled;
			if (refName && item.sceneName === refName)
				return item.enabled;
		}
		return null;
	}

	dskScene (name) {
		const rec = this.dskScenes.get(name);
		return rec ? rec.scene : null;
	}

	// --- hydrate -------------------------------------------------------

	async hydrate (wrc = this._wrc) {
		if (!wrc)
			return this;
		if (wrc !== this._wrc)
			this.attach(wrc);

		const call = async (type, data) => {
			try {
				const res = await wrc.call(type, data);
				return res || null;
			} catch (e) {
				return null;
			}
		};

		const [sceneList, studio, stream, record, vcam, replay, transition] = await Promise.all([
			call('GetSceneList'),
			call('GetStudioModeEnabled'),
			call('GetStreamStatus'),
			call('GetRecordStatus'),
			call('GetVirtualCamStatus'),
			call('GetReplayBufferStatus'),
			call('GetCurrentSceneTransition'),
		]);

		let changed = false;

		if (sceneList) {
			if (Array.isArray(sceneList.scenes)) {
				for (const sc of sceneList.scenes) {
					if (!sc) continue;
					if (sc.sceneUuid) this.sceneNames.set(sc.sceneUuid, sc.sceneName || '');
					if (sc.sceneName && sc.sceneUuid) this.sceneUuids.set(sc.sceneName, sc.sceneUuid);
				}
			}
			const pgName = sceneList.currentProgramSceneName || sceneList.currentProgramScene?.sceneName || '';
			const pgUuid = sceneList.currentProgramSceneUuid || sceneList.currentProgramScene?.sceneUuid || this.sceneUuids.get(pgName) || null;
			if (pgName || pgUuid) {
				this.program = { uuid: pgUuid || this.program.uuid, name: pgName || this.sceneNames.get(pgUuid) || this.program.name };
				changed = true;
			}
			const pvName = sceneList.currentPreviewSceneName || sceneList.currentPreviewScene?.sceneName || '';
			const pvUuid = sceneList.currentPreviewSceneUuid || sceneList.currentPreviewScene?.sceneUuid || this.sceneUuids.get(pvName) || null;
			if (pvName || pvUuid) {
				this.preview = { uuid: pvUuid || this.preview.uuid, name: pvName || this.sceneNames.get(pvUuid) || this.preview.name };
				changed = true;
			}
		}

		if (studio && studio.studioModeEnabled !== undefined) {
			this.studioMode = !!studio.studioModeEnabled;
			changed = true;
		}
		if (stream) {
			this.stream = { active: !!stream.outputActive, state: stream.outputState ?? this.stream.state ?? null };
			changed = true;
		}
		if (record) {
			this.record = { active: !!record.outputActive, state: record.outputState ?? this.record.state ?? null, path: record.outputPath ?? this.record.path ?? null };
			changed = true;
		}
		if (vcam) {
			this.virtualcam = { active: !!vcam.outputActive, state: vcam.outputState ?? this.virtualcam.state ?? null };
			changed = true;
		}
		if (replay) {
			this.replay = { active: !!replay.outputActive, state: replay.outputState ?? this.replay.state ?? null };
			changed = true;
		}
		if (transition) {
			this.transition.currentName = transition.transitionName ?? this.transition.currentName;
			this.transition.currentUuid = transition.transitionUuid ?? this.transition.currentUuid;
			if (transition.transitionDuration !== undefined)
				this.transition.durationMs = transition.transitionDuration;
			changed = true;
		}

		const inputList = await call('GetInputList');
		const inputs = (inputList && Array.isArray(inputList.inputs)) ? inputList.inputs : [];
		if (inputs.length) {
			await Promise.all(inputs.map(async (inp) => {
				if (!inp) return;
				const rec = this._ensureInput(inp.inputUuid, inp.inputName);
				if (!rec) return;
				rec.kind = inp.inputKind ?? rec.kind ?? null;
				const ref = { inputName: inp.inputName, ...(inp.inputUuid ? { inputUuid: inp.inputUuid } : {}) };
				const [mute, vol] = await Promise.all([call('GetInputMute', ref), call('GetInputVolume', ref)]);
				if (mute && mute.inputMuted !== undefined)
					rec.muted = !!mute.inputMuted;
				if (vol) {
					if (vol.inputVolumeMul !== undefined) rec.volume = vol.inputVolumeMul;
					if (vol.inputVolumeDb !== undefined) rec.volumeDb = vol.inputVolumeDb;
				}
			}));
			changed = true;
		}

		if (changed)
			this._emit('hydrate', {});
		return this;
	}

	setStats (snapshot) {
		this.stats = snapshot;
		this._emit('stats', snapshot);
	}
}
