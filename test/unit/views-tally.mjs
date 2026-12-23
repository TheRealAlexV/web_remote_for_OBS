import assert from 'node:assert/strict';
import {
	classifyTally,
	classifyTallyPanel,
	tallyClasses,
} from '../../js/views/TallyView.js';

const snap = {
	program: { name: 'Main Cam', uuid: 'pgm-uuid' },
	preview: { name: 'Slides', uuid: 'pvw-uuid' },
	studioMode: true,
};

// Named scene on PROGRAM.
{
	const info = classifyTally('Main Cam', snap, true);
	assert.equal(info.state, 'program');
	assert.equal(info.badge, 'PROGRAM');
	assert.equal(info.word, 'PROGRAM');
	assert.equal(info.connection, 'Connected');
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--program']);
	assert.equal(info.name, 'Main Cam');
	assert.equal(info.isProgram, true);
	assert.equal(info.isPreview, false);
}

// Named scene on PREVIEW.
{
	const info = classifyTally('Slides', snap, true);
	assert.equal(info.state, 'preview');
	assert.equal(info.badge, 'PREVIEW');
	assert.equal(info.word, 'PREVIEW');
	assert.equal(info.connection, 'Connected');
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--preview']);
	assert.equal(info.isProgram, false);
	assert.equal(info.isPreview, true);
}

// Same scene on both buses.
{
	const both = {
		program: { name: 'Main Cam', uuid: 'pgm-uuid' },
		preview: { name: 'Main Cam', uuid: 'pgm-uuid' },
		studioMode: false,
	};
	const info = classifyTally('Main Cam', both, true);
	assert.equal(info.state, 'both');
	assert.equal(info.badge, 'PROGRAM + PREVIEW');
	assert.equal(info.word, 'PROGRAM + PREVIEW');
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--both']);
	assert.equal(info.isProgram, true);
	assert.equal(info.isPreview, true);
}

// Connected but not on either bus.
{
	const info = classifyTally('Guest', snap, true);
	assert.equal(info.state, 'idle');
	assert.equal(info.badge, '');
	assert.equal(info.word, 'OFF AIR');
	assert.equal(info.connection, "Source 'Guest' not found");
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--idle']);
	assert.equal(info.isProgram, false);
	assert.equal(info.isPreview, false);
}

// Disconnected never leaves a stale tally colour, even when the scene was live.
{
	const info = classifyTally('Main Cam', snap, false);
	assert.equal(info.state, 'nosignal');
	assert.equal(info.badge, 'NO SIGNAL');
	assert.equal(info.word, 'No signal');
	assert.equal(info.connection, 'Reconnecting…');
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--nosignal']);
	assert.equal(info.isProgram, false);
	assert.equal(info.isPreview, false);
}

// Target objects and uuid matching.
{
	const byObj = classifyTally({ sceneName: 'Slides' }, snap, true);
	assert.equal(byObj.state, 'preview');
	const byUuid = classifyTally({ name: 'Ignored Name', uuid: 'pvw-uuid' }, snap, true);
	assert.equal(byUuid.state, 'preview');
	const targetObj = { name: 'Main Cam', uuid: 'pgm-uuid' };
	const info = classifyTally(targetObj, snap, true);
	assert.equal(info.state, 'program');
	assert.equal(info.name, 'Main Cam');
}

// No target means both-bus mode.
{
	const info = classifyTally(null, snap, true);
	assert.equal(info.state, 'multi');
	assert.deepEqual(info.classes, ['cb-tally', 'cb-tally--multi']);
	assert.equal(info.connection, 'Connected');
	const down = classifyTally('', snap, false);
	assert.equal(down.state, 'nosignal');
	assert.deepEqual(down.classes, ['cb-tally', 'cb-tally--nosignal']);
}

// Both-bus panels.
{
	const program = classifyTallyPanel('program', snap, true);
	assert.equal(program.state, 'program');
	assert.equal(program.badge, 'PROGRAM');
	assert.equal(program.sceneName, 'Main Cam');
	assert.equal(program.word, 'Main Cam');
	const preview = classifyTallyPanel('preview', snap, true);
	assert.equal(preview.state, 'preview');
	assert.equal(preview.badge, 'PREVIEW');
	assert.equal(preview.sceneName, 'Slides');
	const off = classifyTallyPanel('program', { program: { name: '' }, preview: { name: '' } }, true);
	assert.equal(off.state, 'idle');
	assert.equal(off.badge, '');
	assert.equal(off.word, 'OFF AIR');
	const down = classifyTallyPanel('preview', snap, false);
	assert.equal(down.state, 'nosignal');
	assert.equal(down.badge, 'NO SIGNAL');
	assert.equal(down.connected, false);
}

// tallyClasses mapping for every state.
{
	for (const state of ['program', 'preview', 'both', 'idle', 'nosignal', 'multi']) {
		const classes = tallyClasses(state);
		assert.equal(classes[0], 'cb-tally');
		assert.equal(classes[1], `cb-tally--${state}`);
		assert.equal(classes.length, 2);
	}
}

console.log('views-tally: ok');
