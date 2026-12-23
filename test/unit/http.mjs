/**
 * Unit tests for httpAdapter and FeedbackHub.
 *
 *	node test/unit/http.mjs
 */

import ActionRegistry from '../../js/actions/ActionRegistry.js';
import * as httpAdapter from '../../js/actions/httpAdapter.js';
import FeedbackHub, { resolveJsonPath } from '../../js/actions/Feedback.js';
import * as obsAdapter from '../../js/actions/obsAdapter.js';

const tests = [];

function test (name, fn) {
	tests.push({ name, fn });
}

function canon (value) {
	if (Array.isArray(value))
		return `[${value.map(canon).join(',')}]`;
	if (value && typeof value === 'object') {
		return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canon(value[key])}`).join(',')}}`;
	}
	return JSON.stringify(value);
}

function eq (actual, expected, what) {
	const a = canon(actual);
	const b = canon(expected);
	if (a !== b)
		throw new Error(`${what}: expected ${b}, got ${a}`);
}

function ok (condition, what) {
	if (!condition)
		throw new Error(what);
}

function includes (haystack, needle, what) {
	if (!String(haystack).includes(needle))
		throw new Error(`${what}: expected ${JSON.stringify(haystack)} to include ${JSON.stringify(needle)}`);
}

async function flush () {
	for (let i = 0; i < 4; i++)
		await Promise.resolve();
	await new Promise((resolve) => setImmediate(resolve));
	await new Promise((resolve) => setImmediate(resolve));
}

function createClock (start = 0) {
	let time = start;
	let nextId = 0;
	const timers = new Map();
	const clock = {
		now: () => time,
		setTimeout: (fn, ms) => {
			const id = ++nextId;
			timers.set(id, { at: time + Number(ms || 0), fn });
			return id;
		},
		clearTimeout: (id) => { timers.delete(id); },
		pending: () => timers.size,
		advance: async (ms) => {
			const end = time + ms;
			for (let guard = 0; guard < 10000; guard++) {
				let next = null;
				for (const [id, timer] of timers) {
					if (timer.at <= end && (!next || timer.at < next.timer.at || (timer.at === next.timer.at && id < next.id)))
						next = { id, timer };
				}
				if (!next)
					break;
				timers.delete(next.id);
				time = next.timer.at;
				next.timer.fn();
				await flush();
			}
			time = end;
			await flush();
		},
	};
	return clock;
}

function jsonResponse (status, data, statusText = 'OK') {
	const text = data === undefined ? '' : JSON.stringify(data);
	return {
		status,
		statusText,
		headers: { get: (name) => (String(name).toLowerCase() === 'content-type' ? 'application/json' : null) },
		text: async () => text,
	};
}

function makeFetch (handler) {
	const calls = [];
	const fn = async (url, init = {}) => {
		calls.push({ url, init });
		return await handler(url, init, calls.length);
	};
	fn.calls = calls;
	return fn;
}

// --- renderTemplate -----------------------------------------------------------

test('renderTemplate: substitutes vars, keeps 0, missing becomes empty', async () => {
	eq(httpAdapter.renderTemplate('{{a}}/{{ b }}/{{c}}', { a: 'x', b: 2, c: 0 }), 'x/2/0', 'render basic');
	eq(httpAdapter.renderTemplate('{{missing}}/{{nil}}/{{undef}}', { nil: null, undef: undefined }), '//', 'render missing');
	eq(httpAdapter.renderTemplate('{{a}}-{{a}}', { a: 'z' }), 'z-z', 'render repeated');
	eq(httpAdapter.renderTemplate('/static', {}), '/static', 'render static');
	const object = { x: '{{a}}' };
	ok(httpAdapter.renderTemplate(object, { a: 'v' }) === object, 'non-string returned unchanged');
	eq(httpAdapter.renderTemplate('{{a}}{{b}}', { a: 'new', b: 'line' }), 'newline', 'adjacent');
});

// --- resolveEndpoint ----------------------------------------------------------

