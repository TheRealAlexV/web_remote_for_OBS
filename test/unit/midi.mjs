import assert from 'node:assert/strict';
import MidiInput, { match, parseMidiMessage, bindingLabel } from '../../js/input/Midi.js';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

class FakeMidiInput {
	constructor (id, name) {
		this.id = id;
		this.name = name;
		this.manufacturer = 'Fake';
		this.onmidimessage = null;
	}
}

function fakeNavigator () {
	const inputs = new Map([['in-1', new FakeMidiInput('in-1', 'Launchpad')]]);
	const access = { inputs, inputsById: inputs, onstatechange: null };
	const nav = {
		requestMIDIAccessCalls: 0,
		requestMIDIAccess () {
			nav.requestMIDIAccessCalls += 1;
			return Promise.resolve(access);
		},
	};
	return { nav, access, inputs };
}

// pure parsing + match
{
	assert.deepEqual(parseMidiMessage([0x90, 60, 100]), { channel: 1, type: 'note', number: 60, value: 100, on: true });
	assert.deepEqual(parseMidiMessage([0xb2, 7, 64]), { channel: 3, type: 'cc', number: 7, value: 64, on: true });
	assert.equal(parseMidiMessage([0x80, 60, 0]), null);
	assert.equal(parseMidiMessage([0x90, 60, 0]).on, false);

	const note = { channel: 1, type: 'note', number: 60 };
	assert.equal(match([0x90, 60, 100], note), true);
	assert.equal(match(new Uint8Array([0x90, 60, 1]), note), true);
	// velocity 0 is a note-off, never a trigger
	assert.equal(match([0x90, 60, 0], note), false);
	assert.equal(match([0x90, 61, 100], note), false);
	assert.equal(match([0x91, 60, 100], note), false);
	assert.equal(match([0xb0, 60, 100], note), false);

	const cc = { channel: 3, type: 'cc', number: 7 };
	assert.equal(match([0xb2, 7, 20], cc), true);
	assert.equal(match([0xb2, 8, 20], cc), false);
	assert.equal(match([0xb1, 7, 20], cc), false);
	assert.equal(match([0x90, 7, 100], cc), false);

	// channel omitted in a binding matches any channel
	assert.equal(match([0xb7, 7, 1], { type: 'cc', number: 7 }), true);
	assert.equal(match([0x90, 60, 10], { type: 'note', number: 60 }), true);

	assert.equal(match([0x90, 60, 10], null), false);
	assert.equal(match(null, note), false);
	assert.equal(bindingLabel({ channel: 1, type: 'note', number: 60 }), 'Note 60 · Ch 1');
	assert.equal(bindingLabel({ channel: 3, type: 'cc', number: 7 }), 'CC 7 · Ch 3');
}

// unsupported navigator
{
	const noMidi = new MidiInput({ navigator: {} });
	assert.equal(noMidi.isSupported(), false);
	await assert.rejects(() => noMidi.learn('tile-1'), /WebMIDI is not available/);
	assert.deepEqual(await noMidi.listInputs(), []);
	assert.equal(new MidiInput({ navigator: null }).isSupported(), false);
}

// attach wires input handlers and listInputs reports devices
{
	const { nav, inputs } = fakeNavigator();
	const midi = new MidiInput({ navigator: nav });
	assert.equal(midi.isSupported(), true);
	const list = await midi.listInputs();
	assert.equal(list.length, 1);
	assert.equal(list[0].id, 'in-1');
	assert.equal(list[0].name, 'Launchpad');
	await midi.attach();
	assert.equal(typeof inputs.get('in-1').onmidimessage, 'function');
	midi.detach();
	assert.equal(inputs.get('in-1').onmidimessage, null);
}

// learn resolves with the first note-on
{
	const { nav, inputs } = fakeNavigator();
	const midi = new MidiInput({ navigator: nav });
	const pending = midi.learn('tile-1');
	await flush();
	assert.equal(typeof inputs.get('in-1').onmidimessage, 'function');
	const messages = [];
	midi.onMessage((info) => messages.push(info));
	const triggers = [];
	midi.setBindingSource(() => [{ targetId: 'tile-1', binding: { channel: 1, type: 'note', number: 60 } }]);
	midi.onTrigger((targetId, binding) => triggers.push({ targetId, binding }));

	// a CC message resolves learn first
	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0xb0, 7, 90]), target: inputs.get('in-1') });
	const binding = await pending;
	assert.deepEqual(binding, { channel: 1, type: 'cc', number: 7 });
	// the learn message itself does not trigger actions
	assert.equal(triggers.length, 0);
	assert.equal(messages.length, 0);

	// after learn, matching note triggers; note-off and non-matching do not
	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0x90, 60, 100]), target: inputs.get('in-1') });
	assert.equal(triggers.length, 1);
	assert.equal(triggers[0].targetId, 'tile-1');
	assert.deepEqual(triggers[0].binding, { channel: 1, type: 'note', number: 60 });
	assert.equal(messages.length, 1);

	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0x90, 60, 0]), target: inputs.get('in-1') });
	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0x90, 61, 100]), target: inputs.get('in-1') });
	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0xb0, 60, 100]), target: inputs.get('in-1') });
	assert.equal(triggers.length, 1);
	midi.destroy();
}

// a note-on velocity 0 does not resolve learn; timeout rejects
{
	const { nav, inputs } = fakeNavigator();
	const midi = new MidiInput({ navigator: nav });
	const pending = midi.learn('tile-1', { timeoutMs: 30 });
	await flush();
	inputs.get('in-1').onmidimessage({ data: new Uint8Array([0x90, 60, 0]), target: inputs.get('in-1') });
	await assert.rejects(() => pending, /timed out/);
	assert.equal(inputs.get('in-1').onmidimessage !== null, true);
	midi.destroy();
}

// cancel rejects a pending learn
{
	const { nav } = fakeNavigator();
	const midi = new MidiInput({ navigator: nav });
	const pending = midi.learn('tile-1');
	midi.cancelLearn();
	await assert.rejects(() => pending, /cancelled/);
	midi.destroy();
}

console.log('midi: ok');
