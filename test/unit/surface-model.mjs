import assert from 'node:assert/strict';
import {
	bindingsForTile,
	normalizeBinding,
	normalizeAction,
	buildWriteAction,
	tileNeedsMeters,
	pageNeedsMeters,
	computePaletteDrop,
	SurfaceApp,
	default as SurfaceAppDefault,
} from '../../js/surface/SurfaceApp.js';
import {
	deriveTile,
	whenMatches,
	feedbackTruthy,
	formatNumber,
	formatSeconds,
	iconSvg,
	INTERACTIVE_TYPES,
} from '../../js/surface/tiles/base.js';
import {
	buildInspectorModel,
	buildAction,
	buildActionForAdapter,
	buildBinding,
	defaultFieldValues,
	paramFields,
	actionSummary,
	bindingSummary,
	feedbackCatalogs,
} from '../../js/surface/Inspector.js';
import { newTile, TILE_TYPES } from '../../js/surface/schema.js';
import { PALETTE_GROUPS, paletteItem, createTileOverrides } from '../../js/surface/Palette.js';
import { makeUniquePageIds } from '../../js/surface/PageBar.js';
import { formatSeconds as baseFormatSeconds } from '../../js/surface/tiles/base.js';
import { statusFromDerived } from '../../js/surface/tiles/StatusTile.js';
import { meterDbText, meterLevels } from '../../js/surface/tiles/MeterTile.js';

// ---------- feedback alias normalisation ----------

// L5 seed fader: audio.volume alias gets the bound input and dB unit
{
	const tile = newTile('fader', {
		value   : { bind: 'input-uuid-1' },
		feedback: [{ adapter: 'obs', type: 'audio.volume' }],
	});
	const list = bindingsForTile(tile);
	assert.equal(list.length, 1);
	assert.equal(list[0].type, 'input.volume');
	assert.deepEqual(list[0].params, { input: 'input-uuid-1', unit: 'db' });
}

// L5 seed scene: scene.program alias resolves to scene.isProgram with scene name
{
	const tile = newTile('scene', {
		value   : { bind: 'Cam Wide' },
		feedback: [{ adapter: 'obs', type: 'scene.program' }],
	});
	const list = bindingsForTile(tile);
	assert.equal(list.length, 1);
	assert.equal(list[0].type, 'scene.isProgram');
	assert.equal(list[0].params.scene, 'Cam Wide');
}

// pseudo bindings without params are dropped rather than sent to OBS
{
	assert.equal(normalizeBinding({ value: { bind: 'record.toggle' } }, { adapter: 'obs', type: 'stream.toggle' }), null);
	assert.equal(normalizeBinding({ value: { bind: 'switcher.tbar' } }, { adapter: 'obs', type: 'scene.program' }), null);
}

// explicit params win over value.bind
{
	const b = normalizeBinding({ value: { bind: 'ignored' } }, { adapter: 'obs', type: 'audio.volume', params: { input: 'explicit' } });
	assert.equal(b.type, 'input.volume');
	assert.equal(b.params.input, 'explicit');
	assert.equal(b.params.unit, 'db');
}

// no feedback: value.bind synthesises a feedback binding for faders/meters
{
	const fader = newTile('fader', { value: { bind: 'Mic' }, feedback: [] });
	const list = bindingsForTile(fader);
	assert.equal(list.length, 1);
	assert.equal(list[0].type, 'input.volume');
	assert.equal(list[0].params.input, 'Mic');
	assert.equal(list[0].params.unit, 'db');

	const meter = newTile('meter', { value: { bind: 'Mic' }, feedback: [] });
	assert.equal(bindingsForTile(meter)[0].type, 'input.level');

	const record = newTile('toggle', { value: { bind: 'record.toggle' }, feedback: [] });
	assert.equal(bindingsForTile(record)[0].type, 'record.active');
	assert.equal(bindingsForTile(record)[0].params.record, undefined);
}

// unknown HTTP feedback type is dropped; poll kept
{
	assert.equal(normalizeBinding({}, { adapter: 'http', type: 'request' }), null);
	const poll = normalizeBinding({}, { adapter: 'http', type: 'poll', params: { endpoint: 'local' }, everyMs: '5000', when: 'truthy', apply: 'state' });
	assert.equal(poll.type, 'poll');
	assert.equal(poll.everyMs, 5000);
	assert.equal(poll.when, undefined);
	assert.equal(poll.apply, undefined);
}