test('resolveEndpoint: array, plain object, and wrapper shapes', async () => {
	const endpoints = [
		{ id: 'a', name: 'A', baseUrl: 'http://a', via: 'direct' },
		{ id: 'b', name: 'B', baseUrl: 'http://b', via: 'proxy' },
	];
	eq(httpAdapter.resolveEndpoint(endpoints, 'b').baseUrl, 'http://b', 'array find');
	eq(httpAdapter.resolveEndpoint(endpoints, 'zzz'), null, 'array missing');
	eq(httpAdapter.resolveEndpoint({ b: { baseUrl: 'http://b' } }, 'b'), { id: 'b', baseUrl: 'http://b' }, 'object map adds id');
	eq(httpAdapter.resolveEndpoint({ endpoints }, 'a').name, 'A', 'wrapped endpoints');
	eq(httpAdapter.resolveEndpoint(null, 'a'), null, 'no endpoints');
});

// --- buildRequest -------------------------------------------------------------

test('buildRequest direct: templates path/query/headers/body and joins baseUrl', async () => {
	const endpoint = { id: 'shock', name: 'ShockBox', baseUrl: 'http://127.0.0.1:8972/', via: 'direct' };
	const action = {
		adapter: 'http', type: 'request',
		params: {
			endpoint: 'shock',
			method: 'post',
			path: '/api/{{target}}?mode=fast',
			query: { on: '{{value}}', tag: ['a', '{{b}}'] },
			headers: { 'x-token': '{{token}}' },
			body: { state: '{{value}}', count: 3 },
			expect: { status: [200] },
		},
	};
	const vars = { target: 'light', value: true, b: 'B', token: 'tk' };
	const request = httpAdapter.buildRequest(action, endpoint, vars);
	eq(request.via, 'direct', 'direct via');
	eq(request.endpointId, 'shock', 'direct endpoint id');
	eq(request.method, 'POST', 'direct method uppercase');
	eq(request.url, 'http://127.0.0.1:8972/api/light?mode=fast&on=true&tag=a&tag=B', 'direct url');
	eq(request.headers, { 'x-token': 'tk', 'content-type': 'application/json' }, 'direct headers');
	eq(request.body, JSON.stringify({ state: 'true', count: 3 }), 'direct body');
});

test('buildRequest direct: GET defaults and null body', async () => {
	const endpoint = { id: 'e', baseUrl: 'http://svc:9000', via: 'direct' };
	const request = httpAdapter.buildRequest({ params: { endpoint: 'e', path: 'health' } }, endpoint, {});
	eq(request.method, 'GET', 'default method');
	eq(request.url, 'http://svc:9000/health', 'default path normalised');
	eq(request.body, null, 'GET body null');
	eq(request.headers, {}, 'GET headers empty');
});

test('buildRequest direct: string body is rendered but not JSON-wrapped', async () => {
	const endpoint = { id: 'e', baseUrl: 'http://svc', via: 'direct' };
	const action = {
		params: {
			endpoint: 'e', method: 'POST', path: '/x',
			headers: { 'content-type': 'text/plain' },
			body: 'hello {{name}}',
		},
	};
	const request = httpAdapter.buildRequest(action, endpoint, { name: 'world' });
	eq(request.body, 'hello world', 'string body rendered');
	eq(request.headers, { 'content-type': 'text/plain' }, 'string body keeps header');
});

test('buildRequest proxy: envelope, encoded endpoint id and auth header', async () => {
	const endpoint = { id: 'a/b', name: 'Odd', baseUrl: 'http://upstream', via: 'proxy' };
	const action = {
		params: {
			endpoint: 'a/b', method: 'PUT', path: '/x/{{id}}',
			query: { q: '{{q}}' },
			headers: { 'x-h': '{{h}}' },
			body: '{"a":"{{v}}"}',
		},
	};
	const request = httpAdapter.buildRequest(action, endpoint, { id: 'one', q: 'two', h: 'three', v: 'four' }, { origin: 'http://localhost:8123/', token: 'tok' });
	eq(request.via, 'proxy', 'proxy via');
	eq(request.url, 'http://localhost:8123/api/proxy/a%2Fb', 'proxy url encoded id');
	eq(request.method, 'POST', 'proxy method POST');
	eq(request.headers, { 'content-type': 'application/json', authorization: 'Bearer tok' }, 'proxy headers');
	const envelope = JSON.parse(request.body);
	eq(envelope, {
		method: 'PUT',
		path: '/x/one',
		query: { q: 'two' },
		headers: { 'x-h': 'three' },
		body: '{"a":"four"}',
	}, 'proxy envelope');
});

