/**
 * HTTP adapter for the CtrlBox action registry.
 *
 * Action descriptor:
 *	{
 *		adapter: 'http',
 *		type: 'request',
 *		params: {
 *			endpoint: '<id>',                 // id from ctx.endpoints / ctx.settings.endpoints
 *			method?: 'GET'|'POST'|'PUT'|'PATCH'|'DELETE', // default GET
 *			path: '/...',                     // default '/'
 *			query?: { key: value },           // optional; path '?a=b' is merged in
 *			headers?: { key: value },
 *			body?: string | object,
 *			expect?: { status: [200, 204] }   // default 2xx
 *		}
 *	}
 *
 * Endpoint: { id, name?, baseUrl, via: 'direct'|'proxy', healthPath?, pollMs? }
 *
 * `{{var}}` placeholders in path, query values, header values and body are
 * rendered from ctx.vars plus builtins: now, requestId, tileId, tileLabel
 * (settings.vars supplies base values). Missing variables render as ''.
 *
 * DIRECT: fetch(baseUrl + path + query, { method, headers, body }).
 * PROXY:  POST `${origin}/api/proxy/${encodeURIComponent(endpoint.id)}` with
 *         JSON envelope { method, path, query, headers, body }; the CtrlBox
 *         server returns the upstream status, body and content-type verbatim.
 */

export const id = 'http';
export const label = 'HTTP';

const POLL_FEEDBACK = {
	type: 'poll',
	label: 'Poll endpoint value',
	params: [
		{ name: 'endpoint', type: 'string', label: 'Endpoint ID', required: true },
		{ name: 'path', type: 'string', label: 'Path', default: '/' },
		{ name: 'jsonPath', type: 'string', label: 'JSON path', default: '$', help: 'e.g. $.state.on' },
		{ name: 'everyMs', type: 'number', label: 'Poll interval (ms)', default: 1000 },
	],
};

const REQUEST_PARAMS = [
	{ name: 'endpoint', type: 'string', label: 'Endpoint ID', required: true, help: 'id from settings.endpoints' },
	{
		name: 'method',
		type: 'select',
		label: 'Method',
		default: 'GET',
		options: [
			{ value: 'GET', label: 'GET' },
			{ value: 'POST', label: 'POST' },
			{ value: 'PUT', label: 'PUT' },
			{ value: 'PATCH', label: 'PATCH' },
			{ value: 'DELETE', label: 'DELETE' },
		],
	},
	{ name: 'path', type: 'string', label: 'Path', default: '/' },
	{ name: 'query', type: 'json', label: 'Query (JSON object)' },
	{ name: 'headers', type: 'json', label: 'Headers (JSON object)' },
	{ name: 'body', type: 'json', label: 'Body' },
	{ name: 'expect', type: 'json', label: 'Expect (JSON, e.g. {"status":[200,204]})' },
];

export const actions = [
	{
		type: 'request',
		label: 'HTTP request',
		confirm: 'none',
		params: REQUEST_PARAMS,
		feedback: [POLL_FEEDBACK],
	},
];

export const feedback = [POLL_FEEDBACK];

/**
 * Substitute `{{var}}` placeholders. Non-string input is returned unchanged.
 */
export function renderTemplate (str, vars = {}) {
	if (typeof str !== 'string')
		return str;
	const values = vars || {};
	return str.replace(/\{\{\s*([A-Za-z0-9_.$-]+)\s*\}\}/g, (match, name) => {
		if (!Object.prototype.hasOwnProperty.call(values, name))
			return '';
		const value = values[name];
		if (value === undefined || value === null)
			return '';
		return String(value);
	});
}

function renderValue (value, vars) {
	if (typeof value === 'string')
		return renderTemplate(value, vars);
	if (Array.isArray(value))
		return value.map((item) => renderValue(item, vars));
	if (value && typeof value === 'object') {
		const out = {};
		for (const [key, item] of Object.entries(value))
			out[key] = renderValue(item, vars);
		return out;
	}
	return value;
}

function entriesOf (object) {
	if (!object || typeof object !== 'object' || Array.isArray(object))
		return [];
	const entries = [];
	for (const [key, raw] of Object.entries(object)) {
		if (raw === undefined || raw === null)
			continue;
		if (Array.isArray(raw)) {
			for (const item of raw) {
				if (item !== undefined && item !== null)
					entries.push([key, String(item)]);
			}
		} else if (typeof raw === 'object') {
			entries.push([key, JSON.stringify(raw)]);
		} else {
			entries.push([key, String(raw)]);
		}
	}
	return entries;
}