// ---------- run-mode state mapping (feedback -> tile state) ----------

{
	const toggle = newTile('toggle', { id: 't1' });
	const entries = [{ binding: { type: 'record.active' }, value: true }];
	const on = deriveTile(toggle, entries, {});
	assert.equal(on.on, true);
	assert.equal(on.state, 'on');
	assert.equal(on.badge, ''); // app adds ON/OFF badge; core stays semantic

	const off = deriveTile(toggle, [{ binding: { type: 'record.active' }, value: false }], {});
	assert.equal(off.on, false);
	assert.equal(off.state, 'idle');
}

{
	// scene tally: program / preview / both each get a text badge
	const scene = newTile('scene', { id: 's1' });
	const prog = deriveTile(scene, [{ binding: { type: 'scene.isProgram' }, value: true }], {});
	assert.equal(prog.tallyState, 'program');
	assert.equal(prog.badge, 'PROGRAM');
	assert.equal(prog.tally.program, true);
	assert.equal(prog.state, 'on', 'program feedback drives state on');
	assert.equal(prog.active, true, 'program feedback drives active');
	assert.equal(prog.on, true);

	const prev = deriveTile(scene, [{ binding: { type: 'scene.isPreview' }, value: true }], {});
	assert.equal(prev.tallyState, 'preview');
	assert.equal(prev.badge, 'PREVIEW');
	assert.equal(prev.state, 'on', 'preview feedback drives state on');
	assert.equal(prev.active, true, 'preview feedback drives active');
	assert.equal(prev.on, true);

	const both = deriveTile(scene, [
		{ binding: { type: 'scene.isProgram' }, value: true },
		{ binding: { type: 'scene.isPreview' }, value: true },
	], {});
	assert.equal(both.tallyState, 'both');
	assert.equal(both.badge, 'PROGRAM + PREVIEW');
	assert.equal(both.state, 'on');
	assert.equal(both.active, true);

	// locked precedence still wins over feedback-driven state
	const lockedPreview = deriveTile(scene, [{ binding: { type: 'scene.isPreview' }, value: true }], { locked: true });
	assert.equal(lockedPreview.state, 'locked');
	assert.equal(lockedPreview.active, true);

	// non-scene tile bound to scene.isPreview is lit the same way
	const button = newTile('button', { id: 'b1' });
	const litButton = deriveTile(button, [{ binding: { type: 'scene.isPreview' }, value: true }], {});
	assert.equal(litButton.tallyState, 'preview');
	assert.equal(litButton.on, true);
	assert.equal(litButton.active, true);
	assert.equal(litButton.state, 'on');

	const unlitButton = deriveTile(button, [{ binding: { type: 'scene.isPreview' }, value: false }], {});
	assert.equal(unlitButton.on, false);
	assert.equal(unlitButton.state, 'idle');

	// when/equals condition honoured on boolean-ish feedback
	const eqHit = deriveTile(button, [{ binding: { type: 'scene.isPreview', when: 'equals', equals: 'live' }, value: 'live' }], {});
	assert.equal(eqHit.state, 'on');
	assert.equal(eqHit.active, true);
	const eqMiss = deriveTile(button, [{ binding: { type: 'scene.isPreview', when: 'equals', equals: 'live' }, value: 'offline' }], {});
	assert.equal(eqMiss.state, 'idle');
	assert.equal(eqMiss.active, false);
}

{
	// action state overrides feedback and always carries a non-colour badge
	const button = newTile('button', { id: 'b1' });
	assert.equal(deriveTile(button, [], { action: 'armed' }).state, 'armed');
	assert.equal(deriveTile(button, [], { action: 'armed' }).badge, 'ARMED');
	assert.equal(deriveTile(button, [], { action: 'holding' }).state, 'holding');
	assert.equal(deriveTile(button, [], { action: 'holding' }).badge, 'HOLD');
	const ok = deriveTile(button, [], { action: 'success' });
	assert.equal(ok.state, 'success');
	assert.equal(ok.badge, '✓');
	const bad = deriveTile(button, [], { action: 'error' });
	assert.equal(bad.state, 'error');
	assert.equal(bad.badge, '✕');
}

