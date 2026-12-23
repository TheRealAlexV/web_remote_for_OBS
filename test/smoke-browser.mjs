/**
 * Real-browser smoke test for the web remote.
 *
 *	OBS_PASSWORD=... node test/smoke-browser.mjs
 *
 * Serves the repo over HTTP, seeds localStorage in headless Chrome, loads the app and
 * asserts on the rendered DOM.
 *
 * Read-only unless SMOKE_SCENE is set. With SMOKE_SCENE the run reads the current program
 * scene from OBS, clicks that scene in the page, and puts the original scene back.
 *
 * Both the original name and every later check come from OBS itself, through the page's
 * own connection (`window.wrc.safeCall('GetCurrentProgramScene')`), never from the
 * rendered scene list: the DOM belongs to the code under test, so in the failure mode
 * this guard exists for it is the one thing that cannot be trusted. A restore is reported
 * as successful only after OBS says the original scene is program again. If OBS cannot be
 * read, the run says the restore is unconfirmed, names the scene the operator has to
 * restore by hand, and fails.
 *
 * The restore runs on every exit path this script owns:
 *	- normal completion and assertion failure (one finish() call),
 *	- SIGINT and SIGTERM (exit 130 and 143),
 *	- watchdog expiry via SMOKE_BUDGET_MS (exit 1),
 *	- an unhandled promise rejection or an uncaught exception (exit 1, error printed).
 * Every path funnels into the same idempotent routine, which restores, then closes CDP,
 * kills Chrome, closes the HTTP server and removes every temp profile, then exits once.
 * A second signal exits immediately (a fast double Ctrl-C can interrupt a restore); a
 * watchdog tick or rejection that arrives during a shutdown is ignored rather than allowed
 * to cut the restore short. After a restore failure the message names the scene still on
 * program so it can be fixed by hand.
 *
 * A restore is confirmed only after the click it was racing has settled and OBS has
 * reported the original scene twice, at least 750ms apart. One confirming read is evidence,
 * not proof: an interrupted SetCurrentProgramScene can still land after it.
 *
 * SMOKE_SCENE cannot change program in studio mode: a synthetic click is read as a preview
 * click there, program is left untouched, and the restore correctly fails closed as
 * unconfirmed. Studio mode is out of scope.
 *
 * The destructive path was exercised on the maintainer's rig with SMOKE_SCENE=Title: a real
 * switch to Title, then the original Main Live restored on normal completion, on SIGTERM
 * delivered mid-restore (exit 143) and on watchdog expiry mid-restore (exit 1), each run
 * leaving no Chrome process and no temp profile behind.
 *
 * Environment:
 *	OBS_PASSWORD           required; the obs-websocket password
 *	OBS_HOST               default 127.0.0.1:4455; bare host:port or a full ws:// URL
 *	CHROME                 path to a Chrome/Chromium binary
 *	SMOKE_SCENE            scene to switch to (destructive; original restored afterwards)
 *	SMOKE_ALLOW_ON_AIR=1   allow SMOKE_SCENE while streaming, recording or virtual cam is on
 *	SMOKE_REQUIRE_BROWSER=1 fail instead of skipping when no Chrome is found
 *	SMOKE_BUDGET_MS        hard run budget, default 120000
 */

import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT        = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OBS_HOST    = process.env.OBS_HOST || '127.0.0.1:4455';
const BUDGET_MS   = Number(process.env.SMOKE_BUDGET_MS) || 120000;
const SMOKE_SCENE = process.env.SMOKE_SCENE || '';

const CHROME_CANDIDATES = [
	'/usr/bin/google-chrome',
	'/usr/bin/google-chrome-stable',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
	'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe', // maintainer's Windows box
];

const MIME = new Map(Object.entries({
	'.html': 'text/html; charset=utf-8',
	'.js':   'text/javascript; charset=utf-8',
	'.mjs':  'text/javascript; charset=utf-8',
	'.css':  'text/css; charset=utf-8',
	'.json': 'application/json; charset=utf-8',
	'.svg':  'image/svg+xml',
	'.png':  'image/png',
	'.ico':  'image/x-icon',
	'.webmanifest': 'application/manifest+json',
}));

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

// --- environment gates ------------------------------------------------------

const password = process.env.OBS_PASSWORD;

if (!password) {
	console.error('OBS_PASSWORD is not set. Export the obs-websocket password, e.g.:');
	console.error('	export OBS_PASSWORD="$(...)"');
	process.exit(1);
}

if (typeof WebSocket !== 'function') {
	console.error(`FAILED: this Node (${process.version}) has no global WebSocket.`);
	console.error('The browser smoke test needs Node 22 or newer (verified on v24.12.0).');
	process.exit(1);
}

function findChrome () {
	if (process.env.CHROME) {
		if (fs.existsSync(process.env.CHROME))
			return process.env.CHROME;
		console.error(`FAILED: CHROME is set to ${process.env.CHROME} but that file does not exist.`);
		process.exit(1);
	}
	for (const candidate of CHROME_CANDIDATES) {
		if (fs.existsSync(candidate))
			return candidate;
	}
	return null;
}

const chromePath = findChrome();

if (!chromePath) {
	if (process.env.SMOKE_REQUIRE_BROWSER === '1') {
		console.error('FAILED: no Chrome found and SMOKE_REQUIRE_BROWSER=1.');
		console.error(`tried: ${CHROME_CANDIDATES.join(', ')}`);
		process.exit(1);
	}
	console.log('SKIPPED: no Chrome found');
	process.exit(0);
}

// --- static server ----------------------------------------------------------

function startServer () {
	const server = http.createServer((request, response) => {
		let pathname;
		try {
			pathname = decodeURIComponent(new URL(request.url, 'http://127.0.0.1').pathname);
		} catch (e) {
			response.writeHead(400, { 'content-type': 'text/plain' });
			response.end('bad request');
			return;
		}

		if (pathname.endsWith('/'))
			pathname += 'index.html';

		const file = path.resolve(ROOT, '.' + pathname);
		if (file !== ROOT && !file.startsWith(ROOT + path.sep)) {
			response.writeHead(403, { 'content-type': 'text/plain' });
			response.end('forbidden');
			return;
		}

		fs.readFile(file, (error, data) => {
			if (error) {
				response.writeHead(404, { 'content-type': 'text/plain' });
				response.end('not found');
				return;
			}
			response.writeHead(200, {
				'content-type':  MIME.get(path.extname(file).toLowerCase()) || 'application/octet-stream',
				'cache-control': 'no-store',
			});
			response.end(data);
		});
	});

	return new Promise((resolve, reject) => {
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => resolve(server));
	});
}

// --- Chrome -----------------------------------------------------------------

function launchChrome (binary, userDataDir, extraFlags) {
	const args = [
		'--headless=new',
		'--disable-gpu',
		'--no-first-run',
		'--no-default-browser-check',
		'--remote-debugging-port=0',
		'--disable-dev-shm-usage',
		`--user-data-dir=${userDataDir}`,
		...extraFlags,
		'about:blank',
	];

	const child = spawn(binary, args, { stdio: ['ignore', 'ignore', 'pipe'] });
	child.spawnError = null;
	child.stderrTail = [];

	// A spawn failure (bad CHROME path, EACCES) arrives asynchronously as 'error'. Without a
	// listener Node throws it out of the run, past every try/finally, leaving the HTTP
	// server and the temp profile behind. Record it so waitForDevToolsPort can surface it.
	child.on('error', error => { child.spawnError = error; });

	if (child.stderr) {
		child.stderr.setEncoding('utf8');
		child.stderr.on('data', chunk => {
			for (const line of chunk.split(/\r?\n/)) {
				if (line.trim())
					child.stderrTail.push(line.trim());
			}
			while (child.stderrTail.length > 20)
				child.stderrTail.shift();
		});
	}
	return child;
}

function killChild (child) {
	try { child.kill('SIGKILL'); } catch (e) { /* already gone */ }
}

function stderrTail (child) {
	return child.stderrTail.length ? `\nchrome stderr:\n  ${child.stderrTail.join('\n  ')}` : '';
}

async function waitForDevToolsPort (userDataDir, child, timeoutMs = 20000) {
	const file    = path.join(userDataDir, 'DevToolsActivePort');
	const deadline = Date.now() + timeoutMs;

	while (Date.now() < deadline) {
		if (child.spawnError) {
			const error = child.spawnError;
			throw new Error(`could not launch Chrome (${error.code || error.message}).`);
		}
		if (child.exitCode !== null)
			throw new Error(`Chrome exited with code ${child.exitCode} before exposing a debug port.${stderrTail(child)}`);
		try {
			const [first] = (await fs.promises.readFile(file, 'utf8')).split(/\r?\n/);
			if (first && Number(first) > 0)
				return Number(first);
		} catch (e) {
			// not written yet
		}
		await sleep(100);
	}

	throw new Error(`Chrome did not write DevToolsActivePort within ${timeoutMs / 1000}s.${stderrTail(child)}`);
}

async function startChrome () {
	// One fresh profile per attempt. Reusing the first profile after killing its Chrome
	// leaves a SingletonLock behind, which makes the retry fail for the wrong reason.
	const launch = async (flags) => {
		const profileDir = fs.mkdtempSync(path.join(os.tmpdir(), 'obs-smoke-chrome-'));
		profileDirs.push(profileDir); // cleanup() owns it from this moment on
		userDataDir = profileDir;

		const child = launchChrome(chromePath, profileDir, flags);
		try {
			return { child, userDataDir: profileDir, port: await waitForDevToolsPort(profileDir, child) };
		} catch (error) {
			killChild(child);
			// Let the child go before the next attempt, so it cannot keep writing its profile
			// while cleanup removes it.
			await new Promise(resolve => {
				if (child.exitCode !== null)
					return resolve();
				const timer = setTimeout(resolve, 2000);
				child.once('exit', () => { clearTimeout(timer); resolve(); });
			});
			throw error;
		}
	};

	try {
		return await launch([]);
	} catch (error) {
		// Chrome in a container without usable user namespaces refuses to start without this;
		// retry once and say so, instead of silently weakening the sandbox.
		console.log('NOTE: Chrome failed to start; retrying with --no-sandbox.');
		try {
			return await launch(['--no-sandbox']);
		} catch (retryError) {
			throw new Error(`${retryError.message} (after the first attempt failed: ${error.message})`);
		}
	}
}

async function getPageTarget (port, timeoutMs = 15000) {
	const deadline = Date.now() + timeoutMs;
	let last = 'no answer';

	while (Date.now() < deadline) {
		try {
			const list = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
			const page = list.find(target => target.type === 'page' && target.webSocketDebuggerUrl);
			if (page)
				return page;
			last = `no page target among ${list.length} target(s)`;
		} catch (e) {
			last = e.message;
		}
		await sleep(100);
	}

	throw new Error(`no debuggable page target on port ${port} (${last})`);
}

// --- CDP --------------------------------------------------------------------

