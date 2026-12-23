import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import httpAdapter, { buildRequest, resolveEndpoint } from '../../js/actions/httpAdapter.js';
import { PRESETS, presetById } from '../../js/actions/presets/index.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = path.resolve(here, '../../js/actions/presets');
const files = readdirSync(dir).filter((name) => name.endsWith('.json')).sort();
assert.deepEqual(files, ['jockeybox.json', 'ledwall.json', 'shockbox.json', 'shutterbox.json']);

const expected = {
	shockbox  : { baseUrl: 'http://127.0.0.1:8972', via: 'proxy', actions: 8, feedback: 2 },
	ledwall   : { baseUrl: 'http://127.0.0.1:8971', via: 'proxy', actions: 2, feedback: 1 },
	shutterbox: { baseUrl: 'http://127.0.0.1:47822', via: 'proxy', actions: 7, feedback: 0 },
	jockeybox : { baseUrl: 'http://127.0.0.1:17890', via: 'proxy', actions: 2, feedback: 1 },
};

for (const file of files) {
	const json = JSON.parse(readFileSync(path.join(dir, file), 'utf8'));
	const id = file.replace(/\.json$/, '');
	const exp = expected[id];

	assert.ok(exp, 'unexpected preset file ' + file);
	assert.equal(json.id, id);
	assert.ok(typeof json.name === 'string' && json.name.length > 0, file + ' name');
	assert.deepEqual(presetById(id), json, 'index.js matches ' + file);

	const endpoint = json.endpoint;
	assert.ok(endpoint, file + ' endpoint');
	assert.equal(endpoint.id, id);
	assert.equal(endpoint.baseUrl, exp.baseUrl);
	assert.equal(endpoint.via, exp.via);
	assert.equal(endpoint.name, json.name);
	if (endpoint.healthPath !== undefined)
		assert.ok(endpoint.healthPath.startsWith('/'), file + ' healthPath');
	if (endpoint.via === 'proxy')
		assert.equal(httpAdapter.id, 'http');
	assert.ok(resolveEndpoint([endpoint], endpoint.id) === endpoint);

	assert.ok(Array.isArray(json.actions) && json.actions.length === exp.actions, file + ' actions count');
	assert.ok(Array.isArray(json.feedback) && json.feedback.length === exp.feedback, file + ' feedback count');

	for (const entry of json.actions) {
		assert.ok(typeof entry.name === 'string' && entry.name.length > 0, file + ' action name');
		const action = entry.action;
		assert.equal(action.adapter, 'http');
		assert.equal(action.type, 'request');
		assert.ok(action.params && typeof action.params === 'object');
		assert.equal(action.params.endpoint, endpoint.id, file + ' ' + entry.name + ' endpoint id');
		assert.match(String(action.params.method || 'GET'), /^(GET|POST|PUT|PATCH|DELETE)$/);
		assert.ok(String(action.params.path || '').startsWith('/'), file + ' ' + entry.name + ' path');
		// buildRequest accepts the preset action unchanged and builds a proxy envelope
		const request = buildRequest(action, endpoint, {}, { origin: 'http://localhost:9999' });
		assert.equal(request.via, 'proxy');
		assert.equal(request.url, 'http://localhost:9999/api/proxy/' + endpoint.id);
		assert.equal(request.method, 'POST');
		const envelope = JSON.parse(request.body);
		assert.equal(envelope.method, String(action.params.method).toUpperCase());
		assert.ok(envelope.path.startsWith('/'), file + ' ' + entry.name + ' built path');
		assert.ok(!envelope.path.includes('{{'), file + ' ' + entry.name + ' placeholders rendered');
	}

	for (const entry of json.feedback) {
		assert.ok(typeof entry.name === 'string' && entry.name.length > 0, file + ' feedback name');
		const binding = entry.binding;
		assert.equal(binding.adapter, 'http');
		assert.equal(binding.type, 'poll');
		assert.ok(binding.params && typeof binding.params === 'object');
		assert.equal(binding.params.endpoint, endpoint.id, file + ' ' + entry.name + ' feedback endpoint id');
		assert.ok(String(binding.params.path || '').startsWith('/'));
		assert.ok(Number(binding.params.everyMs) > 0);
		assert.equal(typeof binding.params.jsonPath, 'string');
	}
}

assert.equal(PRESETS.length, 4);
assert.deepEqual(PRESETS.map((p) => p.id), ['shockbox', 'ledwall', 'shutterbox', 'jockeybox']);
assert.equal(presetById('nope'), null);

// Specific inventory checks
const shockbox = presetById('shockbox');
const shockPaths = shockbox.actions.map((a) => a.action.params.path + ' ' + (a.action.params.method || 'GET'));
assert.ok(shockPaths.includes('/api/wall/cmd POST'));
assert.ok(shockPaths.includes('/api/wall/live POST'));
assert.ok(shockPaths.includes('/api/wall/settings POST'));
assert.ok(shockPaths.includes('/api/notifications/build POST'));
assert.ok(shockPaths.includes('/api/notifications/live POST'));
assert.ok(shockPaths.includes('/api/dialogs/build POST'));
assert.ok(shockPaths.includes('/api/dialogs/live POST'));
assert.ok(shockPaths.includes('/api/schedules/{{id}}/run POST'));

const shutterbox = presetById('shutterbox');
const cmds = shutterbox.actions.map((a) => a.action.params.body && a.action.params.body.cmd);
for (const cmd of ['status', 'next', 'set', 'vcam', 'capture', 'previews', 'panel.open'])
	assert.ok(cmds.includes(cmd), 'shutterbox cmd ' + cmd);
assert.ok(shutterbox.actions.every((a) => a.action.params.path === '/' && a.action.params.method === 'POST'));

const jockey = presetById('jockeybox');
assert.ok(jockey.actions.some((a) => a.action.params.path === '/sounds/{{id}}/play' && a.action.params.method === 'POST'));
assert.ok(jockey.actions.some((a) => a.action.params.path === '/stop-all' && a.action.params.method === 'POST'));
assert.equal(jockey.feedback[0].binding.params.path, '/state');

// httpAdapter exposes the poll feedback type the presets use
assert.ok(httpAdapter.feedback.some((f) => f.type === 'poll'));

console.log('presets: ok');