function normalizeQuery (query) {
	const out = {};
	for (const [key, value] of entriesOf(query)) {
		if (Object.prototype.hasOwnProperty.call(out, key)) {
			const prior = out[key];
			out[key] = Array.isArray(prior) ? [...prior, value] : [prior, value];
		} else {
			out[key] = value;
		}
	}
	return out;
}

function parseQueryString (text) {
	const out = {};
	for (const part of String(text).split('&')) {
		if (!part)
			continue;
		const index = part.indexOf('=');
		const rawKey = index >= 0 ? part.slice(0, index) : part;
		const rawValue = index >= 0 ? part.slice(index + 1) : '';
		const key = safeDecode(rawKey);
		const value = safeDecode(rawValue);
		if (Object.prototype.hasOwnProperty.call(out, key)) {
			const prior = out[key];
			out[key] = Array.isArray(prior) ? [...prior, value] : [prior, value];
		} else {
			out[key] = value;
		}
	}
	return out;
}

function safeDecode (text) {
	try { return decodeURIComponent(String(text).replace(/\+/g, ' ')); } catch { return String(text); }
}

function queryString (query) {
	const parts = [];
	for (const [key, value] of entriesOf(query))
		parts.push(`${encodeURIComponent(key)}=${encodeURIComponent(value)}`);
	return parts.join('&');
}