class CDP {
	constructor (socket) {
		this.socket   = socket;
		this.nextId   = 1;
		this.pending  = new Map();
		this.handlers = new Map();
		this.closed   = false;

		socket.addEventListener('message', event => {
			let message;
			try {
				message = JSON.parse(event.data);
			} catch (e) {
				return;
			}

			if (message.id !== undefined && this.pending.has(message.id)) {
				const call = this.pending.get(message.id);
				this.pending.delete(message.id);
				clearTimeout(call.timer);
				if (message.error)
					call.reject(new Error(`${message.error.message}${message.error.data ? ` (${message.error.data})` : ''}`));
				else
					call.resolve(message.result || {});
				return;
			}

			if (message.method) {
				for (const handler of this.handlers.get(message.method) || []) {
					try { handler(message.params); } catch (e) { /* a listener must not break the run */ }
				}
			}
		});

		socket.addEventListener('close', () => {
			this.closed = true;
			for (const call of this.pending.values()) {
				clearTimeout(call.timer);
				call.reject(new Error('CDP socket closed'));
			}
			this.pending.clear();
		});
	}

	on (method, handler) {
		if (!this.handlers.has(method))
			this.handlers.set(method, new Set());
		this.handlers.get(method).add(handler);
	}

	send (method, params = {}, timeoutMs = 15000) {
		if (this.closed)
			return Promise.reject(new Error(`CDP is closed; cannot send ${method}`));

		const id = this.nextId++;
		return new Promise((resolve, reject) => {
			const timer = setTimeout(() => {
				this.pending.delete(id);
				reject(new Error(`${method} did not answer within ${timeoutMs / 1000}s`));
			}, timeoutMs);
			if (typeof timer.unref === 'function')
				timer.unref();

			this.pending.set(id, { resolve, reject, timer });
			this.socket.send(JSON.stringify({ id, method, params }));
		});
	}

	close () {
		this.closed = true;
		try { this.socket.close(); } catch (e) { /* already closed */ }
	}
}

function openSocket (url, timeoutMs = 10000) {
	return new Promise((resolve, reject) => {
		const socket = new WebSocket(url);
		const timer  = setTimeout(() => {
			try { socket.close(); } catch (e) { /* nothing to close */ }
			reject(new Error(`could not open the CDP socket within ${timeoutMs / 1000}s`));
		}, timeoutMs);

		socket.addEventListener('open', () => { clearTimeout(timer); resolve(socket); }, { once: true });
		socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error(`CDP socket error for ${url}`)); }, { once: true });
	});
}

// --- run --------------------------------------------------------------------

let server        = null;
let chromeProcess = null;
let userDataDir   = null;
let cdp           = null;
let cleanedUp     = false;
let watchdog      = null;
let exitCode      = 0;
let shuttingDown  = false;
let timedOut      = false;

// How many signals have arrived. Deliberately independent of shuttingDown: the shutdown a
// signal lands inside may be the routine restore that ends a successful run, so a signal
// during it is still the FIRST signal and must not cut that restore short.
let signalCount   = 0;

// Every Chrome profile this run created, in launch order: cleanup removes all of them, not
// only the one that ended up serving the page.
const profileDirs = [];

// Where OBS said the program scene was before this run touched anything, and whether the
// run still owes it a restore. Restore state is only armed once a click was dispatched.
let originalScene = null;
let needsRestore  = false;

// The click dispatched for the switch, while its SetCurrentProgramScene may still be in
// flight. The restore settles it before it believes any read of the program scene.
let pendingClick  = null;

const pageExceptions = [];
const consoleErrors  = [];
const consoleWarnings = [];
const logErrors      = [];

async function cleanup () {
	if (cleanedUp)
		return;
	cleanedUp = true;

	if (cdp)
		cdp.close();

	if (chromeProcess && chromeProcess.exitCode === null) {
		try { chromeProcess.kill('SIGKILL'); } catch (e) { /* already gone */ }
		// wait for the child to go, so it cannot rewrite its profile after we delete it
		await new Promise(resolve => {
			const timer = setTimeout(resolve, 2000);
			chromeProcess.once('exit', () => { clearTimeout(timer); resolve(); });
		});
	}

	if (server) {
		await new Promise(resolve => {
			if (typeof server.closeAllConnections === 'function')
				server.closeAllConnections();
			server.close(() => resolve());
		});
	}

	for (const dir of profileDirs) {
		// Chrome can recreate files while it is still winding down, so retry the removal
		for (let attempt = 0; attempt < 5 && fs.existsSync(dir); attempt++) {
			try { fs.rmSync(dir, { recursive: true, force: true }); } catch (e) { /* retry */ }
			if (fs.existsSync(dir))
				await sleep(200);
		}
	}
}

async function evaluate (expression, { awaitPromise = false, timeoutMs = 10000 } = {}) {
	const result = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise }, timeoutMs);
	if (result.exceptionDetails) {
		const details = result.exceptionDetails;
		throw new Error(`page evaluation threw: ${details.exception?.description || details.text || 'unknown error'}`);
	}
	return result.result?.value;
}

async function waitForTruthy (expression, timeoutMs, what) {
	const deadline = Date.now() + timeoutMs;
	let lastError  = null;

	while (Date.now() < deadline) {
		try {
			if (await evaluate(expression))
				return;
		} catch (e) {
			lastError = e;
		}
		await sleep(100);
	}

	throw new Error(`${what} did not happen within ${timeoutMs / 1000}s${lastError ? ` (last error: ${lastError.message})` : ''}`);
}

async function pass (label, expression, timeoutMs) {
	await waitForTruthy(expression, timeoutMs, label);
	console.log(`PASS: ${label}`);
}

async function assertNoPageErrors () {
	await sleep(500); // let late errors land

	// The app reports failed RPCs through console.warn, so warnings are evidence too. Only
	// ones that look like a failure count; benign warnings must not redden a healthy run.
	const failedWarnings = consoleWarnings.filter(text => /request|failed|error|reject/i.test(text));

	if (pageExceptions.length === 0 && consoleErrors.length === 0 && failedWarnings.length === 0) {
		console.log('PASS: no uncaught exceptions, no console.error calls and no failed-request warnings');
		return;
	}

	const lines = [];
	if (pageExceptions.length) {
		lines.push('uncaught exceptions:');
		for (const text of pageExceptions)
			lines.push(`  ${text}`);
	}
	if (consoleErrors.length) {
		lines.push('console.error calls:');
		for (const text of consoleErrors)
			lines.push(`  ${text}`);
	}
	if (failedWarnings.length) {
		lines.push('console.warn calls that look like failures:');
		for (const text of failedWarnings)
			lines.push(`  ${text}`);
	}
	throw new Error(lines.join('\n'));
}

async function dumpFailureContext () {
	if (!cdp)
		return;

	try {
		const info = await evaluate(`(() => {
			const element = document.getElementById('obw_ws_messages');
			return {
				text:    element ? element.textContent.trim() : '(no #obw_ws_messages)',
				classes: element ? [...element.classList].join(' ') : '(none)',
				scenes:  document.querySelectorAll('#scene_list li.scene').length,
				wrc:     typeof window.wrc === 'undefined' ? 'missing' : window.wrc.isConnected,
			};
		})()`, { timeoutMs: 5000 });

		console.error(`status line: ${JSON.stringify(info.text)} (class="${info.classes}")`);
		console.error(`scenes rendered: ${info.scenes}; wrc.isConnected: ${JSON.stringify(info.wrc)}`);
	} catch (e) {
		console.error(`could not read the page status: ${e.message}`);
	}

	if (logErrors.length)
		console.error(`browser log errors:\n  ${logErrors.join('\n  ')}`);
}

// --- scene switching (destructive, opt-in) ----------------------------------
//
// The page's rendered list is what gets clicked, never what gets trusted. Program scene
// state is read from OBS through the app's own connection, so a broken or lying UI cannot
// fake a switch or a restore.

const SCENE_NAMES_EXPR = `[...document.querySelectorAll('#scene_list li.scene label')].map(label => label.textContent.trim())`;

function clickSceneExpression (name) {
	return `(() => {
		const item = [...document.querySelectorAll('#scene_list li.scene')].find(candidate => {
			const label = candidate.querySelector('label');
			return label && label.textContent.trim() === ${JSON.stringify(name)};
		});
		if (!item)
			return false;
		item.click();
		return true;
	})()`;
}

const OBS_PROGRAM_EXPR = `(async () => {
	try {
		if (!window.wrc || typeof window.wrc.safeCall !== 'function')
			return { error: 'window.wrc.safeCall is not available' };
		const scene = await window.wrc.safeCall('GetCurrentProgramScene');
		if (!scene || typeof scene.currentProgramSceneName !== 'string')
			return { error: scene ? 'GetCurrentProgramScene answered without currentProgramSceneName' : 'GetCurrentProgramScene failed' };
		return { name: scene.currentProgramSceneName };
	} catch (error) {
		return { error: String((error && error.message) || error) };
	}
})()`;

async function readProgramSceneFromOBS () {
	if (!cdp || cdp.closed)
		return { error: 'the page is no longer reachable' };

	try {
		const answer = await evaluate(OBS_PROGRAM_EXPR, { awaitPromise: true, timeoutMs: 5000 });
		return answer || { error: 'GetCurrentProgramScene gave no answer' };
	} catch (error) {
		return { error: error.message };
	}
}

const RESTORE_TIMEOUT_MS = 15000;  // total budget for the restore
const RESTORE_CLICK_MS   = 2000;   // re-click cadence while the scene is wrong
const RESTORE_QUIET_MS   = 750;    // quiet period between the two confirming reads
const CLICK_SETTLE_MS    = 5000;   // bound on waiting for an interrupted click to answer

// Resolves 'settled' when the promise finishes either way, 'timeout' after timeoutMs. A
// click that never answers must not hold the restore open past its budget.
function settleWithBound (promise, timeoutMs) {
	return new Promise(resolve => {
		const timer = setTimeout(() => resolve('timeout'), timeoutMs);
		if (typeof timer.unref === 'function')
			timer.unref();
		const done = () => { clearTimeout(timer); resolve('settled'); };
		promise.then(done, done);
	});
}

async function waitForProgramScene (name, timeoutMs, what) {
	const deadline = Date.now() + timeoutMs;
	let last = 'no answer from OBS';

	while (Date.now() < deadline) {
		// The restore owns the program scene once shutdown starts: stop polling and never
		// report the switch as a success from a run that is on its way out.
		if (shuttingDown)
			throw new Error(`${what}: interrupted by shutdown, the restore owns the program scene`);

		const current = await readProgramSceneFromOBS();
		if (current.name === name) {
			if (shuttingDown)
				throw new Error(`${what}: interrupted by shutdown, the restore owns the program scene`);
			return;
		}
		last = current.name !== undefined
			? `OBS reports ${JSON.stringify(current.name)}`
			: current.error;
		await sleep(200);
	}

	throw new Error(`${what}: ${last}`);
}

function unconfirmedRestoreError (detail) {
	return new Error(
		`could not confirm the program scene is ${JSON.stringify(originalScene)} again (${detail}).\n` +
		`RESTORE BY HAND: set ${JSON.stringify(originalScene)} as the program scene in OBS.`
	);
}