{
	// lock and disabled beat everything, including feedback and action state
	const toggle = newTile('toggle', { id: 't2' });
	const locked = deriveTile(toggle, [{ binding: { type: 'record.active' }, value: true }], { locked: true, action: 'success' });
	assert.equal(locked.state, 'locked');
	assert.equal(locked.badge, 'LOCKED');

	const inertTile = { ...newTile('button', { id: 'x' }), inert: true };
	const disabled = deriveTile(inertTile, [], {});
	assert.equal(disabled.state, 'disabled');
	assert.equal(disabled.badge, 'DISABLED');
}

{
	// numeric value bindings fill .value, not .on; arrays are meter levels
	const fader = newTile('fader', { id: 'f1' });
	const v = deriveTile(fader, [{ binding: { type: 'input.volume', apply: 'value' }, value: -12 }], {});
	assert.equal(v.value, -12);
	assert.equal(v.on, false);
	assert.equal(v.active, false);
	assert.equal(v.state, 'idle');

	const loudFader = deriveTile(fader, [{ binding: { type: 'input.volume' }, value: 0.8 }], {});
	assert.equal(loudFader.value, 0.8);
	assert.equal(loudFader.on, false);
	assert.equal(loudFader.state, 'idle');

	const meter = newTile('meter', { id: 'm1' });
	const m = deriveTile(meter, [{ binding: { type: 'input.level' }, value: [[0.5, 0.8, 0]] }], {});
	assert.equal(m.value, 0.5);
	assert.deepEqual(m.level, [[0.5, 0.8, 0]]);
	assert.equal(m.on, false);
	assert.equal(m.active, false);
	assert.equal(m.state, 'idle');

	// non-boolean HTTP poll text never lights a tile
	const pollButton = newTile('button', { id: 'pb1' });
	const polled = deriveTile(pollButton, [{ binding: { type: 'poll', apply: 'text' }, value: 'Online' }], {});
	assert.equal(polled.text, 'Online');
	assert.equal(polled.on, false);
	assert.equal(polled.active, false);
	assert.equal(polled.state, 'idle');
}

{
	// status text apply
	const status = newTile('status', { id: 'st' });
	const s = deriveTile(status, [{ binding: { type: 'poll', apply: 'text' }, value: 'Online' }], {});
	assert.equal(s.text, 'Online');
	assert.equal(s.on, false);
	assert.equal(s.active, false);
}

// when / equals / falsy mapping
{
	assert.equal(whenMatches(true), true);
	assert.equal(whenMatches(0), false);
	assert.equal(whenMatches('0'), false);
	assert.equal(whenMatches('false'), false);
	assert.equal(whenMatches({ enabled: true }), true);
	assert.equal(whenMatches([0, 0, 1]), true);
	assert.equal(whenMatches(true, { when: 'falsy' }), false);
	assert.equal(whenMatches(false, { when: 'falsy' }), true);
	assert.equal(whenMatches('live', { when: 'equals', equals: 'live' }), true);
	assert.equal(whenMatches('offline', { when: 'equals', equals: 'live' }), false);
	assert.equal(feedbackTruthy(null), false);
	assert.equal(feedbackTruthy(2), true);
}

// tile modules registry and interactive types
{
	assert.deepEqual(Object.keys(TILE_TYPES).sort(), ['button', 'fader', 'knob', 'label', 'media', 'meter', 'monitor', 'scene', 'status', 'tbar', 'timer', 'toggle']);
	for (const type of ['fader', 'knob']) assert.ok(INTERACTIVE_TYPES.has(type));
	assert.ok(!INTERACTIVE_TYPES.has('label'));
	assert.ok(!INTERACTIVE_TYPES.has('monitor'));
}

// ---------- action/write normalisation ----------

{
	const tile = newTile('fader', {
		value: { bind: 'Desk', write: { adapter: 'obs', type: 'audio.volume', params: { input: 'Desk' } } },
	});
	const write = buildWriteAction(tile, -6);
	assert.equal(write.type, 'input.volume');
	assert.equal(write.params.input, 'Desk');
	assert.equal(write.params.volume, -6);
	assert.equal(write.params.unit, 'db');
	assert.equal(buildWriteAction(newTile('button'), 1), null);
}

