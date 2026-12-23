import assert from 'node:assert/strict';
import Settings, { normalizeSettingsDoc, normalizeDskScenes } from '../../js/core/Settings.js';

function memoryStorage () {
	const map = new Map();
	return {
		map,
		getItem: (k) => (map.has(k) ? map.get(k) : null),
		setItem: (k, v) => { map.set(k, String(v)); },
		removeItem: (k) => { map.delete(k); },
	};
}

// New settings save monitor fps 0 (monitors off), show timer mode, autopilot
// options, and all of them survive a reload through migration.
{
	const storage = memoryStorage();
	const s = new Settings({ storage });
	assert.deepEqual(s.doc.monitor, { fps: 8, width: 320 });
	assert.deepEqual(s.doc.showTimer, { enabled: false, seconds: 30, mode: 'down' });
	assert.deepEqual(s.doc.autopilot, { dwellMs: 5000, waitMediaEnd: false });

	s.update((d) => {
		d.monitor = { fps: 0, width: 640 };
		d.showTimer = { enabled: true, seconds: 90, mode: 'up' };
		d.autopilot = { dwellMs: 2500, waitMediaEnd: true };
	});

	const again = new Settings({ storage });
	assert.deepEqual(again.doc.monitor, { fps: 0, width: 640 });
	assert.deepEqual(again.doc.showTimer, { enabled: true, seconds: 90, mode: 'up' });
	assert.deepEqual(again.doc.autopilot, { dwellMs: 2500, waitMediaEnd: true });
}

// Legacy documents: old showTimer without mode keeps legacy count direction,
// old monitor fps 0 is preserved, bogus values are clamped/defaulted.
{
	const storage = memoryStorage();
	storage.setItem('ctrlbox.settings', JSON.stringify({
		v: 1,
		monitor: { fps: 0, width: 20 },
		showTimer: { enabled: true, seconds: 0 },
	}));
	const s = new Settings({ storage });
	assert.deepEqual(s.doc.monitor, { fps: 0, width: 80 });
	assert.deepEqual(s.doc.showTimer, { enabled: true, seconds: 0, mode: 'up' });
	assert.deepEqual(s.doc.autopilot, { dwellMs: 5000, waitMediaEnd: false });

	storage.setItem('ctrlbox.settings', JSON.stringify({
		v: 1,
		monitor: { fps: 99, width: 99999 },
		showTimer: { enabled: false, seconds: 45 },
		autopilot: { dwellMs: 5, waitMediaEnd: 'yes' },
	}));
	const s2 = new Settings({ storage });
	assert.deepEqual(s2.doc.monitor, { fps: 60, width: 1920 });
	assert.deepEqual(s2.doc.showTimer, { enabled: false, seconds: 45, mode: 'down' });
	assert.deepEqual(s2.doc.autopilot, { dwellMs: 100, waitMediaEnd: false });
}

// L10 settings: tallyName, screenshotDir, ftbScene and dskScenes defaults,
// persistence through update and migration.
{
	const storage = memoryStorage();
	const s = new Settings({ storage });
	assert.equal(s.doc.tallyName, '');
	assert.equal(s.doc.screenshotDir, '');
	assert.deepEqual(s.doc.dskScenes, {});
	assert.equal(s.doc.ftbScene, null);

	s.update((d) => {
		d.tallyName = '  Main Cam  ';
		d.screenshotDir = '  C:/shots  ';
		d.ftbScene = ' Black ';
		d.dskScenes = { DSK1: 'Lower Thirds', ' DSK 2 ': ' Bug ', Empty: '', Bad: 4 };
	});

	const again = new Settings({ storage });
	assert.equal(again.doc.tallyName, 'Main Cam');
	assert.equal(again.doc.screenshotDir, 'C:/shots');
	assert.equal(again.doc.ftbScene, 'Black');
	assert.deepEqual(again.doc.dskScenes, { DSK1: 'Lower Thirds', 'DSK 2': 'Bug' });
}

// Legacy doc without the new fields still gets clean defaults; garbage fields
// are dropped rather than trusted.
{
	assert.deepEqual(normalizeDskScenes(null), {});
	assert.deepEqual(normalizeDskScenes([]), {});
	assert.deepEqual(normalizeDskScenes({ A: 'One', '': 'Two', B: null }), { A: 'One' });

	const storage = memoryStorage();
	storage.setItem('ctrlbox.settings', JSON.stringify({
		v: 1,
		ftbScene: 42,
		tallyName: 7,
		screenshotDir: ['x'],
		dskScenes: 'nope',
	}));
	const s = new Settings({ storage });
	assert.equal(s.doc.ftbScene, null);
	assert.equal(s.doc.tallyName, '');
	assert.equal(s.doc.screenshotDir, '');
	assert.deepEqual(s.doc.dskScenes, {});

	const doc = normalizeSettingsDoc({ tallyName: 'Cam 2', screenshotDir: 'D:/caps', ftbScene: 'Black', dskScenes: { K: 'S' } });
	assert.equal(doc.tallyName, 'Cam 2');
	assert.equal(doc.screenshotDir, 'D:/caps');
	assert.equal(doc.ftbScene, 'Black');
	assert.deepEqual(doc.dskScenes, { K: 'S' });
	assert.deepEqual(doc.monitor, { fps: 8, width: 320 });
}

console.log('gap-settings: ok');
