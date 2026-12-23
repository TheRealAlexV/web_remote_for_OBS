/**
 * Zero-dependency unit-test runner.
 *
 *	node test/run-unit.mjs
 *
 * Finds every test/unit/*.mjs file, runs each in its own node child process,
 * prints pass/fail per file and a summary. Exits non-zero if any file fails.
 * An empty or missing test/unit directory is a pass.
 */
import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const here = path.dirname(fileURLToPath(import.meta.url));
const unitDir = path.join(here, 'unit');

let files = [];
if (existsSync(unitDir) && statSync(unitDir).isDirectory()) {
	files = readdirSync(unitDir)
		.filter((name) => name.endsWith('.mjs') && !name.startsWith('.'))
		.map((name) => path.join(unitDir, name))
		.filter((file) => {
			try { return statSync(file).isFile(); } catch { return false; }
		})
		.sort();
}

if (files.length === 0) {
	console.log('unit tests: 0 files (test/unit missing or empty) — pass');
	process.exit(0);
}

let failed = 0;
const failedFiles = [];

for (const file of files) {
	const rel = path.relative(process.cwd(), file) || file;
	const result = spawnSync(process.execPath, [file], { stdio: 'inherit' });
	if (result.error) {
		failed += 1;
		failedFiles.push(rel);
		console.error(`FAIL ${rel} (could not run: ${result.error.message})`);
	} else if (result.status !== 0) {
		failed += 1;
		failedFiles.push(rel);
		const reason = result.signal ? `signal ${result.signal}` : `exit ${result.status}`;
		console.error(`FAIL ${rel} (${reason})`);
	} else {
		console.log(`PASS ${rel}`);
	}
}

const passed = files.length - failed;
console.log(`\nunit tests: ${files.length} file(s), ${passed} passed, ${failed} failed`);
if (failed > 0) {
	console.error(`failed: ${failedFiles.join(', ')}`);
	process.exit(1);
}
process.exit(0);