{
	// real action names are preserved, only legacy write names are aliased
	assert.equal(normalizeAction({ adapter: 'obs', type: 'record.toggle' }, {}).type, 'record.toggle');
	assert.equal(normalizeAction({ adapter: 'obs', type: 'scene.preview' }, {}).type, 'scene.preview');
	assert.equal(normalizeAction({ adapter: 'obs', type: 'scene.program' }, {}).type, 'scene.program');
	assert.equal(normalizeAction({ adapter: 'obs', type: 'audio.volume' }, {}).type, 'input.volume');
	assert.equal(normalizeAction({ adapter: 'obs', type: 'input.volume', params: {} }, { value: { bind: 'Mic' } }).params.input, 'Mic');
}

// meter demand
{
	const page = { tiles: [newTile('label')] };
	assert.equal(pageNeedsMeters(page), false);
	page.tiles.push(newTile('meter'));
	assert.equal(pageNeedsMeters(page), true);
	assert.equal(tileNeedsMeters(newTile('button')), false);
	const scene = newTile('scene', { feedback: [{ adapter: 'obs', type: 'input.level' }] });
	assert.equal(tileNeedsMeters(scene), true);
}

// palette grouping + presets + first free spot drop
{
	assert.deepEqual(PALETTE_GROUPS.map((g) => g.id), ['obs', 'control', 'display', 'http']);
	assert.ok(paletteItem('http-request').preset.actions.press.length === 1);
	const overrides = createTileOverrides(paletteItem('http-status'));
	assert.equal(overrides.type, 'status');
	assert.equal(overrides.feedback[0].adapter, 'http');

	const grid = { cols: 4, rowH: 64, gap: 8 };
	const rect = { left: 0, top: 0, width: 400, height: 400 };
	const empty = { grid, tiles: [] };
	const drop = computePaletteDrop(empty, paletteItem('button'), 210, 10, rect);
	assert.equal(drop.ok, true);
	assert.equal(drop.usedFallback, false);
	assert.deepEqual(drop.cell, { x: 2, y: 0, w: 2, h: 1 });

	const blocked = { grid, tiles: [{ id: 'a', x: 0, y: 0, w: 4, h: 1 }] };
	const fallback = computePaletteDrop(blocked, paletteItem('button'), 10, 10, rect);
	assert.equal(fallback.ok, false);
	assert.equal(fallback.usedFallback, true);
	assert.deepEqual(fallback.cell, { x: 0, y: 1, w: 2, h: 1 });

	const outside = computePaletteDrop(empty, paletteItem('button'), -50, -50, rect);
	assert.equal(outside.ok, false);
	assert.equal(outside.cell.x, 0);
	assert.equal(outside.cell.y, 0);

	assert.deepEqual(computePaletteDrop(null, paletteItem('button'), 0, 0, rect), { cell: null, ok: false, usedFallback: false });
}

// ---------- inspector form model from registry.describe() ----------

const fakeDescribe = {
	adapters: [
		{
			id     : 'obs',
			label  : 'OBS',
			actions: [
				{
					type    : 'scene.preview',
					label   : 'Preview scene',
					confirm : 'none',
					params  : [
						{ name: 'scene', type: 'string', label: 'Scene', required: true, default: 'Cam 1' },
						{ name: 'sceneUuid', type: 'string', label: 'Scene UUID' },
					],
				},
				{
					type  : 'input.volume',
					label : 'Set input volume',
					params: [
						{ name: 'input', type: 'string', label: 'Input', required: true },
						{ name: 'volume', type: 'number', label: 'Volume', required: true },
						{
							name   : 'unit',
							type   : 'select',
							label  : 'Unit',
							default: 'mul',
							options: [{ value: 'mul', label: 'Multiplier' }, { value: 'db', label: 'Decibels' }],
						},
						{ name: 'extra', type: 'json', label: 'Extra' },
					],
				},
				{
					type  : 'record.toggle',
					label : 'Toggle recording',
					params: [{ name: 'force', type: 'boolean', label: 'Force', default: false }],
				},
			],
		},
		{
			id     : 'http',
			label  : 'HTTP',
			actions: [
				{
					type  : 'request',
					label : 'HTTP request',
					params: [
						{ name: 'method', type: 'select', label: 'Method', required: true, options: ['GET', 'POST'] },
						{ name: 'path', type: 'string', label: 'Path', required: true, default: '/' },
					],
				},
			],
		},
	],
};

