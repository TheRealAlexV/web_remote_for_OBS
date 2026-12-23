#!/usr/bin/env node
/**
 * CtrlBox local server: static file host + allowlisted API proxy.
 *
 * Zero dependencies; Node built-ins only (Node 24).
 *
 * Usage:
 *   node server/ctrlbox-server.mjs [--port 8123] [--root DIR] [--config FILE]
 *                                  [--lan] [--token TOKEN]
 */
import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const SERVER_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(SERVER_DIR, '..');

const DEFAULT_PORT = 8123;
const MAX_REQUEST_BYTES = 1024 * 1024;      // proxy envelope size cap
const MAX_UPSTREAM_BYTES = 8 * 1024 * 1024; // upstream response cap
const UPSTREAM_TIMEOUT_MS = 15000;
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const HOP_BY_HOP = new Set([
	'connection', 'keep-alive', 'proxy-authenticate', 'proxy-authorization',
	'te', 'trailer', 'transfer-encoding', 'upgrade', 'content-length', 'host',
]);
// Client-supplied credentials for CtrlBox itself are never forwarded upstream.
const STRIPPED_CLIENT_HEADERS = new Set(['authorization', 'x-ctrlbox-token']);

const MIME = {
	'.html': 'text/html; charset=utf-8',
	'.htm': 'text/html; charset=utf-8',
	'.js': 'text/javascript; charset=utf-8',
	'.mjs': 'text/javascript; charset=utf-8',
	'.css': 'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg': 'image/svg+xml',
	'.png': 'image/png',
	'.jpg': 'image/jpeg',
	'.jpeg': 'image/jpeg',
	'.gif': 'image/gif',
	'.webp': 'image/webp',
	'.ico': 'image/x-icon',
	'.woff': 'font/woff',
	'.woff2': 'font/woff2',
	'.ttf': 'font/ttf',
	'.txt': 'text/plain; charset=utf-8',
	'.map': 'application/json; charset=utf-8',
	'.wasm': 'application/wasm',
	'.mp3': 'audio/mpeg',
	'.mp4': 'video/mp4',
};

function fail (message) {
	console.error('ctrlbox-server: ' + message);
	process.exit(2);
}

function usage () {
	console.log(`Usage: node server/ctrlbox-server.mjs [options]

  --port N       Listen port (default ${DEFAULT_PORT}; 0 picks a free port)
  --root DIR     Static root (default: repository root, parent of server/)
  --config FILE  Server config JSON (default: server/ctrlbox.server.json)
  --lan          Bind 0.0.0.0 instead of 127.0.0.1 (requires a token)
  --token T      API token (overrides config.token)
  -h, --help     Show this help`);
}

function parse_args (argv) {
	const opts = { port: undefined, root: undefined, config: undefined, configExplicit: false, lan: false, token: undefined };

	for (let i = 0; i < argv.length; i++) {
		const arg = argv[i];
		const take = () => {
			if (i + 1 >= argv.length)
				fail(`missing value for ${arg}`);
			return argv[++i];
		};

		switch (arg) {
		case '--port': {
			const value = take();
			if (!/^\d+$/.test(value) || Number(value) > 65535)
				fail('--port must be an integer between 0 and 65535');
			opts.port = Number(value);
			break;
		}
		case '--root':
			opts.root = take();
			break;
		case '--config':
			opts.config = take();
			opts.configExplicit = true;
			break;
		case '--lan':
			opts.lan = true;
			break;
		case '--token':
			opts.token = take();
			break;
		case '--help':
		case '-h':
			usage();
			process.exit(0);
			break;
		default:
			fail(`unknown argument: ${arg}`);
		}
	}

	return opts;
}