// The only restore routine. Idempotent, harmless when no switch happened, and it reports
// success on nothing but OBS's own answer about the program scene.
//
// What it guarantees: the click this run dispatched has settled, or was given a bounded
// wait and may still land, and OBS reported the original scene twice with a quiet period
// between the reads. Two reads do not prove no click is still in flight; they make a late
// landing visible before the run claims success. Any read that disagrees, and every
// re-click, discards the earlier confirming read so it has to be earned again.
async function restoreIfNeeded (why) {
	if (!needsRestore || originalScene === null)
		return;
	needsRestore = false; // a second call must not click again

	console.log(`restore (${why}): program scene back to ${JSON.stringify(originalScene)}`);

	// The deadline is fixed before the settle wait, so a click that never answers eats into
	// the budget instead of extending it.
	const deadline = Date.now() + RESTORE_TIMEOUT_MS;

	if (pendingClick) {
		const inflight = pendingClick;
		if (await settleWithBound(inflight, CLICK_SETTLE_MS) === 'timeout')
			console.log(`restore: the interrupted click did not answer within ${CLICK_SETTLE_MS / 1000}s; the switch may still land`);
	}

	let last        = 'OBS gave no answer';
	let lastClickAt = 0;
	let confirming  = 0; // when OBS first reported the original scene, 0 = not yet

	while (Date.now() < deadline) {
		const current = await readProgramSceneFromOBS();

		if (current.name === originalScene) {
			if (confirming === 0) {
				confirming = Date.now();
			} else if (Date.now() - confirming >= RESTORE_QUIET_MS) {
				console.log(`PASS: OBS confirms ${JSON.stringify(originalScene)} is the program scene again (reported twice, ${Date.now() - confirming}ms apart)`);
				return;
			}
			await sleep(250);
			continue;
		}

		// A disagreement, including the interrupted switch landing late, throws the earlier
		// confirming read away: it was evidence, not confirmation.
		confirming = 0;
		last = current.name !== undefined
			? `OBS reports ${JSON.stringify(current.name)}`
			: current.error;

		if (!cdp || cdp.closed)
			throw unconfirmedRestoreError('the page is no longer reachable');

		// Re-click at most every 2s: a click already in flight when the run was interrupted
		// can land after ours, and this makes the restore the last click on the program scene.
		if (Date.now() - lastClickAt >= RESTORE_CLICK_MS) {
			lastClickAt = Date.now();
			confirming  = 0;
			let clicked;
			try {
				clicked = await evaluate(clickSceneExpression(originalScene));
			} catch (error) {
				throw unconfirmedRestoreError(`clicking the scene failed: ${error.message}`);
			}
			if (!clicked)
				throw unconfirmedRestoreError(`no rendered scene item is labelled ${JSON.stringify(originalScene)}`);
		}

		await sleep(250);
	}

	throw unconfirmedRestoreError(last);
}

async function runSceneSwitch (sceneName) {
	const before = await readProgramSceneFromOBS();
	if (before.name === undefined)
		throw new Error(`could not read the program scene from OBS (${before.error}); refusing to switch scenes`);

	originalScene = before.name;
	console.log(`OBS reports the current program scene: ${JSON.stringify(originalScene)}`);

	// A no-op configuration is a no-op even on a live rig: nothing is clicked, so the
	// on-air gate has nothing to protect and must not refuse.
	if (sceneName === originalScene) {
		console.log(`SKIP: SMOKE_SCENE ${JSON.stringify(sceneName)} is already the program scene; no switch needed.`);
		return;
	}

	const statuses = await evaluate(`(async () => {
		const [stream, record, cam] = await Promise.all([
			window.wrc.safeCall('GetStreamStatus'),
			window.wrc.safeCall('GetRecordStatus'),
			window.wrc.safeCall('GetVirtualCamStatus'),
		]);
		return { stream, record, cam };
	})()`, { awaitPromise: true });

	// Every answer must state outputActive === false. A missing field, a null response or a
	// failed call is unknown, and unknown is a refusal; this must never fail open.
	const outputs = {
		streaming:  statuses && statuses.stream ? statuses.stream.outputActive : undefined,
		recording:  statuses && statuses.record ? statuses.record.outputActive : undefined,
		virtualCam: statuses && statuses.cam ? statuses.cam.outputActive : undefined,
	};
	const unknown = Object.keys(outputs).filter(key => outputs[key] !== false && outputs[key] !== true);
	if (unknown.length)
		throw new Error(`could not read ${unknown.join(', ')} state from OBS (outputActive was not a boolean); refusing to switch scenes`);

	const active = Object.keys(outputs).filter(key => outputs[key] === true);
	if (active.length) {
		if (process.env.SMOKE_ALLOW_ON_AIR !== '1')
			throw new Error(`refusing to switch scenes while ${active.join(', ')} is active (set SMOKE_ALLOW_ON_AIR=1 to override)`);
		console.log(`WARN: switching while ${active.join(', ')} is active (SMOKE_ALLOW_ON_AIR=1)`);
	}

	const names = await evaluate(SCENE_NAMES_EXPR);
	if (!Array.isArray(names) || !names.includes(sceneName))
		throw new Error(`SMOKE_SCENE ${JSON.stringify(sceneName)} is not in the scene list; available: ${JSON.stringify(names)}`);

	// Arm the restore before dispatching the click, and keep the click itself: its
	// SetCurrentProgramScene can still be in flight when an interrupt starts the restore,
	// and the restore has to outlive it before it believes anything OBS says.
	if (shuttingDown)
		throw new Error('shutting down before the scene switch; nothing was clicked');
	needsRestore = true;

	const click = evaluate(clickSceneExpression(sceneName))
		.then(value => ({ ok: true, value }), error => ({ ok: false, error }))
		.finally(() => { if (pendingClick === click) pendingClick = null; });
	pendingClick = click;

	const outcome = await click;
	if (!outcome.ok)
		throw new Error(`could not click the scene item for ${JSON.stringify(sceneName)}: ${outcome.error.message}`);
	if (!outcome.value)
		throw new Error(`could not click the scene item for ${JSON.stringify(sceneName)}`);

	await waitForProgramScene(sceneName, 10000, `program scene did not become ${JSON.stringify(sceneName)}`);
	if (shuttingDown)
		return; // the restore owns the program scene now, and it has the last word
	console.log(`PASS: OBS confirms the program scene switched to ${JSON.stringify(sceneName)}`);
}

// --- main -------------------------------------------------------------------

// Every exit goes through finish(): it restores when this run switched, cleans up, and
// only then exits once. The watchdog and the rejection/exception handlers set the exit code
// and hand off. The signal handler exits directly on exactly one path: a genuine second
// signal, which is allowed to abandon a restore and says so in its message.
async function finish (why) {
	if (shuttingDown)
		return; // a second initiator must not restart the pass that is already exiting
	shuttingDown = true;

	// The watchdog stays armed on purpose. It cannot start a second pass (beginShutdown
	// returns while shuttingDown), but if the budget expires during this restore it sets
	// timedOut synchronously, so the restore still completes and the exit code is still 1.

	try {
		await restoreAllIfNeeded(why);
	} catch (error) {
		// restoreIfNeeded refuses to claim an unverified restore; the message names the
		// scene the operator has to put back by hand.
		console.error(`FAILED: ${error.message}`);
		if (exitCode === 0)
			exitCode = 1;
	}

	try {
		await cleanup();
	} catch (error) {
		console.error(`cleanup failed: ${error.message}`);
		if (exitCode === 0)
			exitCode = 1;
	}

	process.exit(timedOut ? 1 : exitCode);
}

function beginShutdown (code, why) {
	if (shuttingDown)
		return; // one pass only: a racing watchdog tick or rejection must not cut a restore short

	if (exitCode === 0)
		exitCode = code;
	finish(why).catch(error => {
		console.error(`shutdown failed: ${error.message}`);
		process.exit(1);
	});
}

function onSignal (signal, code) {
	signalCount++;
	const first = signalCount === 1;
	const alreadyShuttingDown = shuttingDown;

	console.error(`\nreceived ${signal}${first ? '' : ' again'}; ${needsRestore ? 'restoring the program scene and ' : ''}shutting down`);

	if (!first) {
		// Invariant: the ONLY exit permitted while a restore may be in flight is a genuine
		// second signal. This branch is reached only when signalCount reached 2, so what it
		// says is true, and it does not pretend the cleanup finished.
		console.error(`that was the second ${signal}; exiting now, any restore in flight is abandoned (cleanup may be incomplete)`);
		process.exit(timedOut ? 1 : code);
	}

	// First signal, whatever started the shutdown: this one owns the exit code but never a
	// second restore. Changing exitCode here is enough, because finish() reads it when it
	// finally exits, after the restore and cleanup that are already running.
	if (exitCode === 0)
		exitCode = code;

	if (alreadyShuttingDown) {
		// The routine restore after a successful run, or a watchdog pass, is mid-flight. It
		// is bounded by its own 15s deadline plus cleanup, so letting it finish cannot hang;
		// killing it is exactly how the rig was left on the wrong scene before.
		console.error(`a shutdown was already in flight; letting it finish the restore and cleanup, then exiting ${code}`);
		return;
	}

	beginShutdown(code, signal);
}

process.on('SIGINT',  () => onSignal('SIGINT', 130));
process.on('SIGTERM', () => onSignal('SIGTERM', 143));

// Paths that never reach the try/catch below still restore and clean up through finish().
// The error is printed first, so this does not mask what went wrong.
process.on('unhandledRejection', reason => {
	console.error(`unhandled rejection: ${(reason && reason.stack) || reason}`);
	beginShutdown(1, 'unhandled rejection');
});

process.on('uncaughtException', error => {
	console.error(`uncaught exception: ${(error && error.stack) || error}`);
	beginShutdown(1, 'uncaught exception');
});

watchdog = setTimeout(() => {
	// Decided synchronously, so a main path that finishes in the same tick cannot exit 0.
	timedOut = true;
	exitCode   = 1;
	console.error(`FAILED: the smoke run exceeded its ${BUDGET_MS / 1000}s budget.`);
	// If a shutdown is already running it owns the restore; this tick must not truncate it.
	beginShutdown(1, 'watchdog');
}, BUDGET_MS);
if (typeof watchdog.unref === 'function')
	watchdog.unref();

// --- view curation (read-only) ----------------------------------------------
//
// Seeds wr_view in the page's own storage, reloads, and checks that hiding, a manual order
// and a dashboard all reach the DOM. Identity and names come from the rows this OBS just
// rendered, never from a fixture, so the check follows whatever scene collection is loaded.