const obsFeedback = [
	{ type: 'scene.isProgram', label: 'Scene is program', params: [{ name: 'scene', type: 'string', label: 'Scene', required: true }] },
	{ type: 'input.volume', label: 'Input volume', params: [{ name: 'input', type: 'string', label: 'Input', required: true }] },
	{ type: 'record.active', label: 'Recording active', params: [] },
];

{
	const tile = newTile('scene', {
		id    : 's1',
		label : 'Cam 1',
		x     : 2,
		y     : 1,
		icon  : 'camera',
		feedback: [{ adapter: 'obs', type: 'scene.isProgram', params: { scene: 'Cam 1' } }],
		actions : { press: [{ adapter: 'obs', type: 'scene.preview', params: { scene: 'Cam 1' } }] },
		style   : { preset: 'accent', size: 'lg' },
		safety  : { confirm: 'twoClick', lockable: true },
	});

	const model = buildInspectorModel(tile, fakeDescribe, (id) => (id === 'obs' ? obsFeedback : []));
	assert.equal(model.id, 's1');
	assert.equal(model.type, 'scene');
	assert.equal(model.typeLabel, TILE_TYPES.scene.label);
	assert.deepEqual(model.position, { x: 2, y: 1, w: 3, h: 2 });
	assert.equal(model.label.icon, 'camera');
	assert.equal(model.style.preset, 'accent');
	assert.equal(model.safety.confirm, 'twoClick');
	assert.equal(model.safety.lockable, true);

	// action model exposes 3 phases and decoded adapter metadata
	assert.deepEqual(model.action.phases, ['press', 'release', 'long']);
	assert.equal(model.action.items.press.length, 1);
	assert.equal(model.action.items.press[0].adapter, 'obs');
	assert.equal(model.action.items.press[0].type, 'scene.preview');
	assert.deepEqual(model.action.items.press[0].params, { scene: 'Cam 1' });
	assert.match(model.action.items.press[0].label, /Preview scene/);
	assert.equal(model.action.adapters.length, 2);
	assert.equal(model.action.adapters[0].actions.length, 3);
	assert.deepEqual(model.action.adapters[0].actions[1].params.map((p) => p.type), ['string', 'number', 'select', 'json']);

	// feedback catalogs include adapter metadata + describe action lists + http poll preset
	const httpCatalog = model.feedback.catalogs.find((c) => c.id === 'http');
	assert.ok(httpCatalog.types.some((t) => t.type === 'poll'));
	assert.ok(httpCatalog.types.some((t) => t.type === 'request'));

	const obsCatalog = model.feedback.catalogs.find((c) => c.id === 'obs');
	assert.ok(obsCatalog.types.some((t) => t.type === 'scene.isProgram'));
	assert.ok(obsCatalog.types.some((t) => t.type === 'record.active'));
	// deduped by type
	assert.equal(obsCatalog.types.filter((t) => t.type === 'scene.isProgram').length, 1);

	assert.equal(model.feedback.bindings.length, 1);
	assert.equal(model.feedback.bindings[0].when, 'truthy');
	assert.equal(model.feedback.bindings[0].apply, 'state');
	assert.match(model.feedback.bindings[0].label, /scene\.isProgram/);
}

{
	// empty tile model: defaults and empty lists, no throw
	const tile = newTile('button');
	const model = buildInspectorModel(tile, fakeDescribe, obsFeedback);
	assert.deepEqual(model.action.items, { press: [], release: [], long: [] });
	assert.deepEqual(model.feedback.bindings, []);
	assert.equal(model.feedback.catalogs.length, 2);
	assert.equal(model.safety.confirm, 'none');
}

// feedbackCatalogs accepts adapterFeedback array keyed by adapter id
{
	const catalogs = feedbackCatalogs(fakeDescribe, { obs: obsFeedback });
	assert.equal(catalogs.find((c) => c.id === 'obs').types.length, 5);
}