test('buildRequest proxy: object body stays an object in the envelope', async () => {
	const endpoint = { id: 'p1', via: 'proxy', baseUrl: 'http://upstream' };
	const action = {
		params: { endpoint: 'p1', method: 'POST', path: '/x', headers: { 'x-h': '{{h}}' }, body: { value: '{{v}}', n: 2 } },
	};
	const request = httpAdapter.buildRequest(action, endpoint, { h: 'a', v: 'b' }, { origin: 'http://localhost:8123' });
	const envelope = JSON.parse(request.body);
	eq(envelope.headers, { 'x-h': 'a', 'content-type': 'application/json' }, 'object body adds content-type');
	eq(envelope.body, { value: 'b', n: 2 }, 'object body rendered');
	eq(envelope.query, {}, 'no query');
	ok(!request.headers.authorization, 'no auth without token');
});

test('buildRequest: missing baseUrl on direct throws, proxy does not need one', async () => {
	const direct = { id: 'd', via: 'direct' };
	let threw = false;
	try {
		httpAdapter.buildRequest({ params: { endpoint: 'd', path: '/' } }, direct, {});
	} catch (err) {
		threw = true;
		includes(err.message, 'baseUrl', 'missing baseUrl error');
	}
	ok(threw, 'direct missing baseUrl throws');
	const proxied = httpAdapter.buildRequest({ params: { endpoint: 'p', path: '/' } }, { id: 'p', via: 'proxy' }, {}, { origin: 'http://localhost:1' });
	eq(proxied.url, 'http://localhost:1/api/proxy/p', 'proxy without baseUrl ok');
});

// --- httpAdapter.run through the registry -------------------------------------

test('http run direct: fetch receives built request and parses JSON response', async () => {
	const fetch = makeFetch(() => jsonResponse(200, { ok: true, value: 42 }));
	const endpoint = { id: 'svc', name: 'Svc', baseUrl: 'http://127.0.0.1:9000', via: 'direct' };
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const flashed = [];
	const toasts = [];
	const ctx = {
		endpoints: [endpoint],
		fetch,
		vars: { what: 'state' },
		settings: { lock: false },
		tile: { id: 'tile-http', label: 'HTTP' },
		flash: (tileId, okFlag) => flashed.push([tileId, okFlag]),
		toast: (msg, level) => toasts.push([msg, level]),
	};
	const action = {
		adapter: 'http', type: 'request',
		params: {
			endpoint: 'svc', method: 'GET', path: '/api/{{what}}',
			query: { on: '{{value}}' }, expect: { status: [200] },
		},
	};
	// value is intentionally absent: missing template variables render as ''
	const result = await registry.run(action, { ...ctx, vars: { what: 'state' } });
	ok(result.ok, 'http direct ok');
	eq(result.status, 200, 'http direct status');
	eq(result.data, { ok: true, value: 42 }, 'http direct data');
	eq(fetch.calls.length, 1, 'http direct fetch once');
	eq(fetch.calls[0].url, 'http://127.0.0.1:9000/api/state?on=', 'http direct url');
	eq(fetch.calls[0].init.method, 'GET', 'http direct method');
	eq(flashed, [['tile-http', true]], 'http direct flash ok');
	eq(toasts, [], 'http direct no toast');
});