async function runCurationChecks () {
	// this can run against an operator's live browser: whatever wr_view held
	// before the check must come back, even when an assertion throws
	const previous_view = await evaluate(`localStorage.getItem('wr_view')`);

	try {
	const scenes = await evaluate(`[...document.querySelectorAll('#scene_list li.scene')].map(el => ({
		key: el.dataset.wrKey,
		name: el.querySelector('label').textContent.trim(),
	}))`);

	if (scenes.length < 2 || scenes.some(scene => !scene.key))
		throw new Error(`curation checks need at least two keyed scenes, got ${JSON.stringify(scenes.slice(0, 3))}`);

	const audio_uuid = await evaluate(`(() => {
		const row = [...document.querySelectorAll('#audio_list li.audio-item')].find(el => el.dataset.wrKey);
		return row ? row.dataset.wrKey : null;
	})()`);

	// a text source, so a dashboard can be shown to hold one and its pane to survive
	const text = await evaluate(`(() => {
		const wr = window.wr;

		if (!wr || !wr.input_kinds || !wr.input_uuids)
			return null;

		let found = null;

		wr.input_kinds.forEach((kind, name) => {
			if (found || typeof kind !== 'string' || kind.indexOf('text_') !== 0)
				return;

			const key = wr.input_uuids.get(name);

			if (key)
				found = { key: key, name: name };
		});

		return found;
	})()`);

	const hidden     = scenes[1];
	const only       = scenes[0];
	const reversed   = scenes.map(scene => scene.key).reverse();
	const first_name = scenes.find(scene => scene.key === reversed.find(key => key !== hidden.key)).name;
	const hidden_lbl = 'Hidden (' + (audio_uuid ? 2 : 1) + ')';

	const dashboard_items = [only.key].concat(text ? [text.key] : [], ['unknown:key']);

	const view = {
		v: 1,
		scenes: { hidden: [hidden.key], order: reversed },
		audio:  { hidden: audio_uuid ? [audio_uuid] : [], order: [] },
		dashboards: [ { id: 'smoke1', name: 'Smoke', items: dashboard_items } ],
		activeDashboard: null,
	};

	await evaluate(`localStorage.setItem('wr_view', ${JSON.stringify(JSON.stringify(view))})`);

	await cdp.send('Page.reload', {});
	await pass('the reloaded page reconnects', 'Boolean(window.wrc) && window.wrc.isConnected === true', 20000);
	await pass('the reloaded scene list has rows', `document.querySelectorAll('#scene_list li.scene').length > 0`, 10000);

	await pass('a hidden scene is not in the DOM',
		`![...document.querySelectorAll('#scene_list li.scene label')].map(label => label.textContent.trim()).includes(${JSON.stringify(hidden.name)})`, 10000);
	await pass('a hidden scene has no focusable row left behind',
		`![...document.querySelectorAll('#scene_list li.scene')].some(el => el.dataset.wrKey === ${JSON.stringify(hidden.key)})`, 10000);

	await pass('the stored manual order is the rendered order',
		`document.querySelectorAll('#scene_list li.scene label')[0].textContent.trim() === ${JSON.stringify(first_name)}`, 10000);

	await pass('the header counts what is hidden',
		`document.getElementById('wr_hidden_btn').textContent.trim() === ${JSON.stringify(hidden_lbl)}`, 10000);

	if (audio_uuid) {
		await pass('a hidden audio row is not in the DOM',
			`![...document.querySelectorAll('#audio_list li.audio-item')].some(el => el.dataset.wrKey === ${JSON.stringify(audio_uuid)})`, 10000);
	}

	await pass('the dashboard switcher lists the stored dashboard',
		`[...document.querySelectorAll('#wr_dashboard option')].some(option => option.textContent.trim() === 'Smoke')`, 10000);

	await evaluate(`(() => {
		const select = document.getElementById('wr_dashboard');
		select.value = 'smoke1';
		select.dispatchEvent(new Event('change'));
	})()`);

	await pass('a dashboard narrows the scene list to its items',
		`(() => {
			const labels = [...document.querySelectorAll('#scene_list li.scene label')].map(label => label.textContent.trim());
			return labels.length === 1 && labels[0] === ${JSON.stringify(only.name)};
		})()`, 10000);

	await pass('a dashboard narrows the audio list to its items',
		`document.querySelectorAll('#audio_list li.audio-item').length === 0`, 10000);

	await evaluate(`document.getElementById('wr_hidden_btn').click()`);
	await pass('the hidden panel offers a way back',
		`!document.getElementById('wr_hidden_panel').hidden &&
			document.querySelectorAll('#wr_hidden_panel .wr-panel-row .wr-panel-button').length > 0`, 10000);

	await evaluate(`document.querySelector('#wr_hidden_panel .wr-panel-row .wr-panel-button').click()`);
	await pass('a hidden item can be brought back',
		`document.getElementById('wr_hidden_btn').textContent.trim() !== ${JSON.stringify(hidden_lbl)}`, 10000);

	if (text) {
		await pass('a text pane survives a dashboard switch',
			`[...document.querySelectorAll('#source_list .source-text')].some(el => {
				const row = el.closest('li');
				return !row || !row.classList.contains('wr-view-hidden');
			})`, 10000);
	}

	await pass('a dashboard keeps a key OBS does not report',
		`(() => {
			const blob = JSON.parse(localStorage.getItem('wr_view') || 'null');
			return !!blob && blob.dashboards.some(d => d.items.includes('unknown:key'));
		})()`, 10000);

	await assertNoPageErrors();
	} finally {
		// restore, never delete: the documented mode runs against a live operator's
		// browser, whose hidden list, order and dashboards were there first
		await evaluate(`(() => {
			const value = ${JSON.stringify(previous_view)};

			if (value === null)
				localStorage.removeItem('wr_view');
			else
				localStorage.setItem('wr_view', value);

			// the page still holds the seeded copy in memory; re-read the restored
			// value so a late poll cannot write the seeded state back over it
			if (window.wr && window.wr.view)
				window.wr.view.load();
		})()`);
	}
}

// --- the click guard --------------------------------------------------------
//
// A grip press leaves exactly one click behind, and that click must not switch a
// scene. It must also not take the next real click with it: a document-wide
// window used to swallow every click in the app for 400 ms after any grip
// interaction, and a click that arrived later than that slipped through.
async function runClickGuardChecks () {
	const armed = await evaluate(`(() => {
		const wr   = window.wr;
		const rows = [...document.querySelectorAll('#scene_list li.scene')];

		if (!wr || !rows.length)
			return { error: 'no rendered scene row to click' };

		const row   = rows[0];
		const grip  = row.querySelector('.wr-grip');
		const scene = Object.values(wr.scenes).find((item) => item.el === row);

		if (!grip || !scene)
			return { error: 'the first scene row has no grip or no scene object' };

		const clicked = [];
		const probe   = { row: row, original: scene.set_scene, clicked: clicked };

		// the check must never reach OBS: record the attempt instead
		scene.set_scene = () => clicked.push(row.dataset.wrKey);
		window.__wr_click_probe = probe;

		// a synthetic pointer is never active, so capture would throw before the
		// press could arm the guard
		const capture = row.setPointerCapture;
		row.setPointerCapture = () => {};
		row.hasPointerCapture = () => false;

		const pointer = (type) => new PointerEvent(type, {
			bubbles: true, cancelable: true, pointerId: 7,
			pointerType: 'mouse', button: 0, buttons: 1,
			clientX: 4, clientY: 4,
		});

		grip.dispatchEvent(pointer('pointerdown'));

		const armed_pointer = wr.drag_click_pointer;
		const dragging      = row.classList.contains('wr-row-dragging');

		row.dispatchEvent(pointer('pointerup'));

		const still_dragging = row.classList.contains('wr-row-dragging');

		// the click a press with no move leaves behind lands on the row
		row.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: 7 }));

		const swallowed = clicked.length;

		row.setPointerCapture = capture;
		delete row.hasPointerCapture;

		return {
			armed_pointer: armed_pointer,
			dragging: dragging,
			still_dragging: still_dragging,
			swallowed: swallowed,
		};
	})()`);

	try {
		if (armed.error)
			throw new Error(armed.error);

		if (armed.armed_pointer !== 7)
			throw new Error(`a grip press did not arm the click guard (drag_click_pointer = ${JSON.stringify(armed.armed_pointer)})`);

		if (!armed.dragging || armed.still_dragging)
			throw new Error('a grip press did not start, or its release did not finish, the drag');

		if (armed.swallowed !== 0)
			throw new Error('the click a grip press leaves behind did switch a scene');

		console.log('PASS: a grip press leaves one click behind, and that click does not switch the scene');

		const rect = await evaluate(`(() => {
			const probe = window.__wr_click_probe;
			const el    = probe.row.querySelector('label') || probe.row;

			el.scrollIntoView({ block: 'center' });

			const box = el.getBoundingClientRect();
			return { x: Math.round(box.left + box.width / 2), y: Math.round(box.top + box.height / 2) };
		})()`);

		const started = Date.now();

		await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved',    x: rect.x, y: rect.y, button: 'none' });
		await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed',  x: rect.x, y: rect.y, button: 'left', clickCount: 1 });
		await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: rect.x, y: rect.y, button: 'left', clickCount: 1 });

		const elapsed     = Date.now() - started;
		const after_click = await evaluate(`window.__wr_click_probe.clicked.length`);

		if (after_click !== 1)
			throw new Error(`a click ${elapsed} ms after a finished drag did not reach the row (switches recorded: ${after_click})`);

		console.log(`PASS: a click ${elapsed} ms after a finished drag still reaches the row`);

		// the guard is spent: a later click must not be taken as well
		const after_second = await evaluate(`(() => {
			const probe = window.__wr_click_probe;

			probe.row.dispatchEvent(new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: 7 }));
			return probe.clicked.length;
		})()`);

		if (after_second !== 2)
			throw new Error(`the guard swallowed more than the one click it was armed for (switches recorded: ${after_second})`);

		console.log('PASS: the guard is spent after one click; the next one reaches the row');

		// the guard's other exits: a new press, a cancelled gesture, and an id that
		// never saw its click at all
		const lifecycle = await evaluate(`(() => {
			const wr   = window.wr;
			const probe = window.__wr_click_probe;
			const row  = probe.row;
			const grip = row.querySelector('.wr-grip');

			if (!wr || !grip)
				return { error: 'the click probe lost its row or grip' };

			const capture = row.setPointerCapture;
			row.setPointerCapture = () => {};
			row.hasPointerCapture = () => false;

			const pointer = (type, id) => new PointerEvent(type, {
				bubbles: true, cancelable: true, pointerId: id,
				pointerType: 'mouse', button: 0, buttons: 1,
				clientX: 4, clientY: 4,
			});

			// a press and its release, which arms the guard for that pointer
			const arm = (id) => {
				grip.dispatchEvent(pointer('pointerdown', id));
				row.dispatchEvent(pointer('pointerup', id));
			};
			const click = (id) => row.dispatchEvent(
				new PointerEvent('click', { bubbles: true, cancelable: true, pointerId: id }));

			const seen = () => probe.clicked.length;
			const start = seen();
			const out = {};

			// 1. a new pointerdown means the armed click never arrived
			arm(11);
			out.armed_for_press = wr.drag_click_pointer;
			document.dispatchEvent(pointer('pointerdown', 12));
			out.after_new_press = wr.drag_click_pointer;
			click(11);
			out.reached_after_press = seen() - start;

			// 2. a cancelled gesture leaves no click to swallow
			arm(21);
			out.armed_for_cancel = wr.drag_click_pointer;
			row.dispatchEvent(pointer('pointercancel', 21));
			out.after_cancel = wr.drag_click_pointer;

			// 3. armed for one pointer, an unrelated click must pass
			arm(31);
			out.armed_for_stale = wr.drag_click_pointer;
			const before_unrelated = seen();
			click(32);
			out.reached_unrelated = seen() - before_unrelated;

			// leave nothing armed for whatever runs next
			document.dispatchEvent(pointer('pointerdown', 0));

			row.setPointerCapture = capture;
			delete row.hasPointerCapture;

			return out;
		})()`);

		if (lifecycle.error)
			throw new Error(lifecycle.error);

		if (lifecycle.armed_for_press !== 11 || lifecycle.after_new_press !== null)
			throw new Error(`a new pointerdown did not disarm the click guard ` +
				`(armed ${JSON.stringify(lifecycle.armed_for_press)}, after ${JSON.stringify(lifecycle.after_new_press)})`);

		if (lifecycle.reached_after_press !== 1)
			throw new Error(`the click after a disarming press did not reach the row ` +
				`(switches recorded: ${lifecycle.reached_after_press})`);

		if (lifecycle.armed_for_cancel !== 21 || lifecycle.after_cancel !== null)
			throw new Error(`a pointercancel did not disarm the click guard ` +
				`(armed ${JSON.stringify(lifecycle.armed_for_cancel)}, after ${JSON.stringify(lifecycle.after_cancel)})`);

		if (lifecycle.armed_for_stale !== 31 || lifecycle.reached_unrelated !== 1)
			throw new Error(`an armed id swallowed an unrelated click ` +
				`(armed ${JSON.stringify(lifecycle.armed_for_stale)}, reached ${lifecycle.reached_unrelated})`);

		console.log('PASS: a new press and a cancel both disarm the guard; an armed id swallows only its own click');
	} finally {
		// leave the page as it was found: the stub must not outlive this check
		await evaluate(`(() => {
			const probe = window.__wr_click_probe;

			if (!probe)
				return;

			const scene = Object.values(window.wr.scenes).find((item) => item.el === probe.row);

			if (scene && probe.original)
				scene.set_scene = probe.original;
			else if (scene)
				delete scene.set_scene;

			delete window.__wr_click_probe;
		})()`);
	}
}

