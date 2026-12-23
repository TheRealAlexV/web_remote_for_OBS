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
import TallyView from './views/TallyView.js';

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
	const switcher     = new Switcher(wrc);
	const dsk          = new Dsk(wrc);
	const monitors     = new MonitorPoller(wrc);
	const autopilot    = new Autopilot(wrc);
	const timerConfig  = settings.doc.showTimer || {};
	const showTimer    = new ShowTimer({ seconds: Number(timerConfig.seconds) || 0 });
	const stats        = new StatsPoller(wrc);
	const surfaceStore = new SurfaceStore();

	const wr = new WebRemote();
	window.wr = wr;

	const getScenes = () => (wr.raw_scenes || []);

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
		wantMeters: () => { syncMeterDemand(); }
	});

	const switcherPane = new SwitcherPane({
		switcher : switcher,
		dsk      : dsk,
		state    : state,
		getScenes: getScenes,
		toast    : toast,
		bus      : bus,
		connected: false
	});
	const layersPane = new LayersPane({ wrc, state, connected: false });
	const tally = initialMode === 'tally'
		? new TallyView({
			state    : state,
			name     : (tallyParam !== null && tallyParam !== '') ? tallyParam : null,
			connected: false
		})
		: null;

	let is_connected   = false;
	let demand_held    = false;
	let demand_release = null;
	let ctrlbox        = null;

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
		monitors,
		autopilot,
		showTimer,
		stats,
		surfaceStore,
		surfaceApp,
		switcherPane,
		layersPane,
		tally,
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
		stats.start();
		syncMeterDemand();

		// SwitcherPane also refreshes on hydrate; if no pane is mounted, make sure
		// the Dsk probe still runs on connect.
		if (dsk.available === null && !(switcherPane && switcherPane._probing))
			Promise.resolve().then(() => dsk.probe()).catch(() => {});

		state.hydrate().then(function () {
			if (!is_connected)
				return;

			switcherPane.refresh();
			layersPane.refresh();

			if (tally)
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

		if (tally)
			tally.setConnected(false);
	});

	wr.init_ctrlbox(ctrlbox);
	wr.set_mode(initialMode, false);

	window.setTimeout(wrc.autoConnect.bind(wrc), 1000);
}, false);