// paramFields metadata passthrough
{
	const fields = paramFields(fakeDescribe.adapters[0].actions[1].params);
	assert.equal(fields.length, 4);
	assert.equal(fields[2].default, 'mul');
	assert.deepEqual(fields[2].options, [{ value: 'mul', label: 'Multiplier' }, { value: 'db', label: 'Decibels' }]);
	assert.deepEqual(paramFields(null), []);
}

// buildActionForAdapter: validation + coercion
{
	const ok = buildActionForAdapter(fakeDescribe, 'obs', 'scene.preview', { scene: 'Cam 2', sceneUuid: '' });
	assert.equal(ok.ok, true);
	assert.deepEqual(ok.action, { adapter: 'obs', type: 'scene.preview', params: { scene: 'Cam 2' } });

	const missing = buildActionForAdapter(fakeDescribe, 'obs', 'scene.preview', { scene: '', sceneUuid: 'u' });
	assert.equal(missing.ok, false);
	assert.equal(missing.action, null);
	assert.match(missing.errors.scene, /required/i);

	const vol = buildActionForAdapter(fakeDescribe, 'obs', 'input.volume', { input: 'Mic', volume: '5', unit: 'db', extra: '{"a":1}' });
	assert.equal(vol.ok, true);
	assert.deepEqual(vol.action.params, { input: 'Mic', volume: 5, unit: 'db', extra: { a: 1 } });

	const badNum = buildActionForAdapter(fakeDescribe, 'obs', 'input.volume', { input: 'Mic', volume: 'loud', unit: 'mul' });
	assert.equal(badNum.ok, false);
	assert.ok(badNum.errors.volume);

	const badJson = buildActionForAdapter(fakeDescribe, 'obs', 'input.volume', { input: 'Mic', volume: '1', unit: 'mul', extra: '{oops' });
	assert.equal(badJson.ok, false);
	assert.ok(badJson.errors.extra);

	const badSelect = buildActionForAdapter(fakeDescribe, 'obs', 'input.volume', { input: 'Mic', volume: '1', unit: 'percent' });
	assert.equal(badSelect.ok, false);
	assert.ok(badSelect.errors.unit);

	const boolAct = buildActionForAdapter(fakeDescribe, 'obs', 'record.toggle', { force: true });
	assert.equal(boolAct.ok, true);
	assert.deepEqual(boolAct.action.params, { force: true });

	const unknown = buildActionForAdapter(fakeDescribe, 'obs', 'nope', {});
	assert.equal(unknown.ok, false);
	assert.ok(unknown.errors._);

	const httpAct = buildActionForAdapter(fakeDescribe, 'http', 'request', { method: 'GET', path: '/status' });
	assert.equal(httpAct.ok, true);
	assert.equal(httpAct.action.adapter, 'http');
	assert.equal(httpAct.action.params.path, '/status');

	assert.equal(buildAction(null, {}).ok, false);
	assert.equal(actionSummary(vol.action, fakeDescribe).includes('Set input volume'), true);
}

// buildBinding: params validation + when/apply/everyMs mapping
{
	const catalog = obsFeedback.find((f) => f.type === 'scene.isProgram');
	const good = buildBinding(fakeDescribe, catalog, 'obs', 'scene.isProgram', { scene: 'Cam 1' }, { when: 'truthy', apply: 'state', everyMs: '' });
	assert.equal(good.ok, true);
	assert.deepEqual(good.binding, { adapter: 'obs', type: 'scene.isProgram', params: { scene: 'Cam 1' } });

	const conditions = buildBinding(fakeDescribe, catalog, 'obs', 'scene.isProgram', { scene: 'Cam 1' }, { when: 'equals', equals: 'live', apply: 'text', everyMs: '1000' });
	assert.equal(conditions.ok, true);
	assert.deepEqual(conditions.binding, {
		adapter: 'obs',
		type   : 'scene.isProgram',
		params : { scene: 'Cam 1' },
		when   : 'equals',
		equals : 'live',
		apply  : 'text',
		everyMs: 1000,
	});

	const falsy = buildBinding(fakeDescribe, catalog, 'obs', 'scene.isProgram', { scene: 'Cam 1' }, { when: 'falsy' });
	assert.equal(falsy.binding.when, 'falsy');
	assert.equal(falsy.binding.equals, undefined);

	const missing = buildBinding(fakeDescribe, catalog, 'obs', 'scene.isProgram', { scene: '' });
	assert.equal(missing.ok, false);
	assert.ok(missing.errors.scene);

	const bad = buildBinding(fakeDescribe, null, 'obs', 'x', {});
	assert.equal(bad.ok, false);
	assert.ok(bad.errors._);
	assert.match(bindingSummary(conditions.binding), /equals live/);
	assert.match(bindingSummary(conditions.binding), /apply text/);
	assert.match(bindingSummary(conditions.binding), /every 1000ms/);
}