function is_plain_object (value) {
	return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function validate_base_url (value, where) {
	if (typeof value !== 'string' || !value.trim())
		fail(`${where}: baseUrl must be a non-empty string`);
	let url;
	try { url = new URL(value); } catch { fail(`${where}: baseUrl is not a valid URL: ${value}`); }
	if (url.protocol !== 'http:' && url.protocol !== 'https:')
		fail(`${where}: baseUrl must use http or https (got ${url.protocol})`);
	return value.replace(/\/+$/, '');
}

function validate_endpoint (raw, index) {
	const where = `endpoints[${index}]`;
	if (!is_plain_object(raw))
		fail(`${where} must be an object`);
	if (typeof raw.id !== 'string' || !raw.id.trim())
		fail(`${where}.id must be a non-empty string`);
	if (raw.name !== undefined && typeof raw.name !== 'string')
		fail(`${where}.name must be a string`);
	const headers = {};
	if (raw.headers !== undefined) {
		if (!is_plain_object(raw.headers))
			fail(`${where}.headers must be an object`);
		for (const [key, value] of Object.entries(raw.headers)) {
			if (typeof value !== 'string')
				fail(`${where}.headers.${key} must be a string`);
			if (HOP_BY_HOP.has(key.toLowerCase()))
				fail(`${where}.headers.${key} is not allowed`);
			headers[key] = value;
		}
	}
	if (raw.healthPath !== undefined && (typeof raw.healthPath !== 'string' || !raw.healthPath.startsWith('/')))
		fail(`${where}.healthPath must be a path starting with /`);
	return {
		id: raw.id.trim(),
		name: raw.name && raw.name.trim() ? raw.name.trim() : raw.id.trim(),
		baseUrl: validate_base_url(raw.baseUrl, where),
		headers,
		healthPath: raw.healthPath,
	};
}

function load_config (file, explicit) {
	let text;
	try {
		text = fs.readFileSync(file, 'utf8');
	} catch (error) {
		if (error.code === 'ENOENT' && !explicit)
			return { endpoints: [] };
		fail(`cannot read config ${file}: ${error.message}`);
	}

	let raw;
	try { raw = JSON.parse(text); } catch (error) { fail(`invalid JSON in ${file}: ${error.message}`); }
	if (!is_plain_object(raw))
		fail(`config ${file} must be a JSON object`);

	const port = raw.port === undefined ? undefined : raw.port;
	if (port !== undefined && (!Number.isInteger(port) || port < 0 || port > 65535))
		fail(`config port must be an integer between 0 and 65535`);

	let token = null;
	if (raw.token !== undefined && raw.token !== null) {
		if (typeof raw.token !== 'string' || !raw.token)
			fail('config token must be a non-empty string or null');
		token = raw.token;
	}

	const endpoints = [];
	if (raw.endpoints !== undefined) {
		if (!Array.isArray(raw.endpoints))
			fail('config endpoints must be an array');
		const seen = new Set();
		raw.endpoints.forEach((entry, index) => {
			const endpoint = validate_endpoint(entry, index);
			if (seen.has(endpoint.id))
				fail(`duplicate endpoint id: ${endpoint.id}`);
			seen.add(endpoint.id);
			endpoints.push(endpoint);
		});
	}

	return { port, token, endpoints };
}

function tokens_equal (a, b) {
	const left = Buffer.from(String(a), 'utf8');
	const right = Buffer.from(String(b), 'utf8');
	if (left.length !== right.length)
		return false;
	return crypto.timingSafeEqual(left, right);
}

function send_json (res, status, obj) {
	const body = Buffer.from(JSON.stringify(obj), 'utf8');
	res.writeHead(status, {
		'content-type': 'application/json; charset=utf-8',
		'content-length': body.length,
		'cache-control': 'no-store',
	});
	res.end(body);
}

function send_text (res, status, text) {
	const body = Buffer.from(text, 'utf8');
	res.writeHead(status, {
		'content-type': 'text/plain; charset=utf-8',
		'content-length': body.length,
		'cache-control': 'no-store',
	});
	res.end(body);
}

function read_body (req, limit) {
	return new Promise((resolve, reject) => {
		const chunks = [];
		let size = 0;
		let done = false;

		req.on('data', (chunk) => {
			if (done)
				return;
			size += chunk.length;
			if (size > limit) {
				done = true;
				const error = new Error('request body too large');
				error.code = 'TOO_LARGE';
				reject(error);
				return;
			}
			chunks.push(chunk);
		});
		req.on('end', () => {
			if (done)
				return;
			done = true;
			resolve(Buffer.concat(chunks));
		});
		req.on('error', (error) => {
			if (done)
				return;
			done = true;
			reject(error);
		});
	});
}

function build_query (query) {
	if (query === undefined || query === null)
		return '';
	if (typeof query === 'string') {
		const trimmed = query.startsWith('?') ? query.slice(1) : query;
		return trimmed ? '?' + trimmed : '';
	}
	if (is_plain_object(query)) {
		const params = new URLSearchParams();
		for (const [key, value] of Object.entries(query)) {
			if (Array.isArray(value)) {
				for (const item of value) {
					if (item !== undefined && item !== null)
						params.append(key, String(item));
				}
			} else if (value !== undefined && value !== null) {
				params.append(key, String(value));
			}
		}
		const serialized = params.toString();
		return serialized ? '?' + serialized : '';
	}
	return null;
}

function has_header (headers, name) {
	const lower = name.toLowerCase();
	return Object.keys(headers).some((key) => key.toLowerCase() === lower);
}

function is_authorized (req, token) {
	if (!token)
		return true;
	const bearer = req.headers['authorization'];
	if (typeof bearer === 'string' && /^Bearer\s+/i.test(bearer)) {
		const supplied = bearer.replace(/^Bearer\s+/i, '').trim();
		if (tokens_equal(supplied, token))
			return true;
	}
	const header = req.headers['x-ctrlbox-token'];
	if (typeof header === 'string' && tokens_equal(header.trim(), token))
		return true;
	return false;
}

function create_server ({ root, token, endpoints }) {
	const endpoint_map = new Map(endpoints.map((endpoint) => [endpoint.id, endpoint]));

	async function serve_static (req, res, pathname) {
		if (req.method !== 'GET' && req.method !== 'HEAD') {
			res.setHeader('allow', 'GET, HEAD');
			send_text(res, 405, 'method not allowed');
			return;
		}

		if (pathname.endsWith('/'))
			pathname += 'index.html';

		const file = path.resolve(root, '.' + pathname);
		if (file !== root && !file.startsWith(root + path.sep)) {
			send_text(res, 403, 'forbidden');
			return;
		}

		let stat;
		try {
			stat = await fs.promises.stat(file);
		} catch {
			send_text(res, 404, 'not found');
			return;
		}

		let target = file;
		if (stat.isDirectory()) {
			target = path.join(file, 'index.html');
			if (!target.startsWith(root + path.sep)) {
				send_text(res, 403, 'forbidden');
				return;
			}
			try {
				stat = await fs.promises.stat(target);
			} catch {
				send_text(res, 404, 'not found');
				return;
			}
		}
		if (!stat.isFile()) {
			send_text(res, 404, 'not found');
			return;
		}

		let data;
		try {
			data = await fs.promises.readFile(target);
		} catch {
			send_text(res, 404, 'not found');
			return;
		}

		const type = MIME[path.extname(target).toLowerCase()] || 'application/octet-stream';
		res.writeHead(200, {
			'content-type': type,
			'content-length': data.length,
			'cache-control': 'no-store',
		});
		if (req.method === 'HEAD')
			res.end();
		else
			res.end(data);
	}

	async function handle_proxy (req, res, endpoint_id) {
		const endpoint = endpoint_map.get(endpoint_id);
		if (!endpoint) {
			send_json(res, 404, { error: 'unknown endpoint' });
			return;
		}

		let raw;
		try {
			raw = await read_body(req, MAX_REQUEST_BYTES);
		} catch (error) {
			if (error.code === 'TOO_LARGE') {
				send_json(res, 413, { error: 'request body too large' });
				req.destroy();
			} else {
				send_json(res, 400, { error: 'could not read request body' });
			}
			return;
		}

		let envelope;
		try { envelope = JSON.parse(raw.toString('utf8')); } catch { send_json(res, 400, { error: 'invalid JSON envelope' }); return; }
		if (!is_plain_object(envelope)) {
			send_json(res, 400, { error: 'envelope must be a JSON object' });
			return;
		}

		const method = typeof envelope.method === 'string' ? envelope.method.toUpperCase() : 'GET';
		if (!ALLOWED_METHODS.has(method)) {
			send_json(res, 400, { error: 'unsupported method' });
			return;
		}

		const req_path = envelope.path;
		if (typeof req_path !== 'string' || !req_path.startsWith('/')) {
			send_json(res, 400, { error: 'path must be a relative path starting with /' });
			return;
		}
		if (req_path.startsWith('//') || /^[a-z][a-z0-9+.-]*:/i.test(req_path) || /[\s\\?#]/.test(req_path)) {
			send_json(res, 400, { error: 'path must be relative (no scheme, host or query)' });
			return;
		}
		let decoded_path = req_path;
		try { decoded_path = decodeURIComponent(req_path); } catch { send_json(res, 400, { error: 'path is not valid URL encoding' }); return; }
		if (/(^|\/)\.\.(\/|$)/.test(decoded_path)) {
			send_json(res, 400, { error: 'path must not contain .. segments' });
			return;
		}

		const query_string = build_query(envelope.query);
		if (query_string === null) {
			send_json(res, 400, { error: 'query must be a string or object' });
			return;
		}

		let base;
		try { base = new URL(endpoint.baseUrl); } catch { send_json(res, 500, { error: 'endpoint misconfigured' }); return; }
		const base_path = base.pathname.replace(/\/+$/, '');
		let target;
		try {
			target = new URL(base.origin + base_path + req_path + query_string);
		} catch {
			send_json(res, 400, { error: 'could not build upstream URL' });
			return;
		}
		if (target.origin !== base.origin || target.protocol !== base.protocol) {
			send_json(res, 400, { error: 'path escapes endpoint origin' });
			return;
		}

		const headers = {};
		if (envelope.headers !== undefined && envelope.headers !== null) {
			if (!is_plain_object(envelope.headers)) {
				send_json(res, 400, { error: 'headers must be an object' });
				return;
			}
			const config_keys = new Set(Object.keys(endpoint.headers).map((key) => key.toLowerCase()));
			for (const [key, value] of Object.entries(envelope.headers)) {
				if (typeof value !== 'string') {
					send_json(res, 400, { error: `header ${key} must be a string` });
					return;
				}
				const lower = key.toLowerCase();
				if (HOP_BY_HOP.has(lower) || STRIPPED_CLIENT_HEADERS.has(lower) || config_keys.has(lower))
					continue;
				headers[key] = value;
			}
		}
		for (const [key, value] of Object.entries(endpoint.headers))
			headers[key] = value;

		let body = null;
		if (envelope.body !== undefined && envelope.body !== null) {
			if (typeof envelope.body === 'string') {
				body = Buffer.from(envelope.body, 'utf8');
			} else if (typeof envelope.body === 'object') {
				body = Buffer.from(JSON.stringify(envelope.body), 'utf8');
				if (!has_header(headers, 'content-type'))
					headers['content-type'] = 'application/json';
			} else {
				body = Buffer.from(String(envelope.body), 'utf8');
			}
			if (!has_header(headers, 'content-length'))
				headers['content-length'] = String(body.length);
		}

		const lib = target.protocol === 'https:' ? https : http;
		let answered = false;
		const answer_error = (status, message) => {
			if (answered)
				return;
			answered = true;
			if (!res.headersSent)
				send_json(res, status, { error: message });
			else
				res.end();
		};

		let upstream_req;
		try {
			upstream_req = lib.request(target, {
				method,
				headers,
				timeout: UPSTREAM_TIMEOUT_MS,
				agent: false,
			}, (upstream_res) => {
				const chunks = [];
				let size = 0;
				let too_big = false;
				upstream_res.on('data', (chunk) => {
					if (too_big)
						return;
					size += chunk.length;
					if (size > MAX_UPSTREAM_BYTES) {
						too_big = true;
						upstream_res.destroy();
						answer_error(502, 'upstream response too large');
						return;
					}
					chunks.push(chunk);
				});
				upstream_res.on('end', () => {
					if (too_big || answered)
						return;
					answered = true;
					const payload = Buffer.concat(chunks);
					const reply_headers = { 'cache-control': 'no-store' };
					if (upstream_res.headers['content-type'])
						reply_headers['content-type'] = upstream_res.headers['content-type'];
					reply_headers['content-length'] = payload.length;
					res.writeHead(upstream_res.statusCode || 502, reply_headers);
					if (method === 'HEAD')
						res.end();
					else
						res.end(payload);
				});
				upstream_res.on('error', () => answer_error(502, 'upstream response failed'));
			});
		} catch {
			answer_error(502, 'upstream request failed');
			return;
		}

		upstream_req.on('timeout', () => {
			upstream_req.destroy();
			answer_error(504, 'upstream timeout');
		});
		upstream_req.on('error', () => answer_error(502, 'upstream request failed'));

		if (body && method !== 'GET' && method !== 'HEAD')
			upstream_req.write(body);
		upstream_req.end();
	}

	async function handle_api (req, res, url) {
		if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) {
			const body = Buffer.from(JSON.stringify({ ok: true, name: 'ctrlbox-server' }), 'utf8');
			res.writeHead(200, {
				'content-type': 'application/json; charset=utf-8',
				'content-length': body.length,
				'cache-control': 'no-store',
			});
			res.end(req.method === 'HEAD' ? undefined : body);
			return;
		}

		if (!is_authorized(req, token)) {
			res.setHeader('www-authenticate', 'Bearer');
			send_json(res, 401, { error: 'unauthorized' });
			return;
		}

		if (url.pathname === '/api/endpoints' && (req.method === 'GET' || req.method === 'HEAD')) {
			const list = endpoints.map((endpoint) => {
				const entry = {
					id: endpoint.id,
					name: endpoint.name,
					baseUrl: endpoint.baseUrl,
					via: 'proxy',
				};
				if (endpoint.healthPath)
					entry.healthPath = endpoint.healthPath;
				return entry;
			});
			send_json(res, 200, { endpoints: list });
			return;
		}

		if (url.pathname.startsWith('/api/proxy/') && req.method === 'POST') {
			const raw_id = url.pathname.slice('/api/proxy/'.length);
			let endpoint_id;
			try { endpoint_id = decodeURIComponent(raw_id); } catch { send_json(res, 400, { error: 'bad endpoint id' }); return; }
			if (!endpoint_id || endpoint_id.includes('/')) {
				send_json(res, 404, { error: 'unknown endpoint' });
				return;
			}
			await handle_proxy(req, res, endpoint_id);
			return;
		}

		send_json(res, 404, { error: 'not found' });
	}

	return http.createServer(async (req, res) => {
		try {
			let url;
			try {
				url = new URL(req.url || '/', 'http://127.0.0.1');
			} catch {
				send_text(res, 400, 'bad request');
				return;
			}
			let pathname;
			try {
				pathname = decodeURIComponent(url.pathname);
			} catch {
				send_text(res, 400, 'bad request');
				return;
			}
			if (pathname.includes('\0')) {
				send_text(res, 400, 'bad request');
				return;
			}

			if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
				await handle_api(req, res, url);
				return;
			}
			await serve_static(req, res, pathname);
		} catch {
			if (!res.headersSent)
				send_json(res, 500, { error: 'internal error' });
			else
				res.end();
		}
	});
}

