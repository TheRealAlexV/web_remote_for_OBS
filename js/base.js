/**
 * OBS_web_remote code
 */

import WebRemoteConnection from './WebRemoteConnection.js';
import WebRemote from './WebRemote.js';
import { Bus } from './core/Bus.js';
import Settings from './core/Settings.js';
import { readUrlOverrides, getObsCredentials, setObsCredentials } from './core/Credentials.js';
import { toast } from './core/Toast.js';
import ObsState from './obs/ObsState.js';
import Switcher from './obs/Switcher.js';
import Dsk from './obs/Dsk.js';
import MonitorPoller from './obs/Monitors.js';
import EventDemand from './obs/Subscriptions.js';
import Autopilot from './obs/Autopilot.js';
import ShowTimer from './obs/ShowTimer.js';
import StatsPoller from './obs/Stats.js';
import ActionRegistry from './actions/ActionRegistry.js';
import obsAdapter from './actions/obsAdapter.js';
import httpAdapter from './actions/httpAdapter.js';
import { FeedbackHub } from './actions/Feedback.js';
import SurfaceStore from './surface/SurfaceStore.js';
import SurfaceApp from './surface/SurfaceApp.js';
import SwitcherPane from './views/SwitcherPane.js';
import LayersPane from './views/LayersPane.js';
import MediaPane from './views/MediaPane.js';
import TallyView from './views/TallyView.js';
import { setupShowPanel, normalizeShowTimerConfig, normalizeAutopilotOptions } from './views/ShowPanel.js';
import MidiInput from './input/Midi.js';
import StreamDeck from './input/StreamDeck.js';
import { PRESETS } from './actions/presets/index.js';

/**
 * Live plain-object view of the Settings document. SurfaceApp and ActionRegistry
 * read settings.lock / settings.endpoints / settings.vars as properties, while
 * the store owns the document: the proxy reads the current doc every time so a
 * lock or mode change is visible without rebuilding the object.
 */
function makeSettingsView (settings) {
	return new Proxy({}, {
		get (_target, prop) {
			return settings.doc ? settings.doc[prop] : undefined;
		},
		set (_target, prop, value) {
			settings.update((doc) => { doc[prop] = value; });
			return true;
		},
		has (_target, prop) {
			return !!settings.doc && Object.prototype.hasOwnProperty.call(settings.doc, prop);
		},
		ownKeys () {
			return settings.doc ? Reflect.ownKeys(settings.doc) : [];
		},
		getOwnPropertyDescriptor (_target, prop) {
			if (settings.doc && Object.prototype.hasOwnProperty.call(settings.doc, prop)) {
				return {
					enumerable  : true,
					configurable: true,
					writable    : true,
					value       : settings.doc[prop]
				};
			}
			return undefined;
		}
	});
}

function modeParams () {
	let params;

	try {
		params = new URLSearchParams(location.search);
	} catch (e) {
		params = new URLSearchParams('');
	}

	return {
		mode : params.get('mode'),
		tally: params.has('tally') ? (params.get('tally') || '') : null
	};
}

function pickMode (modeParam, tallyParam, settings) {
	// a tally link always opens the tally page, whatever mode the URL or settings carry
	if (tallyParam !== null)
		return 'tally';

	if (modeParam === 'surface' || modeParam === 'remote' || modeParam === 'tally')
		return modeParam;

	const stored = settings.doc && settings.doc.activeMode;

	if (stored === 'surface' || stored === 'remote' || stored === 'tally')
		return stored;

	return 'remote';
}

/**
 * Minimal Endpoints settings panel + proxy-availability indicator (status bar).
 * Lists settings.endpoints, add/edit/remove, import presets, and checks
 * /api/health so via:proxy endpoints are shown unavailable while the CtrlBox
 * server is not running. Returns a small handle; null when markup is absent.
 */