// --- CtrlBox surface / tally / lock checks (L9) -----------------------------

let previewRestore = null;

async function restoreAllIfNeeded (why) {
	let previewError = null;

	try {
		await restorePreviewIfNeeded(why);
	} catch (error) {
		previewError = error;
	}

	try {
		await restoreIfNeeded(why);
	} catch (error) {
		if (!previewError)
			previewError = error;
	}

	if (previewError)
		throw previewError;
}

async function readPreviewSceneFromOBS () {
	if (!cdp || cdp.closed)
		return { error: 'the page is no longer reachable' };

	try {
		const answer = await evaluate(`(async () => {
			try {
				if (!window.wrc || typeof window.wrc.call !== 'function')
					return { error: 'window.wrc.call is not available' };
				const res = await window.wrc.call('GetCurrentPreviewScene', {});
				const name = res && (res.currentPreviewSceneName || res.sceneName);
				if (typeof name !== 'string' || name === '')
					return { error: 'GetCurrentPreviewScene answered without a preview scene name' };
				return { name };
			} catch (error) {
				return { error: String((error && error.message) || error) };
			}
		})()`, { awaitPromise: true, timeoutMs: 5000 });
		return answer || { error: 'GetCurrentPreviewScene gave no answer' };
	} catch (error) {
		return { error: error.message };
	}
}

async function readStudioModeFromOBS () {
	if (!cdp || cdp.closed)
		return { error: 'the page is no longer reachable' };

	try {
		const answer = await evaluate(`(async () => {
			try {
				if (!window.wrc || typeof window.wrc.call !== 'function')
					return { error: 'window.wrc.call is not available' };
				const res = await window.wrc.call('GetStudioModeEnabled', {});
				return { enabled: !!(res && res.studioModeEnabled) };
			} catch (error) {
				return { error: String((error && error.message) || error) };
			}
		})()`, { awaitPromise: true, timeoutMs: 5000 });
		return answer || { error: 'GetStudioModeEnabled gave no answer' };
	} catch (error) {
		return { error: error.message };
	}
}

async function setStudioModeFromOBS (enabled) {
	try {
		const answer = await evaluate(`(async () => {
			try {
				if (!window.wrc || typeof window.wrc.call !== 'function')
					return { error: 'window.wrc.call is not available' };
				await window.wrc.call('SetStudioModeEnabled', { studioModeEnabled: ${enabled ? 'true' : 'false'} });
				return { ok: true };
			} catch (error) {
				return { error: String((error && error.message) || error) };
			}
		})()`, { awaitPromise: true, timeoutMs: 5000 });
		return answer || { error: 'SetStudioModeEnabled gave no answer' };
	} catch (error) {
		return { error: error.message };
	}
}

async function waitForStudioMode (enabled, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	let last = null;

	while (Date.now() < deadline) {
		const current = await readStudioModeFromOBS();
		last = current;
		if (current.enabled === enabled)
			return current;
		await sleep(150);
	}

	throw new Error(`OBS studio mode did not become ${enabled} (${last && (last.error || `OBS reports ${last.enabled}`)})`);
}

async function setPreviewSceneFromOBS (sceneName) {
	try {
		const answer = await evaluate(`(async () => {
			try {
				if (!window.wrc || typeof window.wrc.call !== 'function')
					return { error: 'window.wrc.call is not available' };
				await window.wrc.call('SetCurrentPreviewScene', { sceneName: ${JSON.stringify(sceneName)} });
				return { ok: true };
			} catch (error) {
				return { error: String((error && error.message) || error) };
			}
		})()`, { awaitPromise: true, timeoutMs: 5000 });
		return answer || { error: 'SetCurrentPreviewScene gave no answer' };
	} catch (error) {
		return { error: error.message };
	}
}

async function waitForPreviewScene (sceneName, timeoutMs = 5000) {
	const deadline = Date.now() + timeoutMs;
	let last = null;

	while (Date.now() < deadline) {
		const current = await readPreviewSceneFromOBS();
		last = current;
		if (current.name === sceneName)
			return current;
		await sleep(150);
	}

	throw new Error(`OBS preview scene did not become ${JSON.stringify(sceneName)} (${last && (last.error || `OBS reports ${JSON.stringify(last.name)}`)})`);
}

async function restorePreviewIfNeeded (why) {
	if (!previewRestore)
		return;

	const { original, studioModeOriginal, programOriginal } = previewRestore;
	previewRestore = null;
	const problems = [];

	if (typeof original === 'string') {
		console.log(`restoring preview scene to ${JSON.stringify(original)} (${why})`);
		let last = 'OBS did not confirm';
		let previewRestored = false;
		for (let attempt = 0; attempt < 12; attempt++) {
			const current = await readPreviewSceneFromOBS();
			if (current.name === original) {
				previewRestored = true;
				break;
			}
			last = current.error || `OBS reports ${JSON.stringify(current.name)}`;
			const set = await setPreviewSceneFromOBS(original);
			if (set && set.error)
				last = set.error;
			await sleep(250);
		}
		if (previewRestored)
			console.log(`PASS: OBS confirms ${JSON.stringify(original)} is the preview scene again`);
		else
			problems.push(`preview scene is not ${JSON.stringify(original)} (${last})`);
	}

	if (studioModeOriginal === false) {
		let last = 'OBS did not confirm';
		let off = false;
		for (let attempt = 0; attempt < 12; attempt++) {
			const set = await setStudioModeFromOBS(false);
			if (set && set.error)
				last = set.error;
			const current = await readStudioModeFromOBS();
			if (current.enabled === false) {
				off = true;
				break;
			}
			last = current.error || `OBS reports studio mode ${current.enabled}`;
			await sleep(250);
		}
		if (off)
			console.log('PASS: OBS confirms studio mode is disabled again');
		else
			problems.push(`studio mode is still enabled (${last})`);
	} else if (studioModeOriginal === true) {
		const current = await readStudioModeFromOBS();
		if (current.enabled !== true)
			problems.push(`studio mode should still be enabled (${current.error || `OBS reports ${current.enabled}`})`);
	}

	if (typeof programOriginal === 'string') {
		const program = await readProgramSceneFromOBS();
		if (program.name !== programOriginal)
			problems.push(`program scene changed to ${program.error || JSON.stringify(program.name)} (expected ${JSON.stringify(programOriginal)})`);
		else
			console.log(`PASS: OBS confirms the program scene was never changed (${JSON.stringify(programOriginal)})`);
	}

	if (problems.length) {
		throw new Error(
			`could not restore OBS state: ${problems.join('; ')}.\n` +
			'RESTORE BY HAND in OBS: set the preview scene and studio mode back to their original values.'
		);
	}
}

const BOX_HELPERS = `(() => {
	if (window.__l9) return true;
	window.__l9 = {
		center (sel, index = 0) {
			const list = document.querySelectorAll(sel);
			const el = list[index];
			if (!el) return null;
			if (el.scrollIntoView) el.scrollIntoView({ block: 'center', inline: 'center' });
			const r = el.getBoundingClientRect();
			if (!r || r.width <= 0 || r.height <= 0) return null;
			return { x: r.left + r.width / 2, y: r.top + r.height / 2, width: r.width, height: r.height };
		},
		tile (id) {
			const app = window.ctrlbox && window.ctrlbox.surfaceApp;
			const page = app && app.page;
			const t = page && (page.tiles || []).find(x => x.id === id);
			if (!t) return null;
			return {
				id: t.id, x: t.x, y: t.y, w: t.w, h: t.h, label: t.label,
				safety: t.safety || {}, actions: t.actions || {},
			};
		},
		storedTile (id) {
			try {
				const raw = localStorage.getItem('ctrlbox.surfaces');
				if (!raw) return null;
				const doc = JSON.parse(raw);
				for (const profile of doc.profiles || []) {
					for (const page of profile.pages || []) {
						for (const t of page.tiles || []) {
							if (t.id !== id) continue;
							return {
								id: t.id, x: t.x, y: t.y, w: t.w, h: t.h, label: t.label,
								lockable: !!(t.safety && t.safety.lockable),
								actions: t.actions || {}, pageId: page.id,
							};
						}
					}
				}
				return null;
			} catch (error) {
				return null;
			}
		},
	};
	return true;
})()`;

async function installBoxHelpers () {
	await evaluate(BOX_HELPERS);
}

async function cdpClickPoint (point) {
	await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: point.x, y: point.y, button: 'none', buttons: 0 });
	await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: point.x, y: point.y, button: 'left', buttons: 1, clickCount: 1 });
	await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: point.x, y: point.y, button: 'left', buttons: 0, clickCount: 1 });
}

async function boxClick (selector, index = 0) {
	await installBoxHelpers();
	const point = await evaluate(`window.__l9.center(${JSON.stringify(selector)}, ${Number(index) || 0})`);
	if (!point)
		throw new Error(`CtrlBox check could not find a visible element for ${selector}${index ? ` [${index}]` : ''}`);
	await cdpClickPoint(point);
	await sleep(60);
}