test('http run direct: POST body object is sent as JSON', async () => {
	const fetch = makeFetch(() => jsonResponse(200, { done: true }));
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const endpoint = { id: 'svc', baseUrl: 'http://svc', via: 'direct' };
	const result = await registry.run({
		adapter: 'http', type: 'request',
		params: { endpoint: 'svc', method: 'POST', path: '/go', body: { n: '{{n}}' }, headers: { 'x-a': 'b' } },
	}, {
		endpoints: [endpoint], fetch, vars: { n: 5 }, settings: { lock: false }, tile: { id: 't', label: 'T' },
		flash: () => {}, toast: () => {},
	});
	ok(result.ok, 'http POST ok');
	eq(fetch.calls[0].init.method, 'POST', 'POST method');
	eq(fetch.calls[0].init.headers, { 'x-a': 'b', 'content-type': 'application/json' }, 'POST headers');
	eq(fetch.calls[0].init.body, '{"n":"5"}', 'POST body');
});

test('http run direct: non-expected status returns error result with short message', async () => {
	const fetch = makeFetch(() => jsonResponse(500, { error: 'boom' }, 'Internal Server Error'));
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const flashed = [];
	const toasts = [];
	const endpoint = { id: 'svc', baseUrl: 'http://svc', via: 'direct' };
	const result = await registry.run({
		adapter: 'http', type: 'request',
		params: { endpoint: 'svc', path: '/fail' },
	}, {
		endpoints: [endpoint], fetch, settings: { lock: false }, tile: { id: 't', label: 'T' },
		flash: (tileId, okFlag) => flashed.push([tileId, okFlag]),
		toast: (msg, level) => toasts.push([msg, level]),
	});
	eq(result.ok, false, '500 ok false');
	eq(result.status, 500, '500 status');
	eq(result.expected, '2xx', '500 expected');
	eq(result.data, { error: 'boom' }, '500 body parsed');
	includes(result.error, 'HTTP 500', '500 error');
	eq(flashed, [['t', false]], '500 flash false');
	eq(toasts[0][1], 'error', '500 toast level');
	includes(toasts[0][0], '500', '500 toast message');
});

test('http run: custom expect.status accepts listed status and rejects others', async () => {
	const endpoint = { id: 'svc', baseUrl: 'http://svc', via: 'direct' };
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const fetch201 = makeFetch(() => jsonResponse(202, { created: true }));
	const okResult = await registry.run({
		adapter: 'http', type: 'request',
		params: { endpoint: 'svc', method: 'POST', path: '/c', expect: { status: [201, 202] } },
	}, { endpoints: [endpoint], fetch: fetch201, settings: { lock: false }, flash: () => {}, toast: () => {} });
	ok(okResult.ok, 'expected 202 accepted');
	eq(okResult.status, 202, 'expected 202 status');

	const fetch200 = makeFetch(() => jsonResponse(200, { ok: true }));
	const bad = await registry.run({
		adapter: 'http', type: 'request',
		params: { endpoint: 'svc', path: '/c', expect: { status: [201] } },
	}, { endpoints: [endpoint], fetch: fetch200, settings: { lock: false }, flash: () => {}, toast: () => {} });
	eq(bad.ok, false, 'unexpected 200 rejected');
	includes(bad.error, 'expected 201', 'unexpected 200 message');
});

test('http run proxy: posts envelope to /api/proxy and reads upstream response', async () => {
	const fetch = makeFetch(() => ({ status: 204, statusText: 'No Content', headers: { get: () => null }, text: async () => '' }));
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const endpoint = { id: 'shockbox', name: 'ShockBox', baseUrl: 'http://127.0.0.1:8972', via: 'proxy' };
	const result = await registry.run({
		adapter: 'http', type: 'request',
		params: { endpoint: 'shockbox', method: 'POST', path: '/api/shock', query: { level: '{{level}}' }, body: { ms: 500 } },
	}, {
		endpoints: [endpoint], fetch, vars: { level: 2 }, origin: 'http://localhost:8123',
		settings: { lock: false, token: 'secret-token' }, tile: { id: 't', label: 'T' },
		flash: () => {}, toast: () => {},
	});
	ok(result.ok, 'proxy ok');
	eq(result.status, 204, 'proxy status');
	eq(result.data, null, 'proxy empty body');
	eq(fetch.calls.length, 1, 'proxy fetch once');
	eq(fetch.calls[0].url, 'http://localhost:8123/api/proxy/shockbox', 'proxy url');
	eq(fetch.calls[0].init.method, 'POST', 'proxy outer method');
	eq(fetch.calls[0].init.headers, { 'content-type': 'application/json', authorization: 'Bearer secret-token' }, 'proxy outer headers');
	const envelope = JSON.parse(fetch.calls[0].init.body);
	eq(envelope, {
		method: 'POST', path: '/api/shock', query: { level: '2' }, headers: { 'content-type': 'application/json' }, body: { ms: 500 },
	}, 'proxy envelope body');
});

