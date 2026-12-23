/**
 * Unit tests for server/ctrlbox-server.mjs.
 *
 * Zero dependencies: spawns the real server with --port 0, a temp static root,
 * a temp config and a stub upstream HTTP server.
 */
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(here, '..', '..');
const SERVER = path.join(ROOT, 'server', 'ctrlbox-server.mjs');

let failures = 0;

async function check (label, fn) {
	try {
		await fn();
		console.log('PASS: ' + label);
	} catch (e) {
		failures += 1;
		console.error('FAIL: ' + label + ' — ' + e.message);
	}
}

function eq (actual, expected, what) {
	const a = JSON.stringify(actual);
	const b = JSON.stringify(expected);
	if (a !== b)
		throw new Error(`${what}: expected ${b}, got ${a}`);
}

function ok (condition, message) {
	if (!condition)
		throw new Error(message);
}

function request ({ port, method = 'GET', path: reqPath = '/', headers = {}, body = null }) {
	return new Promise((resolve, reject) => {
		const finalHeaders = { connection: 'close', ...headers };
		if (body !== null && finalHeaders['content-length'] === undefined)
			finalHeaders['content-length'] = Buffer.byteLength(body);
		const req = http.request({
			host: '127.0.0.1',
			port,
			method,
			path: reqPath,
			headers: finalHeaders,
			agent: false,
		}, (res) => {
			const chunks = [];
			res.on('data', (chunk) => chunks.push(chunk));
			res.on('end', () => {
				const raw = Buffer.concat(chunks);
				resolve({
					status: res.statusCode,
					headers: res.headers,
					text: raw.toString('utf8'),
				});
			});
		});
		req.on('error', reject);
		if (body !== null)
			req.write(body);
		req.end();
	});
}

function listen (server) {
	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve(server.address().port));
	});
}

function close_server (server) {
	return new Promise((resolve) => {
		if (!server.listening) { resolve(); return; }
		server.close(() => resolve());
		if (typeof server.closeAllConnections === 'function')
			server.closeAllConnections();
	});
}

function spawn_ctrlbox (args) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [SERVER, ...args], {
			cwd: ROOT,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		let settled = false;
		const timer = setTimeout(() => {
			if (settled) return;
			settled = true;
			child.kill('SIGKILL');
			reject(new Error(`server did not start in time. stdout=${stdout} stderr=${stderr}`));
		}, 10000);

		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
			const match = /ctrlbox-server listening http:\/\/[^:]+:(\d+)/.exec(stdout);
			if (match && !settled) {
				settled = true;
				clearTimeout(timer);
				resolve({
					child,
					port: Number(match[1]),
					async stop () {
						if (child.exitCode !== null || child.signalCode !== null)
							return;
						await new Promise((done) => {
							const killTimer = setTimeout(() => { child.kill('SIGKILL'); done(); }, 3000);
							child.once('exit', () => { clearTimeout(killTimer); done(); });
							child.kill('SIGTERM');
						});
					},
				});
			}
		});
		child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
		child.once('error', (error) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(error);
		});
		child.once('exit', (code) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			reject(new Error(`server exited early with code ${code}. stdout=${stdout} stderr=${stderr}`));
		});
	});
}

function run_to_exit (args) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [SERVER, ...args], {
			cwd: ROOT,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('server did not exit in time'));
		}, 10000);
		child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8'); });
		child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8'); });
		child.once('error', (error) => { clearTimeout(timer); reject(error); });
		child.once('exit', (code, signal) => {
			clearTimeout(timer);
			resolve({ code, signal, stdout, stderr });
		});
	});
}

const temp_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ctrlbox-server-test-'));
const cleanup = [];
let hardTimeout;