async function cdpDrag (start, end, steps = 8) {
	await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: start.x, y: start.y, button: 'none', buttons: 0 });
	await sleep(30);
	await cdp.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: start.x, y: start.y, button: 'left', buttons: 1, clickCount: 1 });
	await sleep(40);
	for (let i = 1; i <= steps; i++) {
		const x = start.x + (end.x - start.x) * i / steps;
		const y = start.y + (end.y - start.y) * i / steps;
		await cdp.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'left', buttons: 1 });
		await sleep(25);
	}
	await cdp.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: end.x, y: end.y, button: 'left', buttons: 0, clickCount: 1 });
	await sleep(150);
}

async function cdpKeyPress (key) {
	const codes = {
		ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40,
		Enter: 13, Escape: 27,
	};
	const vk = codes[key] || 0;
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
	await sleep(40);
	await cdp.send('Input.dispatchKeyEvent', { type: 'keyUp', key, code: key, windowsVirtualKeyCode: vk, nativeVirtualKeyCode: vk });
	await sleep(80);
}

async function installWrcSpy () {
	return evaluate(`(() => {
		const w = window.wrc;
		if (!w || typeof w.call !== 'function') return false;
		if (window.__l9_wrcSpy) return true;
		const hadOwn = Object.prototype.hasOwnProperty.call(w, 'call');
		const prev = w.call;
		const bound = prev.bind(w);
		window.__l9_wrcCalls = [];
		w.call = function (type, data) {
			const entry = { type: String(type), data: data === undefined ? null : data, ok: null, error: null };
			window.__l9_wrcCalls.push(entry);
			const result = bound(type, data);
			if (result && typeof result.then === 'function') {
				result.then(
					() => { entry.ok = true; },
					(error) => { entry.ok = false; entry.error = String((error && error.message) || error); }
				);
			}
			return result;
		};
		window.__l9_wrcSpy = { hadOwn, prev };
		return true;
	})()`);
}

async function removeWrcSpy () {
	try {
		await evaluate(`(() => {
			const spy = window.__l9_wrcSpy;
			const w = window.wrc;
			if (spy && w) {
				if (spy.hadOwn) w.call = spy.prev;
				else delete w.call;
			}
			delete window.__l9_wrcSpy;
			return true;
		})()`);
	} catch (error) { /* page may be gone */ }
}

function previewCallExpression (targetScene) {
	return `(window.__l9_wrcCalls || []).some((c) => c.type === 'SetCurrentPreviewScene' && c.data && c.data.sceneName === ${JSON.stringify(targetScene)} && c.ok === true)`;
}