test('http run: fetch failure and unknown endpoint are error results', async () => {
	const registry = new ActionRegistry();
	registry.registerAdapter(httpAdapter);
	const endpoint = { id: 'svc', baseUrl: 'http://svc', via: 'direct' };
	const failing = makeFetch(() => { throw new Error('ECONNREFUSED'); });
	const toasts = [];
	const result = await registry.run({ adapter: 'http', type: 'request', params: { endpoint: 'svc', path: '/' } }, {
		endpoints: [endpoint], fetch: failing, settings: { lock: false }, flash: () => {},
		toast: (msg, level) => toasts.push([msg, level]),
	});
	eq(result.ok, false, 'fetch failure ok false');
	includes(result.error, 'ECONNREFUSED', 'fetch failure error');
	eq(toasts[0][1], 'error', 'fetch failure toast');

	const unknown = await registry.run({ adapter: 'http', type: 'request', params: { endpoint: 'nope', path: '/' } }, {
		endpoints: [endpoint], fetch: failing, settings: { lock: false }, flash: () => {}, toast: () => {},
	});
	eq(unknown.ok, false, 'unknown endpoint ok false');
	includes(unknown.error, 'Unknown HTTP endpoint', 'unknown endpoint error');
});

// --- resolveJsonPath ----------------------------------------------------------

test('resolveJsonPath: $.a.b, array indexes and quoted keys', async () => {
	const data = { state: { on: true, level: 3 }, items: [{ name: 'a', on: false }, { name: 'b', on: true }] };
	eq(resolveJsonPath(data, '$'), data, 'root $');
	eq(resolveJsonPath(data, ''), data, 'empty path root');
	eq(resolveJsonPath(data, '$.state.on'), true, 'nested');
	eq(resolveJsonPath(data, '$.state.level'), 3, 'number');
	eq(resolveJsonPath(data, '$.items[0].name'), 'a', 'array index');
	eq(resolveJsonPath(data, '$.items[1].on'), true, 'array index bool');
	eq(resolveJsonPath(data, '$["state"]["on"]'), true, 'double quoted key');
	eq(resolveJsonPath(data, "$['state']['level']"), 3, 'single quoted key');
	eq(resolveJsonPath(data, '$.state.missing'), undefined, 'missing leaf');
	eq(resolveJsonPath(data, '$.missing.on'), undefined, 'missing branch');
	eq(resolveJsonPath(data, '$.items[9].on'), undefined, 'missing index');
	eq(resolveJsonPath(data, 'state.on'), undefined, 'no leading $');
	eq(resolveJsonPath(data, '$.items['), undefined, 'malformed bracket');
	eq(resolveJsonPath(data, '$.items[abc]'), undefined, 'non numeric index');
	eq(resolveJsonPath(null, '$.a'), undefined, 'null root');
});

// --- FeedbackHub: OBS ---------------------------------------------------------