function setupEndpointsPanel (settings, showToast, onOpen) {
	const doc = document;
	const btn = doc.getElementById('cb_endpoints_btn');
	const panel = doc.getElementById('cb_endpoints_panel');
	if (!btn || !panel)
		return null;

	let open = false;
	let form = null; // { originalId: string|null, draft: {...}, error: string }
	let health = { checked: false, pending: false, ok: false, error: '' };
	let notice = '';

	const make = (tag, className, text) => {
		const el = doc.createElement(tag);
		if (className) el.className = className;
		if (text !== undefined) el.textContent = text;
		return el;
	};

	const endpointList = () => {
		const list = settings.doc && Array.isArray(settings.doc.endpoints) ? settings.doc.endpoints : [];
		return list.filter((entry) => entry && typeof entry === 'object');
	};

	const slug = (value) => String(value || '').trim().toLowerCase()
		.replace(/[^a-z0-9_.-]+/g, '-')
		.replace(/^-+|-+$/g, '');

	const saveEndpoint = (originalId, draft) => {
		const id = slug(draft.id);
		const name = String(draft.name || '').trim() || id;
		const baseUrl = String(draft.baseUrl || '').trim();
		const via = draft.via === 'direct' ? 'direct' : 'proxy';
		const healthPath = String(draft.healthPath || '').trim();
		const pollRaw = String(draft.pollMs === undefined || draft.pollMs === null ? '' : draft.pollMs).trim();
		const pollMs = pollRaw === '' ? undefined : Number(pollRaw);

		if (!id)
			return 'Endpoint id is required (letters, digits, dot, - or _).';
		if (!/^https?:\/\//i.test(baseUrl))
			return 'Base URL must start with http:// or https://.';
		if (healthPath && !healthPath.startsWith('/'))
			return 'Health path must start with /.';
		if (pollMs !== undefined && (!Number.isFinite(pollMs) || pollMs <= 0))
			return 'Poll interval must be a positive number of milliseconds.';

		const next = { id, name, baseUrl, via };
		if (healthPath) next.healthPath = healthPath;
		if (pollMs !== undefined) next.pollMs = pollMs;

		settings.update((d) => {
			const list = Array.isArray(d.endpoints) ? d.endpoints.filter((entry) => entry && typeof entry === 'object') : [];
			const at = originalId !== null && originalId !== undefined
				? list.findIndex((entry) => entry.id === originalId)
				: -1;
			const out = list.filter((entry) => entry.id !== id);
			if (at >= 0) {
				const kept = out.findIndex((entry) => entry.id === originalId);
				if (kept >= 0 && originalId !== id) out[kept] = next;
				else out.push(next);
			} else {
				out.push(next);
			}
			d.endpoints = out;
		});
		return '';
	};

	const render = () => {
		panel.textContent = '';
		panel.dataset.serverAvailable = health.checked ? String(health.ok) : 'unknown';

		const header = make('div', 'cb-ep-header');
		header.appendChild(make('h2', 'cb-ep-title', 'HTTP endpoints'));
		const close = make('button', 'cb-ep-close', 'Close');
		close.type = 'button';
		close.addEventListener('click', () => setOpen(false));
		header.appendChild(close);
		panel.appendChild(header);

		const banner = make('div', 'cb-ep-health ' + (health.pending
			? 'cb-ep-health--pending'
			: (health.checked && health.ok ? 'cb-ep-health--ok' : 'cb-ep-health--unavailable')));
		banner.setAttribute('role', 'status');
		const bTitle = make('div', 'cb-ep-health__title');
		const bDetail = make('p', 'cb-ep-health__detail');
		if (!health.checked || health.pending) {
			bTitle.textContent = 'Checking CtrlBox server…';
			bDetail.textContent = 'Endpoint availability is checked at /api/health.';
		} else if (health.ok) {
			bTitle.textContent = 'CtrlBox server running — proxy endpoints available';
			bDetail.textContent = 'via:proxy endpoints are routed through /api/proxy/<endpoint id>.';
		} else {
			bTitle.textContent = 'CtrlBox server not running — proxy endpoints unavailable';
			bDetail.textContent = 'Proxy endpoints (via:proxy) are greyed out and disabled until /api/health responds'
				+ (health.error ? ' (' + health.error + ')' : '')
				+ '. Start the CtrlBox server or open this page from it.';
		}
		banner.appendChild(bTitle);
		banner.appendChild(bDetail);
		panel.appendChild(banner);

		// add / edit form
		if (form) {
			const f = form;
			const wrap = make('div', 'cb-ep-form');
			wrap.setAttribute('role', 'form');
			wrap.setAttribute('aria-label', f.originalId ? 'Edit endpoint' : 'Add endpoint');
			const mkField = (id, labelText, control) => {
				control.id = id;
				const row = make('div', 'cb-ep-field');
				const lab = make('label', '', labelText);
				lab.htmlFor = id;
				row.appendChild(lab);
				row.appendChild(control);
				return row;
			};

			const idInput = make('input');
			idInput.type = 'text';
			idInput.value = f.draft.id || '';
			idInput.placeholder = 'shockbox';
			const nameInput = make('input');
			nameInput.type = 'text';
			nameInput.value = f.draft.name || '';
			nameInput.placeholder = 'ShockBox';
			const urlInput = make('input');
			urlInput.type = 'url';
			urlInput.value = f.draft.baseUrl || '';
			urlInput.placeholder = 'http://127.0.0.1:8972';
			const viaSelect = make('select');
			for (const value of ['proxy', 'direct']) {
				const opt = make('option', '', value);
				opt.value = value;
				viaSelect.appendChild(opt);
			}
			viaSelect.value = f.draft.via === 'direct' ? 'direct' : 'proxy';
			const healthInput = make('input');
			healthInput.type = 'text';
			healthInput.value = f.draft.healthPath || '';
			healthInput.placeholder = '/health';
			const pollInput = make('input');
			pollInput.type = 'number';
			pollInput.min = '1';
			pollInput.value = f.draft.pollMs === undefined || f.draft.pollMs === null ? '' : String(f.draft.pollMs);
			pollInput.placeholder = '1000';

			wrap.appendChild(mkField('cb_ep_id', 'Endpoint id', idInput));
			wrap.appendChild(mkField('cb_ep_name', 'Display name', nameInput));
			wrap.appendChild(mkField('cb_ep_url', 'Base URL', urlInput));
			wrap.appendChild(mkField('cb_ep_via', 'Route', viaSelect));
			wrap.appendChild(mkField('cb_ep_health', 'Health path (optional)', healthInput));
			wrap.appendChild(mkField('cb_ep_poll', 'Poll interval ms (optional)', pollInput));

			if (f.error) {
				const err = make('p', 'cb-ep-status', f.error);
				err.setAttribute('role', 'alert');
				wrap.appendChild(err);
			}

			const actions = make('div', 'cb-ep-row__actions');
			const save = make('button', 'cb-ep-btn cb-ep-btn--primary', 'Save endpoint');
			save.type = 'button';
			save.addEventListener('click', () => {
				const draft = {
					id: idInput.value,
					name: nameInput.value,
					baseUrl: urlInput.value,
					via: viaSelect.value,
					healthPath: healthInput.value,
					pollMs: pollInput.value,
				};
				const err = saveEndpoint(f.originalId, draft);
				if (err) {
					form = { originalId: f.originalId, draft, error: err };
					render();
					return;
				}
				const savedId = slug(draft.id);
				form = null;
				notice = 'Saved endpoint ' + savedId + '.';
				render();
				if (showToast) showToast('Saved endpoint ' + savedId, 'info');
			});
			const cancel = make('button', 'cb-ep-btn', 'Cancel');
			cancel.type = 'button';
			cancel.addEventListener('click', () => { form = null; render(); });
			actions.appendChild(save);
			actions.appendChild(cancel);
			wrap.appendChild(actions);
			panel.appendChild(wrap);
		}

		// configured endpoint list
		const list = endpointList();
		panel.appendChild(make('h3', 'cb-ep-section-title', 'Configured endpoints (' + list.length + ')'));
		if (!list.length) {
			panel.appendChild(make('p', 'cb-ep-preset-note', 'No endpoints yet. Add one or import a preset below.'));
		} else {
			const ul = make('ul', 'cb-ep-list');
			for (const ep of list) {
				const unavailable = ep.via === 'proxy' && health.checked && !health.pending && !health.ok;
				const li = make('li', 'cb-ep-row' + (unavailable ? ' cb-ep-row--unavailable' : ''));
				li.dataset.endpointId = ep.id;
				li.dataset.available = unavailable ? 'false' : 'true';
				const head = make('div', 'cb-ep-row__head');
				head.appendChild(make('span', 'cb-ep-row__name', ep.name || ep.id));
				head.appendChild(make('span', 'cb-ep-row__id', ep.id));
				const badgeText = ep.via === 'proxy'
					? (unavailable ? 'proxy · unavailable' : (health.checked ? 'proxy · available' : 'proxy · checking…'))
					: 'direct';
				head.appendChild(make('span', 'cb-ep-badge' + (unavailable ? ' cb-ep-badge--unavailable' : ''), badgeText));
				li.appendChild(head);
				li.appendChild(make('div', 'cb-ep-row__url', ep.baseUrl || ''));

				const meta = [];
				if (ep.healthPath) meta.push('health ' + ep.healthPath);
				if (ep.pollMs) meta.push('poll ' + ep.pollMs + ' ms');
				if (unavailable) meta.push('CtrlBox server not running — proxy endpoint disabled');
				if (meta.length) li.appendChild(make('div', 'cb-ep-preset-note', meta.join(' · ')));

				const actions = make('div', 'cb-ep-row__actions');
				const edit = make('button', 'cb-ep-btn', 'Edit');
				edit.type = 'button';
				edit.setAttribute('aria-label', 'Edit endpoint ' + (ep.name || ep.id));
				edit.addEventListener('click', () => {
					form = {
						originalId: ep.id,
						draft: {
							id: ep.id,
							name: ep.name || '',
							baseUrl: ep.baseUrl || '',
							via: ep.via === 'direct' ? 'direct' : 'proxy',
							healthPath: ep.healthPath || '',
							pollMs: ep.pollMs || '',
						},
						error: '',
					};
					render();
				});
				const remove = make('button', 'cb-ep-btn', 'Remove');
				remove.type = 'button';
				remove.setAttribute('aria-label', 'Remove endpoint ' + (ep.name || ep.id));
				remove.addEventListener('click', () => {
					settings.update((d) => {
						d.endpoints = (Array.isArray(d.endpoints) ? d.endpoints : []).filter((entry) => entry && entry.id !== ep.id);
					});
					if (form && form.originalId === ep.id) form = null;
					notice = 'Removed endpoint ' + ep.id + '.';
					render();
				});
				actions.appendChild(edit);
				actions.appendChild(remove);
				li.appendChild(actions);
				ul.appendChild(li);
			}
			panel.appendChild(ul);
		}

		const add = make('button', 'cb-ep-btn cb-ep-btn--primary', 'Add endpoint');
		add.type = 'button';
		add.addEventListener('click', () => {
			form = {
				originalId: null,
				draft: { id: '', name: '', baseUrl: 'http://127.0.0.1:', via: 'proxy', healthPath: '', pollMs: '' },
				error: '',
			};
			render();
		});
		panel.appendChild(add);

		// presets
		panel.appendChild(make('h3', 'cb-ep-section-title', 'Import presets'));
		panel.appendChild(make('p', 'cb-ep-preset-note',
			'Importing registers the preset endpoint in settings.endpoints. Preset actions use the HTTP adapter with this endpoint id.'));
		const presetList = make('div', 'cb-ep-presets');
		for (const preset of PRESETS) {
			const row = make('div', 'cb-ep-preset-row');
			row.appendChild(make('span', 'cb-ep-preset-note',
				preset.name + ' — ' + preset.endpoint.baseUrl + ' (' + preset.endpoint.id + ', ' + preset.endpoint.via + ')'));
			const btnImport = make('button', 'cb-ep-btn', 'Import ' + preset.name);
			btnImport.type = 'button';
			btnImport.dataset.presetId = preset.id;
			btnImport.setAttribute('aria-label', 'Import preset ' + preset.name);
			btnImport.addEventListener('click', () => {
				const ep = { ...preset.endpoint };
				settings.update((d) => {
					const existing = Array.isArray(d.endpoints) ? d.endpoints.slice() : [];
					const at = existing.findIndex((entry) => entry && entry.id === ep.id);
					if (at >= 0) existing[at] = ep; else existing.push(ep);
					d.endpoints = existing;
				});
				form = null;
				notice = 'Imported ' + preset.name + ' endpoint (' + ep.id + ').';
				render();
				if (showToast) showToast('Imported ' + preset.name + ' endpoint', 'info');
			});
			row.appendChild(btnImport);
			presetList.appendChild(row);
		}
		panel.appendChild(presetList);

		const footer = make('div', 'cb-ep-row__actions');
		const recheck = make('button', 'cb-ep-btn', health.pending ? 'Checking…' : 'Re-check server');
		recheck.type = 'button';
		recheck.disabled = health.pending;
		recheck.addEventListener('click', () => { checkHealth(); });
		footer.appendChild(recheck);
		panel.appendChild(footer);

		if (notice) {
			const status = make('p', 'cb-ep-status', notice);
			status.setAttribute('role', 'status');
			panel.appendChild(status);
		}
	};

	const checkHealth = async () => {
		if (health.pending)
			return health.ok;
		health = { ...health, pending: true };
		if (open) render();
		try {
			const res = await fetch('/api/health', { cache: 'no-store' });
			health = {
				checked: true,
				pending: false,
				ok    : !!(res && res.ok),
				error : res && res.ok ? '' : 'HTTP ' + (res ? res.status : 'error'),
			};
		} catch (err) {
			health = {
				checked: true,
				pending: false,
				ok    : false,
				error : err && err.message ? err.message : 'server unreachable',
			};
		}
		if (open) render();
		return health.ok;
	};

	const setOpen = (next) => {
		open = !!next;
		panel.hidden = !open;
		btn.setAttribute('aria-expanded', open ? 'true' : 'false');
		if (open) {
			render();
			checkHealth();
		}
	};

	btn.addEventListener('click', () => {
		const next = !open;
		if (next && typeof onOpen === 'function') {
			try { onOpen(); } catch { /* ignore */ }
		}
		setOpen(next);
	}, false);

	doc.addEventListener('keydown', (ev) => {
		if (ev.key === 'Escape' && open) {
			setOpen(false);
			if (typeof btn.focus === 'function') btn.focus();
		}
	}, false);

	render();
	checkHealth();

	return {
		open: () => setOpen(true),
		close: () => setOpen(false),
		isOpen: () => open,
		checkHealth,
	};
}

/**
 * Wait for whole page to load before setting up.
 * Prevents problems with objects not loaded yet while trying to assign these.
 */
window.addEventListener('pageshow', function () {
	// 'pageshow' fires on the initial load and again on every bfcache restore.
	// A restore brings the JS heap back with the document, so the live pair is
	// already correct and building a second one is never what the page wants:
	// it orphans an open socket plus its reconnect timer and the old clock /
	// poll chain, and the module latches in SourceAudio, ObsResolve and
	// SourceScene stay bound to the old socket. A genuine reload starts with a
	// fresh heap, so window.wrc is undefined and this guard is a no-op.
	if (window.wrc)
		return;

	// URL overrides (?host=&port=&password=) are read once and scrubbed from
	// the address bar; a password from the URL never lands in localStorage.
	const overrides = readUrlOverrides();
	const stored    = getObsCredentials();
	const creds     = {
		host    : overrides.host !== undefined ? overrides.host : stored.host,
		port    : overrides.port !== undefined ? overrides.port : stored.port,
		password: overrides.password !== undefined ? overrides.password : stored.password,
		remember: overrides.password !== undefined ? false : stored.remember
	};

	if (overrides.host !== undefined || overrides.port !== undefined || overrides.password !== undefined)
		setObsCredentials(creds);

	const wrc = new WebRemoteConnection({
		host    : creds.host,
		port    : creds.port,
		password: creds.password,
		remember: creds.remember
	});
	window.wrc = wrc;

	const { mode: modeParam, tally: tallyParam } = modeParams();

	const bus            = new Bus();
	const settings       = new Settings();
	const initialMode    = pickMode(modeParam, tallyParam, settings);
	const settingsView   = makeSettingsView(settings);
	const state          = new ObsState(wrc);
	const registry       = new ActionRegistry();
	registry.registerAdapter(obsAdapter);
	registry.registerAdapter(httpAdapter);

	const getEndpoints = () => (settings.doc.endpoints || []);
	const feedback     = new FeedbackHub({
		state,
		wrc,
		settings : settingsView,
		endpoints: getEndpoints,
		origin   : location.origin
	});

	const demand       = new EventDemand(wrc);
	const switcher     = new Switcher(wrc, { blackScene: settings.doc.ftbScene || 'Black' });
	const dsk          = new Dsk(wrc);
	const autoConfig   = normalizeAutopilotOptions(settings.doc.autopilot || {});
	const autopilot    = new Autopilot(wrc, { dwellMs: autoConfig.dwellMs, waitMediaEnd: autoConfig.waitMediaEnd });
	const timerConfig  = normalizeShowTimerConfig(settings.doc.showTimer || {});
	const showTimer    = new ShowTimer({ seconds: timerConfig.seconds, countDown: timerConfig.mode !== 'up' });
	const stats        = new StatsPoller(wrc);
	const surfaceStore = new SurfaceStore();

	const wr = new WebRemote();
	window.wr = wr;

	const getScenes = () => (wr.raw_scenes || []);
	// Autopilot cycles the visible scenes; when ViewState hides nothing (or no
	// scene is visible) fall back to the full list.
	const getVisibleScenes = () => {
		try {
			const list = wr.visibleScenes();
			return list && list.length ? list : getScenes();
		} catch {
			return getScenes();
		}
	};

	const currentMidiBindings = () => {
		const tiles = surfaceApp && typeof surfaceApp.activeTiles === 'function' ? surfaceApp.activeTiles() : [];
		const out = [];
		for (const tile of tiles) {
			const binding = tile && tile.input && tile.input.midi;
			if (binding && (binding.type === 'note' || binding.type === 'cc'))
				out.push({ targetId: tile.id, binding });
		}
		return out;
	};

	const midi = new MidiInput({ getBindings: currentMidiBindings });

	const surfaceApp = new SurfaceApp({
		store     : surfaceStore,
		registry  : registry,
		feedback  : feedback,
		settings  : settingsView,
		bus       : bus,
		toast     : toast,
		wrc       : wrc,
		state     : state,
		origin    : location.origin,
		getScenes : getScenes,
		wantMeters: () => { syncMeterDemand(); },
		midi      : midi,
		monitorFactory: (opts) => new MonitorPoller(wrc, opts),
		getMode   : () => (ctrlbox ? ctrlbox.mode : (wr ? wr.mode : 'remote'))
	});

	const switcherPane = new SwitcherPane({
		switcher : switcher,
		dsk      : dsk,
		state    : state,
		getScenes: getScenes,
		getDskScene: (name) => {
			const map = settings.doc && settings.doc.dskScenes;
			const scene = map && typeof map === 'object' ? map[name] : '';
			return typeof scene === 'string' ? scene : '';
		},
		toast    : toast,
		bus      : bus,
		connected: false
	});
	const layersPane = new LayersPane({ wrc, state, connected: false });
	const mediaPane = new MediaPane({ wrc, state, toast });
	const tally = new TallyView({
		state    : state,
		name     : tallyParam !== null ? (tallyParam || null) : (settings.doc.tallyName || null),
		connected: false
	});

	let is_connected   = false;
	let demand_held    = false;
	let demand_release = null;
	let ctrlbox        = null;
	let showPanel      = null;
	let endpointsPanel = null;

	// One ref-counted InputVolumeMeters demand for the whole app: held while the
	// Remote audio mixer is visible, or while a meter-bearing Surface page is active
	// (SurfaceApp.meterDemand, reported through its wantMeters hook). While
	// disconnected the demand is left untouched: EventDemand restores
	// its sent-mask bookkeeping on a failed reidentify, and the next connect
	// handshake reuses wrc.eventSubscriptions, so demand changes are applied once
	// the socket is up again.
	function syncMeterDemand () {
		if (!is_connected)
			return;

		const mode = ctrlbox ? ctrlbox.mode : 'remote';
		const want = mode === 'remote'
			|| (mode === 'surface' && !!(surfaceApp && surfaceApp.meterDemand));

		if (want === demand_held)
			return;

		demand_held = want;

		if (want) {
			try {
				demand_release = demand.want('InputVolumeMeters');
			} catch (e) {
				demand_release = null;
				console.warn('CtrlBox: could not request InputVolumeMeters', e);
			}
		} else if (typeof demand_release === 'function') {
			const release = demand_release;
			demand_release = null;
			try { release(); } catch (e) { /* ignore */ }
		}
	}

	ctrlbox = {
		wrc,
		wr,
		bus,
		settings,
		settingsView,
		state,
		registry,
		feedback,
		demand,
		switcher,
		dsk,
		autopilot,
		showTimer,
		stats,
		surfaceStore,
		surfaceApp,
		switcherPane,
		layersPane,
		mediaPane,
		tally,
		tallyParam,
		connected: false,
		mode     : 'remote',
		syncMeterDemand,
		setMode: (mode, persist) => wr.set_mode(mode, persist)
	};
	window.ctrlbox = ctrlbox;

	// Non-polling obs feedback bindings follow the shared state cache.
	state.on('change', () => {
		try {
			Promise.resolve(feedback.refresh()).catch(() => {});
		} catch (e) { /* ignore */ }
	});

	// Lifecycle wiring. The latch keeps one polling chain per connection: a
	// duplicate 'connected' is dropped, and a late 'disconnected' from an
	// already-replaced socket cannot tear down the new chain.
	wrc.on('connected', function () {
		if (is_connected)
			return;

		is_connected = true;
		ctrlbox.connected = true;

		wr.on_connected();
		bus.emit('connected');       // SwitcherPane switches on and probes Dsk here
		layersPane.setConnected(true);
		mediaPane.setConnected(true);
		stats.start();
		syncMeterDemand();
		if (showPanel) showPanel.syncConnection();

		// SwitcherPane also refreshes on hydrate; if no pane is mounted, make sure
		// the Dsk probe still runs on connect.
		if (dsk.available === null && !(switcherPane && switcherPane._probing))
			Promise.resolve().then(() => dsk.probe()).catch(() => {});

		state.hydrate().then(function () {
			if (!is_connected)
				return;

			switcherPane.refresh();
			layersPane.refresh();
			mediaPane.refresh();
			if (showPanel) showPanel.refresh();

			tally.setConnected(true);
		}).catch(function (e) {
			console.error('CtrlBox: state hydrate failed', e);
		});
	});

	wrc.on('disconnected', function () {
		if (!is_connected)
			return;

		is_connected = false;
		ctrlbox.connected = false;

		wr.on_disconnected();
		bus.emit('disconnected');
		stats.stop();
		layersPane.setConnected(false);
		mediaPane.setConnected(false);
		if (showPanel) showPanel.syncConnection();

		tally.setConnected(false);
	});

	// L10: MIDI learn triggers tile presses (Run mode only; SurfaceApp refuses in edit mode)
	if (midi.isSupported()) {
		midi.onTrigger((targetId) => {
			try {
				Promise.resolve(surfaceApp.triggerTile(targetId, { source: 'midi' }))
					.catch((err) => console.warn('CtrlBox: MIDI action failed', err));
			} catch (err) {
				console.warn('CtrlBox: MIDI action failed', err);
			}
		});
		if (currentMidiBindings().length > 0)
			midi.attach().catch((err) => console.warn('CtrlBox: WebMIDI attach failed', err));
	}

	// L10: Stream Deck over WebHID — key index maps to row-major (y, x) tiles on the active page
	const streamDeck = new StreamDeck({});
	const sdBtn = document.getElementById('cb_streamdeck_btn');
	const renderStreamDeck = () => {
		if (!sdBtn) return;
		if (!streamDeck.isSupported()) {
			sdBtn.disabled = true;
			sdBtn.textContent = 'Stream Deck: unavailable (WebHID)';
			sdBtn.title = 'WebHID is not available — Stream Deck needs Chromium on localhost or HTTPS.';
			return;
		}
		const count = streamDeck.deviceCount();
		sdBtn.disabled = false;
		sdBtn.textContent = count > 0 ? 'Stream Deck: ' + count + ' connected' : 'Stream Deck: Connect';
		sdBtn.title = count > 0
			? count + ' Stream Deck device(s) connected — click to disconnect'
			: 'Connect an Elgato Stream Deck (opens the WebHID picker)';
	};
	if (sdBtn) {
		sdBtn.addEventListener('click', () => {
			if (!streamDeck.isSupported()) { renderStreamDeck(); return; }
			if (streamDeck.deviceCount() > 0) {
				streamDeck.disconnect()
					.then(() => { renderStreamDeck(); toast('Stream Deck disconnected', 'info'); })
					.catch((err) => { renderStreamDeck(); toast(err && err.message ? err.message : 'Could not disconnect Stream Deck', 'error'); });
				return;
			}
			streamDeck.connect()
				.then((devices) => {
					renderStreamDeck();
					toast('Stream Deck connected: ' + devices.length + ' device' + (devices.length === 1 ? '' : 's'), 'info');
				})
				.catch((err) => {
					renderStreamDeck();
					toast(err && err.message ? err.message : 'Could not connect Stream Deck', 'error');
				});
		}, false);
	}
	streamDeck.onKeyDown((keyIndex) => {
		try {
			Promise.resolve(surfaceApp.triggerTileIndex(keyIndex, { source: 'streamdeck' }))
				.catch((err) => console.warn('CtrlBox: Stream Deck action failed', err));
		} catch (err) {
			console.warn('CtrlBox: Stream Deck action failed', err);
		}
	});
	streamDeck.onDevicesChanged(() => renderStreamDeck());
	renderStreamDeck();
	if (streamDeck.isSupported()) {
		streamDeck.reconnectGranted()
			.then(() => renderStreamDeck())
			.catch((err) => { console.warn('CtrlBox: Stream Deck reconnect failed', err); renderStreamDeck(); });
	}

	wr.init_ctrlbox(ctrlbox);
	wr.set_mode(initialMode, false);

	endpointsPanel = setupEndpointsPanel(settings, toast, () => {
		if (showPanel) showPanel.close();
	});
	showPanel = setupShowPanel({
		settings : settings,
		showTimer: showTimer,
		autopilot: autopilot,
		wr       : wr,
		toast    : toast,
		dsk      : dsk,
		getScenes: getVisibleScenes,
		getDskKeyers: () => {
			try {
				return dsk.available === false ? [] : dsk.list();
			} catch {
				return [];
			}
		},
		isConnected: () => !!(ctrlbox && ctrlbox.connected),
		onMonitorChange: () => { try { surfaceApp.syncMonitors(); } catch { /* ignore */ } },
		syncTimer: () => wr.sync_show_timer(),
		onOpen   : () => { if (endpointsPanel) endpointsPanel.close(); },
		onTallyName: (name) => {
			if (tallyParam === null)
				tally.setName(name || null);
		},
		onFtbScene: (name) => {
			switcher.blackScene = name || 'Black';
		},
		onSettingsApplied: (doc) => {
			const next = doc || settings.doc || {};
			switcher.blackScene = next.ftbScene || 'Black';
			if (tallyParam === null)
				tally.setName(next.tallyName || null);
			try {
				const auto = normalizeAutopilotOptions(next.autopilot || {});
				autopilot.dwellMs = auto.dwellMs;
				autopilot.waitMediaEnd = auto.waitMediaEnd;
			} catch { /* ignore */ }
			try {
				const timer = normalizeShowTimerConfig(next.showTimer || {});
				showTimer.countDown = timer.mode !== 'up';
				showTimer.reset(timer.seconds);
			} catch { /* ignore */ }
			try { surfaceApp.syncMonitors(); } catch { /* ignore */ }
			try { wr.sync_show_timer(); } catch { /* ignore */ }
			try { wr.sync_surface_buttons(); } catch { /* ignore */ }
		},
	});

	window.setTimeout(wrc.autoConnect.bind(wrc), 1000);
}, false);