async function runCtrlBoxChecks (pageUrl) {
	// Wider desktop viewport so the builder shows palette + canvas + inspector side by side.
	await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 1000, deviceScaleFactor: 1, mobile: false });

	// 1. ?mode=surface mounts the builder.
	await cdp.send('Page.navigate', { url: pageUrl + '?mode=surface' });
	await pass('?mode=surface mounts the CtrlBox surface builder (palette + canvas)', `Boolean(window.ctrlbox) && Boolean(window.ctrlbox.surfaceApp) && document.body.classList.contains('cb-mode-surface') && Boolean(document.querySelector('#cb_surface .cb-palette')) && Boolean(document.querySelector('#cb_surface .cb-surface'))`, 15000);
	await installBoxHelpers();

	await boxClick('#cb_btn_edit');
	await pass('Edit mode exposes the tile palette and inspector', `window.ctrlbox.surfaceApp.editing === true && Boolean(document.querySelector('#cb_surface .cb-palette__item[data-item-id="button"]')) && Boolean(document.querySelector('#cb_surface .cb-inspector')) && document.querySelectorAll('#cb_surface .cb-surface .cb-tile').length > 0`, 5000);

	// 2. Add a Button from the palette.
	const beforeIds = await evaluate(`window.ctrlbox.surfaceApp.page.tiles.map((t) => t.id)`);
	await boxClick('#cb_surface .cb-palette__item[data-item-id="button"]');
	await pass('clicking the palette Button adds and selects a tile', `(() => {
		const app = window.ctrlbox.surfaceApp;
		const page = app.page;
		const before = new Set(${JSON.stringify(beforeIds)});
		const added = page.tiles.find((t) => !before.has(t.id));
		if (!added) return false;
		const el = document.querySelector('.cb-tile[data-tile-id="' + added.id + '"]');
		return !!el && app.selectedId === added.id && el.getBoundingClientRect().width > 0;
	})()`, 5000);
	const added = await evaluate(`(() => {
		const app = window.ctrlbox.surfaceApp;
		const page = app.page;
		const before = new Set(${JSON.stringify(beforeIds)});
		const t = page.tiles.find((x) => !before.has(x.id));
		return t ? { id: t.id, x: t.x, y: t.y, w: t.w, h: t.h } : null;
	})()`);
	if (!added)
		throw new Error('palette add did not produce a new tile');
	const tileSel = `.cb-tile[data-tile-id="${added.id}"]`;

	const storedAfterAdd = await evaluate(`window.__l9.storedTile(${JSON.stringify(added.id)})`);
	if (!storedAfterAdd || storedAfterAdd.x !== added.x || storedAfterAdd.y !== added.y)
		throw new Error(`added tile ${added.id} was not persisted to localStorage ctrlbox.surfaces at (${added.x},${added.y})`);
	console.log(`PASS: added tile ${added.id} persisted to localStorage ctrlbox.surfaces`);

	// 3. Move it with a pointer drag, with keyboard nudge as the headless fallback.
	const dragPlan = await evaluate(`(() => {
		const app = window.ctrlbox.surfaceApp;
		const page = app.page;
		const t = page.tiles.find((x) => x.id === ${JSON.stringify(added.id)});
		const surf = document.querySelector('#cb_surface .cb-surface');
		if (!t || !surf) return { error: 'missing tile or surface' };
		surf.scrollIntoView({ block: 'center', inline: 'center' });
		const rect = surf.getBoundingClientRect();
		const cols = Math.max(1, Math.floor(Number(page.grid.cols) || 12));
		const gap = Math.max(0, Number(page.grid.gap) || 0);
		const rowH = Math.max(1, Number(page.grid.rowH) || 64);
		const cellW = (rect.width - gap * (cols - 1)) / cols;
		if (!(cellW > 0)) return { error: 'surface has zero grid width (' + rect.width + ')' };
		const point = (cx, cy) => ({
			x: rect.left + cx * (cellW + gap) + cellW / 2,
			y: rect.top + cy * (rowH + gap) + rowH / 2,
		});
		const overlaps = (nx, ny) => page.tiles.some((o) => o.id !== t.id && o.x < nx + t.w && o.x + o.w > nx && o.y < ny + t.h && o.y + o.h > ny);
		let best = null;
		for (let dy = -3; dy <= 3; dy++) {
			for (let dx = -3; dx <= 3; dx++) {
				if (!dx && !dy) continue;
				const nx = t.x + dx;
				const ny = t.y + dy;
				if (nx < 0 || ny < 0 || nx + t.w > cols) continue;
				if (overlaps(nx, ny)) continue;
				const d = Math.abs(dx) + Math.abs(dy);
				if (!best || d < best.d) best = { dx, dy, nx, ny, d };
			}
		}
		if (!best) return { error: 'no free destination cell' };
		return { start: point(t.x, t.y), end: point(best.nx, best.ny), target: { x: best.nx, y: best.ny }, from: { x: t.x, y: t.y } };
	})()`);
	if (!dragPlan || dragPlan.error)
		throw new Error(`could not plan tile move: ${dragPlan && dragPlan.error}`);

	let targetCell = dragPlan.target;
	let moveMethod = 'pointer drag';
	let moved = null;

	await cdpDrag(dragPlan.start, dragPlan.end);
	moved = await evaluate(`window.__l9.tile(${JSON.stringify(added.id)})`);
	let movedOk = !!moved && moved.x === targetCell.x && moved.y === targetCell.y;

	if (!movedOk) {
		console.log('NOTE: pointer drag did not move the tile in headless Chrome; trying the keyboard nudge fallback');
		const nudge = await evaluate(`(() => {
			const app = window.ctrlbox.surfaceApp;
			const tile = app.page.tiles.find((x) => x.id === ${JSON.stringify(added.id)});
			const el = document.querySelector(${JSON.stringify(tileSel)});
			if (!app.editing || !tile || !el) return { error: 'not in edit mode or tile missing' };
			el.focus();
			const cols = Math.max(1, Math.floor(Number(app.page.grid.cols) || 12));
			const dirs = [['ArrowRight', 1, 0], ['ArrowDown', 0, 1], ['ArrowLeft', -1, 0], ['ArrowUp', 0, -1]];
			for (const [key, dx, dy] of dirs) {
				const nx = tile.x + dx;
				const ny = tile.y + dy;
				if (nx < 0 || ny < 0 || nx + tile.w > cols) continue;
				const hit = app.page.tiles.some((o) => o.id !== tile.id && o.x < nx + tile.w && o.x + o.w > nx && o.y < ny + tile.h && o.y + o.h > ny);
				if (hit) continue;
				return { key, target: { x: nx, y: ny }, from: { x: tile.x, y: tile.y } };
			}
			return { error: 'no adjacent free cell' };
		})()`);
		if (!nudge || nudge.error)
			throw new Error(`pointer drag did not move the tile and keyboard fallback is unavailable: ${nudge && nudge.error}`);
		await cdpKeyPress(nudge.key);
		moved = await evaluate(`window.__l9.tile(${JSON.stringify(added.id)})`);
		targetCell = nudge.target;
		movedOk = !!moved && moved.x === targetCell.x && moved.y === targetCell.y;
		if (!movedOk)
			throw new Error(`keyboard nudge (${nudge.key}) did not move tile ${added.id}: expected (${targetCell.x},${targetCell.y}), got ${moved ? `(${moved.x},${moved.y})` : 'missing'}`);
		moveMethod = 'keyboard nudge';
	}

	await pass(`${moveMethod} moves the tile to a free cell and persists it to localStorage ctrlbox.surfaces`, `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		const s = window.__l9.storedTile(${JSON.stringify(added.id)});
		return !!t && !!s && t.x === ${targetCell.x} && t.y === ${targetCell.y} && s.x === ${targetCell.x} && s.y === ${targetCell.y} && (t.x !== ${added.x} || t.y !== ${added.y});
	})()`, 4000);

	// 4. Undo reverts the move.
	await boxClick('#cb_surface .cb-pagebar__undo');
	await pass('undo control reverts the tile move in the store and localStorage', `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		const s = window.__l9.storedTile(${JSON.stringify(added.id)});
		return !!t && !!s && t.x === ${added.x} && t.y === ${added.y} && s.x === ${added.x} && s.y === ${added.y};
	})()`, 4000);

	await boxClick('#cb_surface .cb-pagebar__redo');
	await pass('redo restores the moved position before the persistence reload', `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		const s = window.__l9.storedTile(${JSON.stringify(added.id)});
		return !!t && !!s && t.x === ${targetCell.x} && t.y === ${targetCell.y} && s.x === ${targetCell.x} && s.y === ${targetCell.y};
	})()`, 4000);

	// 5. Reload and confirm persistence from localStorage.
	await evaluate(`window.__l9_reload_marker = 'old'`);
	await cdp.send('Page.reload', { ignoreCache: true });
	await pass('after reload ?mode=surface boots the builder again', `!window.__l9_reload_marker && Boolean(window.ctrlbox && window.ctrlbox.surfaceApp) && document.body.classList.contains('cb-mode-surface') && Boolean(document.querySelector('#cb_surface .cb-surface'))`, 15000);
	await installBoxHelpers();
	await pass('reload keeps the added tile and its moved position from localStorage ctrlbox.surfaces', `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		const s = window.__l9.storedTile(${JSON.stringify(added.id)});
		const el = document.querySelector(${JSON.stringify(tileSel)});
		return !!t && !!s && !!el && t.x === ${targetCell.x} && t.y === ${targetCell.y} && s.x === ${targetCell.x} && s.y === ${targetCell.y} && el.getBoundingClientRect().width > 0;
	})()`, 5000);

	// 6. Inspector: bind scene.preview (never program), Test in edit mode, run in run mode.
	await boxClick('#cb_btn_edit');
	await pass('edit mode re-enables the builder after reload', `window.ctrlbox.surfaceApp.editing === true && Boolean(document.querySelector('#cb_surface .cb-palette'))`, 3000);
	await boxClick(tileSel);
	await pass('clicking the persisted tile selects it and opens the Inspector', `window.ctrlbox.surfaceApp.selectedId === ${JSON.stringify(added.id)} && Boolean(document.querySelector('#cb_surface .cb-inspector .cb-inspector__tab')) && !document.querySelector('#cb_surface .cb-inspector .cb-inspector__empty')`, 3000);
	await boxClick('#cb_surface .cb-inspector__tab[data-tab="action"]');
	await pass('Inspector Action tab shows the action form', `Boolean(document.querySelector('#cb_surface .cb-inspector select[aria-label="Action type"]'))`, 3000);

	const actionFormReady = await evaluate(`(() => {
		const sel = document.querySelector('#cb_surface .cb-inspector select[aria-label="Action type"]');
		if (!sel) return { error: 'no Action type select' };
		if (![...sel.options].some((o) => o.value === 'scene.preview')) return { error: 'scene.preview option missing' };
		sel.value = 'scene.preview';
		sel.dispatchEvent(new Event('change', { bubbles: true }));
		return { ok: true };
	})()`);
	if (!actionFormReady || actionFormReady.error)
		throw new Error(`could not choose scene.preview in the Inspector: ${actionFormReady && actionFormReady.error}`);
	await pass('Inspector shows the scene.preview sceneName parameter', `Boolean(document.querySelector('#cb_surface .cb-inspector [data-param="sceneName"]'))`, 3000);

	// The ?mode=surface navigation is a fresh page load, so allow the 1 s autoconnect to finish.
	await pass('surface page reconnects to OBS before the preview action checks', `window.wrc.isConnected === true`, 20000);

	const originalProgram = await readProgramSceneFromOBS();
	if (!originalProgram || originalProgram.name === undefined)
		throw new Error(`could not read the program scene from OBS (${originalProgram && originalProgram.error}); refusing to run scene.preview`);
	const originalStudio = await readStudioModeFromOBS();
	if (!originalStudio || originalStudio.error || typeof originalStudio.enabled !== 'boolean')
		throw new Error(`could not read studio mode from OBS (${originalStudio && (originalStudio.error || 'no answer')}); refusing to run scene.preview`);
	if (originalStudio.enabled === false) {
		previewRestore = { original: null, studioModeOriginal: false, programOriginal: originalProgram.name };
		const enabled = await setStudioModeFromOBS(true);
		if (!enabled || enabled.error)
			throw new Error(`could not enable studio mode for the scene.preview check (${enabled && enabled.error})`);
		await waitForStudioMode(true, 5000);
		console.log('NOTE: OBS studio mode was disabled; enabled temporarily for the scene.preview check (program output untouched)');
	}
	const originalPreview = await readPreviewSceneFromOBS();
	if (!originalPreview || originalPreview.name === undefined) {
		if (!previewRestore)
			previewRestore = { original: null, studioModeOriginal: originalStudio.enabled, programOriginal: originalProgram.name };
		throw new Error(`could not read the preview scene from OBS (${originalPreview && originalPreview.error}); refusing to run scene.preview`);
	}
	previewRestore = { original: originalPreview.name, studioModeOriginal: originalStudio.enabled, programOriginal: originalProgram.name };
	const sceneListAnswer = await evaluate(`(async () => {
		try {
			const res = await window.wrc.call('GetSceneList', {});
			const names = (res && Array.isArray(res.scenes) ? res.scenes : []).map((s) => s && s.sceneName).filter((n) => typeof n === 'string');
			return { scenes: names };
		} catch (error) {
			return { error: String((error && error.message) || error) };
		}
	})()`, { awaitPromise: true, timeoutMs: 5000 });
	if (!sceneListAnswer || sceneListAnswer.error)
		throw new Error(`could not list OBS scenes for the preview action: ${sceneListAnswer && sceneListAnswer.error}`);
	const targetScene = (sceneListAnswer.scenes || []).find((name) => name !== originalPreview.name) || originalPreview.name;
	console.log(`preview check: original=${JSON.stringify(originalPreview.name)} target=${JSON.stringify(targetScene)} studioMode=${originalStudio.enabled}`);

	const filled = await evaluate(`(() => {
		const input = document.querySelector('#cb_surface .cb-inspector [data-param="sceneName"]');
		if (!input) return false;
		input.value = ${JSON.stringify(targetScene)};
		input.dispatchEvent(new Event('input', { bubbles: true }));
		input.dispatchEvent(new Event('change', { bubbles: true }));
		return input.value === ${JSON.stringify(targetScene)};
	})()`);
	if (!filled)
		throw new Error('could not fill the Inspector sceneName parameter');
	await boxClick('#cb_surface .cb-inspector__form .cb-btn--primary');
	await pass('Inspector Add action stores obs scene.preview on the tile', `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		const list = t && t.actions && t.actions.press;
		return Array.isArray(list) && list.some((a) => a && a.adapter === 'obs' && a.type === 'scene.preview' && a.params && a.params.sceneName === ${JSON.stringify(targetScene)});
	})()`, 4000);

	// Make the tile lockable via the Safety tab so the lock check covers a lockable action.
	await boxClick('#cb_surface .cb-inspector__tab[data-tab="safety"]');
	await pass('Inspector Safety tab shows the Lockable checkbox', `(() => {
		const fields = [...document.querySelectorAll('#cb_surface .cb-inspector .cb-field')];
		return fields.some((f) => {
			const label = f.querySelector('.cb-field__label');
			return !!label && label.textContent.trim() === 'Lockable' && !!f.querySelector('input[type="checkbox"]');
		});
	})()`, 3000);
	const lockTicked = await evaluate(`(() => {
		const fields = [...document.querySelectorAll('#cb_surface .cb-inspector .cb-field')];
		const field = fields.find((f) => {
			const label = f.querySelector('.cb-field__label');
			return !!label && label.textContent.trim() === 'Lockable';
		});
		const box = field && field.querySelector('input[type="checkbox"]');
		if (!box) return { error: 'no Lockable checkbox' };
		if (!box.checked) box.click();
		return { checked: box.checked };
	})()`);
	if (!lockTicked || lockTicked.error || !lockTicked.checked)
		throw new Error(`could not tick the Lockable checkbox: ${lockTicked && lockTicked.error}`);
	await pass('tile is stored with safety.lockable=true', `(() => {
		const t = window.__l9.tile(${JSON.stringify(added.id)});
		return !!t && !!t.safety && t.safety.lockable === true;
	})()`, 3000);

	const spyInstalled = await installWrcSpy();
	if (!spyInstalled)
		throw new Error('could not install the window.wrc.call spy for action execution checks');

	// Edit-mode Test button path.
	await boxClick('#cb_surface .cb-inspector__test');
	await pass('Inspector Test button runs the bound scene.preview action through OBS', previewCallExpression(targetScene), 8000);
	if (targetScene !== originalPreview.name) {
		await waitForPreviewScene(targetScene, 5000);
		console.log(`PASS: OBS reports preview scene ${JSON.stringify(targetScene)} after the Inspector Test`);
	}

	// Run mode tile click.
	await boxClick('#cb_btn_edit');
	await pass('leaving edit mode returns the surface to run mode', `window.ctrlbox.surfaceApp.editing === false && document.querySelector('#cb_surface .cb-surface').dataset.editing === 'false' && Boolean(document.querySelector(${JSON.stringify(tileSel + ' .cb-tile__hit')}))`, 3000);
	await evaluate(`window.__l9_wrcCalls = []`);
	await boxClick(tileSel + ' .cb-tile__hit');
	await pass('run mode tile click executes the bound scene.preview action', previewCallExpression(targetScene), 8000);
	if (targetScene !== originalPreview.name) {
		await waitForPreviewScene(targetScene, 5000);
		console.log(`PASS: OBS reports preview scene ${JSON.stringify(targetScene)} after the run-mode tile click`);
	} else {
		const stayed = await readPreviewSceneFromOBS();
		if (stayed.name !== originalPreview.name)
			throw new Error(`preview scene changed unexpectedly (${stayed.error || JSON.stringify(stayed.name)}); expected ${JSON.stringify(originalPreview.name)}`);
		console.log(`PASS: preview scene stayed ${JSON.stringify(originalPreview.name)} (only one scene available as a safe target)`);
	}

	// 7. Lock: clicking a lockable tile must not execute its action; unlock restores.
	await evaluate(`window.__l9_wrcCalls = []`);
	await boxClick('#cb_btn_lock');
	await pass('Lock button locks the surface and marks the lockable tile locked', `window.ctrlbox.settings.doc.lock === true && window.ctrlbox.surfaceApp.locked === true && document.getElementById('cb_btn_lock').getAttribute('aria-pressed') === 'true' && document.querySelector(${JSON.stringify(tileSel)}).dataset.state === 'locked'`, 3000);
	await boxClick(tileSel + ' .cb-tile__hit');
	await sleep(400);
	await pass('locked tile click does not execute the bound action', `(window.__l9_wrcCalls || []).filter((c) => c.type === 'SetCurrentPreviewScene').length === 0`, 1500);
	if (targetScene !== originalPreview.name) {
		const whileLocked = await readPreviewSceneFromOBS();
		if (whileLocked.name !== targetScene)
			throw new Error(`preview scene changed while locked: expected ${JSON.stringify(targetScene)}, OBS reports ${whileLocked.error || JSON.stringify(whileLocked.name)}`);
		console.log(`PASS: OBS preview stayed ${JSON.stringify(targetScene)} while the tile was locked`);
	}

	await boxClick('#cb_btn_lock');
	await pass('unlock button restores unlocked state', `window.ctrlbox.settings.doc.lock === false && window.ctrlbox.surfaceApp.locked === false && document.getElementById('cb_btn_lock').getAttribute('aria-pressed') === 'false'`, 3000);
	await evaluate(`window.__l9_wrcCalls = []`);
	await boxClick(tileSel + ' .cb-tile__hit');
	await pass('after unlock the tile click executes the bound action again', previewCallExpression(targetScene), 8000);
	if (targetScene !== originalPreview.name) {
		await waitForPreviewScene(targetScene, 5000);
		console.log(`PASS: OBS reports preview scene ${JSON.stringify(targetScene)} after the unlocked tile click`);
	} else {
		const afterUnlocked = await readPreviewSceneFromOBS();
		if (afterUnlocked.name !== originalPreview.name)
			throw new Error(`preview scene changed unexpectedly after unlock (${afterUnlocked.error || JSON.stringify(afterUnlocked.name)})`);
		console.log(`PASS: preview scene stayed ${JSON.stringify(originalPreview.name)} after the unlocked tile click`);
	}
	await removeWrcSpy();
	await restorePreviewIfNeeded('after preview action and lock checks');

	// 8. Tally view: renders and shows neutral / No signal while disconnected.
	const tallyName = 'L9 Tally Check';
	await cdp.send('Page.navigate', { url: pageUrl + '?tally=' + encodeURIComponent(tallyName) + '&password=' });
	await pass('?tally=NAME renders the target tally in neutral No signal state while disconnected', `(() => {
		const section = document.getElementById('cb_tally');
		const root = section && section.querySelector('.cb-tally');
		if (!section || section.hidden || !root) return false;
		if (!window.ctrlbox || !window.ctrlbox.tally) return false;
		if (document.body.classList.contains('cb-mode-surface')) return false;
		if (!document.body.classList.contains('cb-mode-tally')) return false;
		const text = root.textContent || '';
		const nameEl = root.querySelector('.cb-tally__name');
		if (!nameEl || !text.includes(${JSON.stringify(tallyName)})) return false;
		return root.dataset.state === 'nosignal' && root.dataset.connected === 'false' &&
			root.classList.contains('cb-tally--nosignal') &&
			!root.classList.contains('cb-tally--program') && !root.classList.contains('cb-tally--preview') &&
			/NO SIGNAL|No signal/i.test(text) && /Reconnecting/i.test(text);
	})()`, 15000);

	// 9. Endpoints dialog: no local CtrlBox server -> proxy endpoints unavailable.
	await cdp.send('Page.navigate', { url: pageUrl + '?mode=remote' });
	await pass('?mode=remote reloads before the Endpoints dialog checks', `Boolean(window.ctrlbox) && Boolean(document.getElementById('cb_endpoints_btn')) && document.body.classList.contains('cb-mode-remote')`, 15000);
	await boxClick('#cb_endpoints_btn');
	await pass('Endpoints dialog opens and reports CtrlBox server not running (proxy endpoints unavailable)', `(() => {
		const panel = document.getElementById('cb_endpoints_panel');
		const btn = document.getElementById('cb_endpoints_btn');
		if (!panel || panel.hidden || !btn) return false;
		if (btn.getAttribute('aria-expanded') !== 'true') return false;
		if (panel.getAttribute('role') !== 'dialog') return false;
		if (panel.dataset.serverAvailable !== 'false') return false;
		const banner = panel.querySelector('.cb-ep-health');
		const text = panel.textContent || '';
		return !!banner && banner.classList.contains('cb-ep-health--unavailable') &&
			/CtrlBox server not running — proxy endpoints unavailable/.test(text);
	})()`, 10000);
	await boxClick('#cb_endpoints_panel button[data-preset-id="shockbox"]');
	await pass('importing ShockBox preset adds a proxy endpoint row marked unavailable/greyed', `(() => {
		const panel = document.getElementById('cb_endpoints_panel');
		const row = panel && panel.querySelector('[data-endpoint-id="shockbox"]');
		if (!row) return false;
		if (row.dataset.available !== 'false') return false;
		if (!row.classList.contains('cb-ep-row--unavailable')) return false;
		const badge = row.querySelector('.cb-ep-badge');
		if (!badge || !badge.classList.contains('cb-ep-badge--unavailable')) return false;
		if (!/proxy · unavailable/.test(badge.textContent || '')) return false;
		if (!/proxy endpoint disabled/.test(row.textContent || '')) return false;
		return !!row.querySelector('button[aria-label^="Remove endpoint"]');
	})()`, 5000);
	const storedShock = await evaluate(`Boolean((window.ctrlbox.settings.doc.endpoints || []).some((ep) => ep && ep.id === 'shockbox' && ep.via === 'proxy'))`);
	if (!storedShock)
		throw new Error('ShockBox preset was not persisted into settings.endpoints');
	console.log('PASS: ShockBox preset endpoint persisted in settings.endpoints with via:proxy');
	// Remove the test endpoint again so the rest of the harness sees the original settings.
	await boxClick('#cb_endpoints_panel [data-endpoint-id="shockbox"] button[aria-label^="Remove endpoint"]');
	await pass('removing the test ShockBox endpoint restores the endpoint list', `!document.querySelector('#cb_endpoints_panel [data-endpoint-id="shockbox"]') && !((window.ctrlbox.settings.doc.endpoints || []).some((ep) => ep && ep.id === 'shockbox'))`, 3000);
	await boxClick('#cb_endpoints_panel .cb-ep-close');
	await pass('Endpoints dialog Close hides the panel and clears aria-expanded', `document.getElementById('cb_endpoints_panel').hidden === true && document.getElementById('cb_endpoints_btn').getAttribute('aria-expanded') === 'false'`, 3000);

	// 10. Show dialog: opens with monitor/timer/autopilot controls; Escape closes it.
	await boxClick('#cb_show_btn');
	await pass('Show button opens #cb_show_panel with monitor, timer and autopilot controls', `(() => {
		const panel = document.getElementById('cb_show_panel');
		const btn = document.getElementById('cb_show_btn');
		if (!panel || panel.hidden || !btn) return false;
		if (panel.getAttribute('role') !== 'dialog') return false;
		if (btn.getAttribute('aria-expanded') !== 'true') return false;
		const ids = ['cb_show_mon_fps', 'cb_show_mon_width', 'cb_show_timer_enabled', 'cb_show_timer_mode', 'cb_show_timer_duration',
			'cb_show_timer_toggle', 'cb_show_timer_reset', 'cb_show_timer_status',
			'cb_show_auto_dwell', 'cb_show_auto_wait', 'cb_show_auto_toggle', 'cb_show_auto_status'];
		return ids.every((id) => !!panel.querySelector('#' + id));
	})()`, 3000);
	await cdpKeyPress('Escape');
	await pass('Escape closes the Show dialog and clears aria-expanded', `document.getElementById('cb_show_panel').hidden === true && document.getElementById('cb_show_btn').getAttribute('aria-expanded') === 'false'`, 3000);
}