function main () {
	const opts = parse_args(process.argv.slice(2));

	const config_file = opts.config ? path.resolve(opts.config) : path.join(SERVER_DIR, 'ctrlbox.server.json');
	const config = load_config(config_file, opts.configExplicit);

	let token = null;
	if (opts.token !== undefined) {
		if (!opts.token)
			fail('--token must not be empty');
		token = opts.token;
	} else if (config.token) {
		token = config.token;
	}

	const port = opts.port !== undefined ? opts.port : (config.port !== undefined ? config.port : DEFAULT_PORT);
	const root = path.resolve(opts.root || REPO_ROOT);
	const endpoints = config.endpoints || [];

	if (opts.lan && !token)
		fail('--lan binds 0.0.0.0 and requires a token (pass --token or set token in the config)');

	let root_stat;
	try { root_stat = fs.statSync(root); } catch { fail(`static root does not exist: ${root}`); }
	if (!root_stat.isDirectory())
		fail(`static root is not a directory: ${root}`);

	const host = opts.lan ? '0.0.0.0' : '127.0.0.1';
	const server = create_server({ root, token, endpoints });

	server.on('error', (error) => fail(`listen error: ${error.message}`));

	server.listen(port, host, () => {
		const address = server.address();
		console.log(`ctrlbox-server listening http://${host}:${address.port}`);
		console.log(`ctrlbox-server static root: ${root}`);
		console.log(`ctrlbox-server endpoints: ${endpoints.length}${token ? ', token required' : ''}`);
	});

	let closing = false;
	const shutdown = () => {
		if (closing)
			return;
		closing = true;
		server.close(() => process.exit(0));
		if (typeof server.closeAllConnections === 'function')
			server.closeAllConnections();
		setTimeout(() => process.exit(0), 1000).unref();
	};
	process.on('SIGINT', shutdown);
	process.on('SIGTERM', shutdown);
}

main();