test('FeedbackHub OBS: ref-counted binding reads state once, delivers cached value, refresh updates', async () => {
	let program = { sceneName: 'Main', sceneUuid: 'su-main' };
	let reads = 0;
	const hub = new FeedbackHub({
		state: {
			getProgram () { reads += 1; return program; },
		},
	});
	const binding = { adapter: 'obs', type: 'scene.isProgram', params: { sceneUuid: 'su-main' } };
	const a = [];
	const b = [];
	const offA = hub.subscribe(binding, (value) => a.push(value));
	await flush();
	eq(reads, 1, 'first subscribe reads state');
	eq(a, [true], 'first subscriber value');
	const offB = hub.subscribe(binding, (value) => b.push(value));
	eq(reads, 1, 'second subscriber reuses entry without a new read');
	eq(b, [true], 'second subscriber gets cached value immediately');

	program = { sceneName: 'Other', sceneUuid: 'su-other' };
	await hub.refresh();
	eq(reads, 2, 'refresh reads shared binding once');
	eq(a, [true, false], 'first subscriber updated');
	eq(b, [true, false], 'second subscriber updated');

	program = { sceneName: 'Main', sceneUuid: 'su-main' };
	await hub.refresh();
	eq(a, [true, false, true], 'first subscriber updated again');
	offA();
	program = { sceneName: 'Other', sceneUuid: 'su-other' };
	await hub.refresh();
	eq(reads, 4, 'refresh still reads once for the remaining subscriber');
	eq(a, [true, false, true], 'unsubscribed callback stops receiving');
	eq(b, [true, false, true, false], 'remaining callback still receives');
	offB();
	eq(hub.entries.size, 0, 'last unsubscribe removes the binding entry');
	await hub.refresh();
	eq(reads, 4, 'no read after the last unsubscribe');
});

test('FeedbackHub OBS: state getter function form and output feedback', async () => {
	const hub = new FeedbackHub({
		state: () => ({
			getOutput (kind) {
				if (kind === 'stream') return { active: true };
				if (kind === 'record') return { active: true, paused: true };
				return { active: false };
			},
		}),
	});
	const stream = [];
	const paused = [];
	hub.subscribe({ adapter: 'obs', type: 'stream.active', params: {} }, (value) => stream.push(value));
	hub.subscribe({ adapter: 'obs', type: 'record.paused', params: {} }, (value) => paused.push(value));
	await flush();
	eq(stream, [true], 'stream active from state');
	eq(paused, [true], 'record paused from state');
});

test('FeedbackHub OBS: falls back to wrc.call when state is absent', async () => {
	const calls = [];
	const wrc = {
		async call (requestType, requestData) {
			calls.push({ requestType, requestData });
			if (requestType === 'GetStreamStatus') return { outputActive: true };
			if (requestType === 'GetInputMute') return { inputMuted: false };
			if (requestType === 'GetInputVolume') return { inputVolumeDb: -6, inputVolumeMul: 0.5 };
			return {};
		},
	};
	const hub = new FeedbackHub({ wrc });
	const stream = [];
	const mute = [];
	const volume = [];
	hub.subscribe({ adapter: 'obs', type: 'stream.active', params: {} }, (value) => stream.push(value));
	hub.subscribe({ adapter: 'obs', type: 'input.muted', params: { inputName: 'Mic' } }, (value) => mute.push(value));
	hub.subscribe({ adapter: 'obs', type: 'input.volume', params: { inputName: 'Mic', unit: 'db' } }, (value) => volume.push(value));
	await flush();
	eq(stream, [true], 'stream fallback');
	eq(mute, [false], 'mute fallback');
	eq(volume, [-6], 'volume fallback db');
	eq(calls.map((call) => call.requestType).sort(), ['GetInputMute', 'GetInputVolume', 'GetStreamStatus'], 'fallback requests');
	eq(calls.find((call) => call.requestType === 'GetInputMute').requestData, { inputName: 'Mic' }, 'mute request data');
});