// defaultFieldValues prefill from metadata and existing params
{
	const fields = [
		{ name: 'method', type: 'select', label: 'Method', options: ['GET'], default: 'GET' },
		{ name: 'force', type: 'boolean', label: 'Force', default: true },
		{ name: 'extra', type: 'json', label: 'Extra', default: { a: 1 } },
		{ name: 'path', type: 'string', label: 'Path' },
	];
	assert.deepEqual(defaultFieldValues(fields, { path: '/x' }), {
		method: 'GET',
		force : true,
		extra : '{"a":1}',
		path  : '/x',
	});
	const plain = buildAction(fields[3], {});
	assert.equal(plain.ok, true);
}

// ---------- small pure tile helpers ----------

{
	assert.equal(formatSeconds(0), '00:00:00');
	assert.equal(formatSeconds(3661), '01:01:01');
	assert.equal(formatSeconds(-5), '00:00:00');
	assert.equal(baseFormatSeconds(59.9), '00:00:59');
	assert.equal(formatNumber(1.234, 0.01), '1.23');
	assert.equal(formatNumber(2, 0.01), '2');
	assert.equal(formatNumber(12, 1), '12');

	const status = newTile('status', { style: { format: 'time', warn: 60 } });
	assert.equal(statusFromDerived(status, { value: 65, text: null }).level, 'warn');
	assert.equal(statusFromDerived(status, { value: 65, text: null }).text.startsWith('! '), true);
	assert.equal(statusFromDerived(status, { value: 10, text: null }).text, '00:00:10');
	assert.equal(statusFromDerived({ style: { crit: 0.9 } }, { value: 0.95, text: null }).level, 'crit');
	assert.equal(statusFromDerived(status, { text: 'Online', value: null }).text, 'Online');

	assert.equal(meterDbText([[[0, 0, 0]]]), '-inf dB');
	assert.equal(meterDbText([[1, 1, 1]]).endsWith('dB'), true);
	assert.equal(meterDbText([[2, 2, 2]]).includes('CLIP'), true);
	assert.equal(meterLevels(0.5).length, 1);
	assert.equal(meterLevels([[0.2, 0.4, 0]]).length, 1);
}

// iconSvg returns null without a DOM; building fails cleanly instead of crashing import
{
	assert.equal(iconSvg(null, 'play'), null);
	assert.equal(typeof iconSvg, 'function');
}

// ---------- PageBar: pageFromDashboard id deduplication ----------

{
	const doc = {
		profiles: [{
			id        : 'profile-main',
			activePage: 'page-1',
			pages     : [{ id: 'page-1', tiles: [{ id: 'tile-1' }] }],
		}],
	};
	const page = makeUniquePageIds({ id: 'page-1', name: 'Dash', tiles: [{ id: 'tile-1' }, { id: 'tile-2' }] }, doc);
	assert.equal(page.id, 'page-1-2');
	assert.deepEqual(page.tiles.map((t) => t.id), ['tile-1-2', 'tile-2']);
	// unrelated ids untouched, input not mutated
	assert.equal(doc.profiles[0].pages[0].id, 'page-1');
}

// normaliseBinding/action surface and module import sanity (no top-level DOM access)
{
	assert.equal(typeof SurfaceApp, 'function');
	assert.equal(SurfaceAppDefault, SurfaceApp);
	assert.equal(typeof computePaletteDrop, 'function');
	assert.equal(typeof bindingsForTile, 'function');
}