try {
	console.log(`node ${process.version}, chrome ${chromePath}`);

	server = await startServer();
	const httpPort = server.address().port;
	const pageUrl  = `http://127.0.0.1:${httpPort}/`;
	console.log(`serving ${ROOT} on ${pageUrl}`);
	console.log(`connecting to ${OBS_HOST}`);

	const launched = await startChrome();
	chromeProcess = launched.child;
	userDataDir   = launched.userDataDir;

	const target = await getPageTarget(launched.port);
	cdp = new CDP(await openSocket(target.webSocketDebuggerUrl));

	cdp.on('Runtime.exceptionThrown', params => {
		const details = params.exceptionDetails || {};
		const text    = details.exception?.description || details.text || 'unknown exception';
		const where   = details.url ? ` (${details.url}:${(details.lineNumber ?? 0) + 1})` : '';
		pageExceptions.push(`${text}${where}`);
	});

	cdp.on('Runtime.consoleAPICalled', params => {
		if (params.type !== 'error' && params.type !== 'warning')
			return;
		const text = (params.args || []).map(arg => arg.value ?? arg.description ?? arg.type).join(' ');
		if (params.type === 'error')
			consoleErrors.push(text);
		else
			consoleWarnings.push(text);
	});

	cdp.on('Log.entryAdded', params => {
		const entry = params.entry || {};
		if (entry.level !== 'error')
			return;
		// The smoke test runs from a bare static server, not ctrlbox-server: the app's
		// /api/health probe is expected to 404 (and the Endpoints dialog checks prove
		// that failure is rendered as "server not running"). Any other failed resource
		// still fails assertNoPageErrors.
		if (entry.source === 'network' && /\/api\/health(?:\?|$)/.test(entry.url || '') && /404/.test(entry.text || ''))
			return;
		const where = entry.url ? ` (${entry.url})` : '';
		logErrors.push(`${entry.source || 'log'}: ${entry.text}${where}`);
	});

	await cdp.send('Page.enable');
	await cdp.send('Runtime.enable');
	await cdp.send('Log.enable');

	// Credentials are read once in WebRemoteConnection's constructor, and autoconnect only
	// fires when the password is non-empty, so seed storage before any page script runs.
	await cdp.send('Page.addScriptToEvaluateOnNewDocument', {
		source: `try {
			if (location.protocol === 'http:' || location.protocol === 'https:') {
				localStorage.setItem('host', ${JSON.stringify(OBS_HOST)});
				localStorage.setItem('password', ${JSON.stringify(password)});
			}
		} catch (e) {}`,
	});

	await cdp.send('Page.navigate', { url: pageUrl });

	// a. the app's modules loaded and ran
	await pass('window.wrc exists', 'Boolean(window.wrc)', 10000);

	// b. 1 s autoconnect delay plus the websocket handshake
	await pass('window.wrc.isConnected is true', 'window.wrc.isConnected === true', 20000);

	// c. the scene list rendered, and every item carries a real label
	await pass('#scene_list has scene items', `document.querySelectorAll('#scene_list li.scene').length > 0`, 10000);
	await pass('every rendered scene has a non-empty label', `[...document.querySelectorAll('#scene_list li.scene')].every(item => {
		const label = item.querySelector('label');
		return !!label && label.textContent.trim().length > 0;
	})`, 10000);

	// d. the status line reports success
	await pass('#obw_ws_messages has the good class',
		`document.getElementById('obw_ws_messages').classList.contains('good')`, 10000);

	// e. nothing blew up along the way
	await assertNoPageErrors();

	// f. hiding, manual order and dashboards reach the rendered lists
	if (!SMOKE_SCENE) {
		await runCurationChecks();
		await runClickGuardChecks();
		await runCtrlBoxChecks(pageUrl);
		await assertNoPageErrors();
	}

	if (SMOKE_SCENE)
		await runSceneSwitch(SMOKE_SCENE);

	console.log('smoke test passed');
} catch (error) {
	console.error(`FAILED: ${error.message}`);
	await dumpFailureContext();
	if (exitCode === 0)
		exitCode = 1;
}

// The single exit: restores if this run switched, cleans up, exits once.
await finish('run complete');