function hasHeader (headers, name) {
	const lower = name.toLowerCase();
	return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function splitPathAndQuery (rawPath, vars) {
	let path = renderTemplate(String(rawPath || '/'), vars);
	let query = {};
	const index = path.indexOf('?');
	if (index >= 0) {
		query = parseQueryString(path.slice(index + 1));
		path = path.slice(0, index);
	}
	if (!path.startsWith('/'))
		path = `/${path}`;
	return { path, query };
}

/**
 * Resolve an endpoint by id from an array, Map, or id-keyed object.
 */
export function resolveEndpoint (endpoints, endpointId) {
	if (!endpoints || !endpointId)
		return null;
	if (Array.isArray(endpoints)) {
		const found = endpoints.find((entry) => entry && entry.id === endpointId);
		return found || null;
	}
	if (endpoints instanceof Map)
		return endpoints.get(endpointId) || null;
	if (typeof endpoints === 'object') {
		const direct = endpoints[endpointId];
		if (direct && typeof direct === 'object')
			return direct.id ? direct : { ...direct, id: endpointId };
		if (Array.isArray(endpoints.endpoints))
			return resolveEndpoint(endpoints.endpoints, endpointId);
	}
	return null;
}

/**
 * Build the outgoing request description for a direct or proxied endpoint.
 *
 *	buildRequest(action, endpoint, vars, options?)
 *
 * options: { origin?, token? }
 * Returns { via, endpointId, url, method, headers, body }.
 */
export function buildRequest (action, endpoint, vars = {}, options = {}) {
	if (!endpoint || typeof endpoint !== 'object' || !endpoint.id)
		throw new Error('HTTP endpoint is not configured');
	const params = (action && action.params) || {};
	const method = String(params.method || 'GET').toUpperCase();
	const split = splitPathAndQuery(params.path !== undefined ? params.path : '/', vars);
	const pathQuery = normalizeQuery(split.query);
	const paramQuery = normalizeQuery(renderValue(params.query, vars));
	const query = { ...pathQuery, ...paramQuery };
	const headers = renderValue(params.headers, vars) || {};
	const via = endpoint.via === 'proxy' ? 'proxy' : 'direct';

	let body;
	if (params.body !== undefined && params.body !== null) {
		if (typeof params.body === 'string') {
			body = renderTemplate(params.body, vars);
		} else {
			body = renderValue(params.body, vars);
			if (!hasHeader(headers, 'content-type'))
				headers['content-type'] = 'application/json';
		}
	}

	if (via === 'proxy') {
		const origin = options.origin || (typeof globalThis !== 'undefined' && globalThis.location && globalThis.location.origin) || 'http://localhost';
		const url = `${String(origin).replace(/\/+$/, '')}/api/proxy/${encodeURIComponent(endpoint.id)}`;
		const envelope = { method, path: split.path, query, headers, body: body === undefined ? null : body };
		const requestHeaders = { 'content-type': 'application/json' };
		if (options.token)
			requestHeaders.authorization = `Bearer ${options.token}`;
		return {
			via,
			endpointId: endpoint.id,
			url,
			method: 'POST',
			headers: requestHeaders,
			body: JSON.stringify(envelope),
		};
	}

	const baseUrl = String(endpoint.baseUrl || '').replace(/\/+$/, '');
	if (!baseUrl)
		throw new Error(`HTTP endpoint ${endpoint.id} has no baseUrl`);
	const qs = queryString(query);
	const url = `${baseUrl}${split.path}${qs ? `?${qs}` : ''}`;
	let bodyText = null;
	if (body !== undefined) {
		bodyText = typeof body === 'string' ? body : JSON.stringify(body);
	}
	return {
		via,
		endpointId: endpoint.id,
		url,
		method,
		headers,
		body: (method === 'GET' || method === 'HEAD') ? null : bodyText,
	};
}

function varsFor (ctx) {
	const settings = (ctx && ctx.settings) || {};
	const now = ctx && typeof ctx.now === 'function' ? ctx.now() : Date.now();
	const tile = (ctx && ctx.tile) || {};
	const vars = {
		...(settings.vars || {}),
		...((ctx && ctx.vars) || {}),
		now,
	};
	if (ctx && ctx.requestId !== undefined)
		vars.requestId = ctx.requestId;
	if (tile.id !== undefined)
		vars.tileId = tile.id;
	if (tile.label !== undefined)
		vars.tileLabel = tile.label;
	return vars;
}

function parseResponseBody (text, contentType) {
	if (text === undefined || text === null || text === '')
		return null;
	const trimmed = String(text).trim();
	const type = String(contentType || '').toLowerCase();
	const looksJson = type.includes('json') || trimmed.startsWith('{') || trimmed.startsWith('[');
	if (looksJson) {
		try { return JSON.parse(trimmed); } catch { /* fall through to text */ }
	}
	return text;
}

function expectedStatuses (expect) {
	if (!expect)
		return null;
	if (Array.isArray(expect))
		return expect.map(Number);
	if (Array.isArray(expect.status))
		return expect.status.map(Number);
	return null;
}

export async function run (action, ctx = {}) {
	const params = (action && action.params) || {};
	const endpoints = (ctx && ctx.endpoints) ?? (ctx && ctx.settings && ctx.settings.endpoints);
	const endpoint = resolveEndpoint(endpoints, params.endpoint);
	if (!endpoint)
		return { ok: false, error: `Unknown HTTP endpoint: ${params.endpoint}` };

	let request;
	try {
		request = buildRequest(action, endpoint, varsFor(ctx), {
			origin: (ctx && ctx.origin) ?? (ctx && ctx.settings && ctx.settings.origin),
			token: (ctx && ctx.settings && ctx.settings.token) ?? (ctx && ctx.token),
		});
	} catch (err) {
		return { ok: false, error: err && err.message ? err.message : String(err) };
	}

	const fetchFn = (ctx && ctx.fetch) || (typeof fetch === 'function' ? fetch : null);
	if (typeof fetchFn !== 'function')
		return { ok: false, error: 'fetch is not available' };

	const init = { method: request.method, headers: request.headers };
	if (request.body !== null && request.body !== undefined && request.method !== 'GET' && request.method !== 'HEAD')
		init.body = request.body;

	let response;
	try {
		response = await fetchFn(request.url, init);
	} catch (err) {
		return { ok: false, error: `HTTP request failed: ${err && err.message ? err.message : String(err)}` };
	}

	const status = Number(response && response.status) || 0;
	let text = '';
	try {
		if (response && typeof response.text === 'function')
			text = await response.text();
		else if (response && typeof response.body === 'string')
			text = response.body;
	} catch { /* keep empty text */ }

	const contentType = response && response.headers && typeof response.headers.get === 'function'
		? response.headers.get('content-type')
		: (response && response.headers ? response.headers['content-type'] : '');
	const data = parseResponseBody(text, contentType);
	const expected = expectedStatuses(params.expect);
	const okStatus = expected
		? expected.includes(status)
		: (status >= 200 && status < 300);

	if (!okStatus) {
		const wanted = expected ? expected.join('/') : '2xx';
		const statusText = response && response.statusText ? ` ${response.statusText}` : '';
		return {
			ok: false,
			status,
			expected: expected || '2xx',
			data,
			error: `HTTP ${status}${statusText} (expected ${wanted})`,
		};
	}

	return { ok: true, status, data };
}

export default { id, label, actions, feedback, run, buildRequest, renderTemplate, resolveEndpoint };