async function main () {
	hardTimeout = setTimeout(() => {
		console.error('FAIL: test suite timed out');
		process.exit(1);
	}, 30000);
	hardTimeout.unref();

	// --- fixtures ------------------------------------------------------------
	fs.writeFileSync(path.join(temp_dir, 'index.html'), '<!doctype html><title>ctrlbox-test</title>');
	fs.writeFileSync(path.join(temp_dir, 'app.js'), 'console.log("ctrlbox-test");\n');
	fs.mkdirSync(path.join(temp_dir, 'sub'));
	fs.writeFileSync(path.join(temp_dir, 'sub', 'index.html'), 'sub index');

	const APP_TOKEN = 'test-app-token-unit';

	const stub = http.createServer((req, res) => {
		const chunks = [];
		req.on('data', (chunk) => chunks.push(chunk));
		req.on('end', () => {
			if (req.url.startsWith('/teapot')) {
				res.writeHead(418, { 'content-type': 'text/plain' });
				res.end('short and stout');
				return;
			}
			if (req.url.startsWith('/health')) {
				res.writeHead(200, { 'content-type': 'application/json' });
				res.end('{"ok":true}');
				return;
			}
			res.writeHead(201, { 'content-type': 'application/json' });
			res.end(JSON.stringify({
				method: req.method,
				url: req.url,
				headers: req.headers,
				body: Buffer.concat(chunks).toString('utf8'),
			}));
		});
	});
	const stub_port = await listen(stub);
	cleanup.push(() => close_server(stub));

	const config_path = path.join(temp_dir, 'config.json');
	const config = {
		port: 0,
		token: null,
		endpoints: [{
			id: 'stub',
			name: 'Stub Upstream',
			baseUrl: `http://127.0.0.1:${stub_port}`,
			headers: {
				'x-app-token': APP_TOKEN,
				'x-override': 'from-config',
			},
			healthPath: '/health',
		}],
	};
	fs.writeFileSync(config_path, JSON.stringify(config));

	const server = await spawn_ctrlbox([
		'--port', '0',
		'--root', temp_dir,
		'--config', config_path,
	]);
	cleanup.push(() => server.stop());

	// --- static --------------------------------------------------------------
	await check('static index.html is served at /', async () => {
		const res = await request({ port: server.port, path: '/' });
		eq(res.status, 200, 'status');
		ok(/text\/html/.test(res.headers['content-type']), `content-type: ${res.headers['content-type']}`);
		ok(res.text.includes('ctrlbox-test'), 'index body');
	});

	await check('static asset has javascript content-type', async () => {
		const res = await request({ port: server.port, path: '/app.js' });
		eq(res.status, 200, 'status');
		ok(/javascript/.test(res.headers['content-type']), `content-type: ${res.headers['content-type']}`);
	});

	await check('directory index fallback works', async () => {
		const res = await request({ port: server.port, path: '/sub/' });
		eq(res.status, 200, 'status');
		ok(res.text.includes('sub index'), 'sub/index body');
	});

	await check('missing static file returns 404', async () => {
		const res = await request({ port: server.port, path: '/no-such-file.txt' });
		eq(res.status, 404, 'status');
	});

	await check('path traversal is blocked', async () => {
		const res = await request({ port: server.port, path: '/..%2f..%2fetc%2fpasswd' });
		ok(res.status === 403 || res.status === 404, `expected 403/404, got ${res.status}`);
	});

	// --- api -----------------------------------------------------------------
	await check('/api/health returns ok and server name', async () => {
		const res = await request({ port: server.port, path: '/api/health' });
		eq(res.status, 200, 'status');
		eq(JSON.parse(res.text), { ok: true, name: 'ctrlbox-server' }, 'health body');
	});

	await check('/api/endpoints lists entries without headers or tokens', async () => {
		const res = await request({ port: server.port, path: '/api/endpoints' });
		eq(res.status, 200, 'status');
		const data = JSON.parse(res.text);
		ok(Array.isArray(data.endpoints), 'endpoints array');
		eq(data.endpoints.length, 1, 'endpoint count');
		eq(data.endpoints[0].id, 'stub', 'id');
		eq(data.endpoints[0].name, 'Stub Upstream', 'name');
		eq(data.endpoints[0].via, 'proxy', 'via');
		eq(data.endpoints[0].healthPath, '/health', 'healthPath');
		ok(!res.text.includes(APP_TOKEN), 'token leaked in /api/endpoints');
		ok(!('headers' in data.endpoints[0]), 'headers leaked in /api/endpoints');
	});

	await check('proxy forwards method, query, body, headers to allowlisted upstream', async () => {
		const envelope = {
			method: 'POST',
			path: '/echo',
			query: { a: '1', b: ['two', 'three'] },
			headers: {
				'x-client': 'yes',
				'x-override': 'from-client',
				'authorization': 'Bearer should-not-forward',
				'x-ctrlbox-token': 'should-not-forward',
			},
			body: { hello: 'world' },
		};
		const res = await request({
			port: server.port,
			method: 'POST',
			path: '/api/proxy/stub',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify(envelope),
		});
		eq(res.status, 201, 'upstream status passthrough');
		ok(/application\/json/.test(res.headers['content-type']), `content-type: ${res.headers['content-type']}`);
		const echo = JSON.parse(res.text);
		eq(echo.method, 'POST', 'upstream method');
		eq(echo.url, '/echo?a=1&b=two&b=three', 'upstream url');
		eq(echo.body, JSON.stringify({ hello: 'world' }), 'upstream body');
		eq(echo.headers['x-app-token'], APP_TOKEN, 'config header forwarded');
		eq(echo.headers['x-override'], 'from-config', 'config header overrides client header');
		eq(echo.headers['x-client'], 'yes', 'client header forwarded');
		eq(echo.headers['authorization'], undefined, 'client authorization not forwarded');
		eq(echo.headers['x-ctrlbox-token'], undefined, 'client ctrlbox token not forwarded');
	});

	await check('proxy returns upstream non-2xx status and body verbatim', async () => {
		const res = await request({
			port: server.port,
			method: 'POST',
			path: '/api/proxy/stub',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ method: 'GET', path: '/teapot' }),
		});
		eq(res.status, 418, 'status');
		eq(res.text, 'short and stout', 'body');
		eq(res.headers['content-type'], 'text/plain', 'content-type');
	});

	await check('proxy rejects unknown endpoint id', async () => {
		const res = await request({
			port: server.port,
			method: 'POST',
			path: '/api/proxy/nope',
			headers: { 'content-type': 'application/json' },
			body: JSON.stringify({ method: 'GET', path: '/health' }),
		});
		ok(res.status === 404 || res.status === 403, `expected 404/403, got ${res.status}`);
		ok(typeof JSON.parse(res.text).error === 'string', 'error field');
	});

	await check('proxy rejects client-supplied absolute URL in path', async () => {
		for (const bad_path of [`http://127.0.0.1:${stub_port}/health`, `//127.0.0.1:${stub_port}/health`, `/../health`]) {
			const res = await request({
				port: server.port,
				method: 'POST',
				path: '/api/proxy/stub',
				headers: { 'content-type': 'application/json' },
				body: JSON.stringify({ method: 'GET', path: bad_path }),
			});
			eq(res.status, 400, `status for ${bad_path}`);
			ok(typeof JSON.parse(res.text).error === 'string', `error field for ${bad_path}`);
		}
	});

	// --- token auth ----------------------------------------------------------
	const token_config_path = path.join(temp_dir, 'config-token.json');
	const TOKEN = 'unit-test-token-not-real';
	fs.writeFileSync(token_config_path, JSON.stringify({
		port: 0,
		token: TOKEN,
		endpoints: config.endpoints,
	}));
	const token_server = await spawn_ctrlbox([
		'--port', '0',
		'--root', temp_dir,
		'--config', token_config_path,
	]);
	cleanup.push(() => token_server.stop());

	await check('token server: /api/health stays public for detection', async () => {
		const res = await request({ port: token_server.port, path: '/api/health' });
		eq(res.status, 200, 'status');
		eq(JSON.parse(res.text).ok, true, 'ok');
	});

	await check('token server: missing token returns 401', async () => {
		const res = await request({ port: token_server.port, path: '/api/endpoints' });
		eq(res.status, 401, 'status');
		ok(typeof JSON.parse(res.text).error === 'string', 'error field');
	});

	await check('token server: wrong token returns 401', async () => {
		const res = await request({
			port: token_server.port,
			path: '/api/endpoints',
			headers: { authorization: 'Bearer wrong-token', 'x-ctrlbox-token': 'wrong-token' },
		});
		eq(res.status, 401, 'status');
	});

	await check('token server: correct Bearer token returns 200', async () => {
		const res = await request({
			port: token_server.port,
			path: '/api/endpoints',
			headers: { authorization: `Bearer ${TOKEN}` },
		});
		eq(res.status, 200, 'status');
		eq(JSON.parse(res.text).endpoints.length, 1, 'endpoint count');
	});

	await check('token server: correct X-CtrlBox-Token returns 200', async () => {
		const res = await request({
			port: token_server.port,
			path: '/api/endpoints',
			headers: { 'x-ctrlbox-token': TOKEN },
		});
		eq(res.status, 200, 'status');
	});

	await check('token server: proxy requires token', async () => {
		const body = JSON.stringify({ method: 'GET', path: '/health' });
		const no_auth = await request({
			port: token_server.port,
			method: 'POST',
			path: '/api/proxy/stub',
			headers: { 'content-type': 'application/json' },
			body,
		});
		eq(no_auth.status, 401, 'no auth status');
		const with_auth = await request({
			port: token_server.port,
			method: 'POST',
			path: '/api/proxy/stub',
			headers: { 'content-type': 'application/json', authorization: `Bearer ${TOKEN}` },
			body,
		});
		eq(with_auth.status, 200, 'with auth status');
		eq(with_auth.text, '{"ok":true}', 'upstream body');
	});

	// --- --lan guard ---------------------------------------------------------
	await check('--lan without token exits non-zero with clear message', async () => {
		const result = await run_to_exit(['--lan', '--port', '0', '--root', temp_dir, '--config', config_path]);
		ok(result.code !== 0, `expected non-zero exit, got ${result.code}`);
		ok(/token/i.test(result.stderr), `stderr should mention token: ${result.stderr}`);
	});

	await check('--lan with --token starts listening', async () => {
		const lan_server = await spawn_ctrlbox([
			'--lan',
			'--port', '0',
			'--root', temp_dir,
			'--config', config_path,
			'--token', TOKEN,
		]);
		cleanup.push(() => lan_server.stop());
		const res = await request({ port: lan_server.port, path: '/api/endpoints' });
		eq(res.status, 401, 'lan server rejects unauthenticated request');
	});
}

try {
	await main();
} catch (error) {
	failures += 1;
	console.error('FAIL: suite setup — ' + error.message);
} finally {
	for (const fn of cleanup.reverse()) {
		try { await fn(); } catch { /* ignore cleanup errors */ }
	}
	try { fs.rmSync(temp_dir, { recursive: true, force: true }); } catch { /* ignore */ }
	if (hardTimeout)
		clearTimeout(hardTimeout);
}

if (failures > 0) {
	console.error(`${failures} failure(s)`);
	process.exit(1);
}
console.log('all server tests passed');
process.exit(0);