test('FeedbackHub OBS: polling everyMs stops on last unsubscribe and emits only on change', async () => {
	const clock = createClock();
	let enabled = false;
	let reads = 0;
	const hub = new FeedbackHub({
		state: { getStudio () { reads += 1; return { enabled }; } },
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const binding = { adapter: 'obs', type: 'studio.enabled', params: { everyMs: 100 } };
	const a = [];
	const b = [];
	const offA = hub.subscribe(binding, (value) => a.push(value));
	await flush();
	eq(reads, 1, 'initial read');
	eq(a, [false], 'initial studio value');
	const offB = hub.subscribe(binding, (value) => b.push(value));
	eq(reads, 1, 'second subscriber no extra read');
	eq(b, [false], 'second subscriber cached value');
	eq(clock.pending(), 1, 'one poll timer shared');

	await clock.advance(100);
	eq(reads, 2, 'polled once');
	eq(a, [false], 'unchanged value does not emit');
	eq(b, [false], 'unchanged value does not emit b');
	eq(clock.pending(), 1, 'next poll scheduled');

	enabled = true;
	await clock.advance(100);
	eq(reads, 3, 'polled again');
	eq(a, [false, true], 'changed value emitted');
	eq(b, [false, true], 'changed value emitted b');

	offA();
	await clock.advance(100);
	eq(reads, 4, 'still polling for remaining subscriber');
	offB();
	eq(clock.pending(), 0, 'timer cleared when last subscriber leaves');
	await clock.advance(500);
	eq(reads, 4, 'no polling after last unsubscribe');
});

// --- FeedbackHub: HTTP poll ---------------------------------------------------

test('FeedbackHub HTTP: shared poller per endpoint+path, jsonPath per binding, ref-counted unsubscribe', async () => {
	const clock = createClock();
	const responses = [
		{ state: { on: true, level: 3 } },
		{ state: { on: false, level: 3 } },
		{ state: { on: false, level: 4 } },
		{ state: { on: true, level: 4 } },
	];
	const fetch = makeFetch(() => jsonResponse(200, responses[Math.min(fetch.calls.length - 1, responses.length - 1)]));
	const endpoint = { id: 'svc', name: 'Svc', baseUrl: 'http://127.0.0.1:9000', via: 'direct' };
	const hub = new FeedbackHub({
		fetch,
		endpoints: [endpoint],
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const onValues = [];
	const levelValues = [];

	const offOn = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.on', everyMs: 500 },
	}, (value) => onValues.push(value));
	eq(fetch.calls.length, 1, 'first subscribe polls immediately');
	const offLevel = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.level', everyMs: 500 },
	}, (value) => levelValues.push(value));
	eq(fetch.calls.length, 1, 'second binding on same endpoint+path shares the in-flight fetch');
	await flush();
	eq(fetch.calls[0].url, 'http://127.0.0.1:9000/state', 'poller URL');
	eq(fetch.calls[0].init.method, 'GET', 'poller method');
	eq(onValues, [true], 'jsonPath on');
	eq(levelValues, [3], 'jsonPath level');
	eq(clock.pending(), 1, 'one shared poll timer');

	await clock.advance(500);
	eq(fetch.calls.length, 2, 'second poll');
	eq(onValues, [true, false], 'on changed');
	eq(levelValues, [3], 'level unchanged not re-emitted');

	offOn();
	await clock.advance(500);
	eq(fetch.calls.length, 3, 'poller continues for level binding');
	eq(levelValues, [3, 4], 'level updated');

	offLevel();
	eq(clock.pending(), 0, 'poller timer cleared on last unsubscribe');
	await clock.advance(1000);
	eq(fetch.calls.length, 3, 'no fetch after last unsubscribe');

	const offAgain = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.on', everyMs: 500 },
	}, (value) => onValues.push(value));
	eq(fetch.calls.length, 4, 'new subscriber starts a fresh poller');
	await flush();
	eq(onValues, [true, false, true], 'fresh poller emits initial value');
	offAgain();
	eq(clock.pending(), 0, 'cleanup after fresh poller unsubscribed');
});

test('FeedbackHub HTTP: proxy endpoint polls through /api/proxy with auth header', async () => {
	const clock = createClock();
	const fetch = makeFetch(() => jsonResponse(200, { state: { ok: 1 } }));
	const hub = new FeedbackHub({
		fetch,
		endpoints: [{ id: 'shockbox', name: 'ShockBox', baseUrl: 'http://127.0.0.1:8972', via: 'proxy' }],
		origin: 'http://localhost:8123',
		token: 'periscope-token',
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const values = [];
	const off = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'shockbox', path: '/health', jsonPath: '$.state.ok', everyMs: 1000 },
	}, (value) => values.push(value));
	await flush();
	eq(fetch.calls.length, 1, 'proxy poll fetch');
	eq(fetch.calls[0].url, 'http://localhost:8123/api/proxy/shockbox', 'proxy poll url');
	eq(fetch.calls[0].init.method, 'POST', 'proxy poll outer method');
	eq(fetch.calls[0].init.headers.authorization, 'Bearer periscope-token', 'proxy poll auth');
	const envelope = JSON.parse(fetch.calls[0].init.body);
	eq(envelope.path, '/health', 'proxy poll envelope path');
	eq(envelope.method, 'GET', 'proxy poll envelope method');
	eq(values, [1], 'proxy poll value');
	off();
	eq(clock.pending(), 0, 'proxy poll stopped');
});

test('FeedbackHub HTTP: failed poll keeps polling and recovers', async () => {
	const clock = createClock();
	const fetch = makeFetch((url, init, count) => {
		if (count === 1) throw new Error('offline');
		return jsonResponse(200, { state: { on: true } });
	});
	const hub = new FeedbackHub({
		fetch,
		endpoints: [{ id: 'svc', baseUrl: 'http://svc', via: 'direct' }],
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const values = [];
	const off = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.on', everyMs: 250 },
	}, (value) => values.push(value));
	await flush();
	eq(fetch.calls.length, 1, 'first failed fetch');
	eq(values, [], 'no value from failed poll');
	eq(clock.pending(), 1, 'retry scheduled after failure');
	await clock.advance(250);
	eq(fetch.calls.length, 2, 'retried');
	eq(values, [true], 'recovered value emitted');
	off();
	eq(clock.pending(), 0, 'timer cleaned up');
});

test('FeedbackHub HTTP: new subscriber to an already-polled binding gets cached value', async () => {
	const clock = createClock();
	const fetch = makeFetch(() => jsonResponse(200, { state: { on: true } }));
	const hub = new FeedbackHub({
		fetch,
		endpoints: [{ id: 'svc', baseUrl: 'http://svc', via: 'direct' }],
		now: clock.now,
		setTimeout: clock.setTimeout,
		clearTimeout: clock.clearTimeout,
	});
	const first = [];
	const offFirst = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.on', everyMs: 500 },
	}, (value) => first.push(value));
	await flush();
	eq(first, [true], 'first gets value');
	const second = [];
	const offSecond = hub.subscribe({
		adapter: 'http', type: 'poll',
		params: { endpoint: 'svc', path: '/state', jsonPath: '$.state.on', everyMs: 500 },
	}, (value) => second.push(value));
	eq(second, [true], 'second gets cached value without a fetch');
	eq(fetch.calls.length, 1, 'no extra fetch');
	offFirst();
	offSecond();
});

test('FeedbackHub: invalid bindings throw and unsubscribe is idempotent', async () => {
	const hub = new FeedbackHub({ state: {} });
	let threw = 0;
	for (const binding of [
		null,
		{ adapter: 'obs', type: '' },
		{ adapter: 'ghost', type: 'x' },
		{ adapter: 'http', type: 'poll', params: {} },
		{ adapter: 'http', type: 'other', params: { endpoint: 'e' } },
	]) {
		try {
			hub.subscribe(binding, () => {});
		} catch {
			threw += 1;
		}
	}
	eq(threw, 5, 'invalid bindings throw');

	const off = hub.subscribe({ adapter: 'obs', type: 'studio.enabled', params: {} }, () => {});
	off();
	off();
	eq(hub.entries.size, 0, 'entry removed');
});

// --- runner -------------------------------------------------------------------

let passed = 0;
let failures = 0;

for (const { name, fn } of tests) {
	try {
		await fn();
		passed += 1;
		console.log(`ok ${name}`);
	} catch (err) {
		failures += 1;
		console.error(`FAIL ${name}: ${err && err.stack ? err.stack : err}`);
	}
}

if (failures) {
	console.error(`${failures} check(s) failed, ${passed} passed`);
	process.exit(1);
}

console.log(`http: ${passed} checks passed`);
