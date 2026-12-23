import assert from 'node:assert/strict';
import StreamDeck, {
	STREAMDECK_VENDOR_ID,
	sortTilesRowMajor,
	tileIndexForKey,
	decodeFallbackReport,
} from '../../js/input/StreamDeck.js';

// module import is safe without navigator/window
{
	assert.equal(typeof globalThis.navigator === 'undefined' || !globalThis.navigator.hid, true);
	const none = new StreamDeck({ navigator: null });
	assert.equal(none.isSupported(), false);
	assert.equal(none.deviceCount(), 0);
	await assert.rejects(() => none.connect(), /WebHID is not available/);
	assert.deepEqual(await none.reconnectGranted(), []);
	assert.deepEqual(none.listDevices(), []);
}

// row-major (y, x) tile mapping: key index -> tile
{
	const tiles = [
		{ id: 'far', x: 2, y: 0 },
		{ id: 'row1', x: 1, y: 1 },
		{ id: 'first', x: 0, y: 0 },
		{ id: 'row1-start', x: 0, y: 1 },
		{ id: 'row0-mid', x: 1, y: 0 },
	];
	assert.deepEqual(sortTilesRowMajor(tiles).map((t) => t.id), ['first', 'row0-mid', 'far', 'row1-start', 'row1']);
	const order = ['first', 'row0-mid', 'far', 'row1-start', 'row1'];
	for (let i = 0; i < order.length; i++) {
		const tile = tileIndexForKey(tiles, i);
		assert.equal(tile.id, order[i], 'index ' + i);
	}
	assert.equal(tileIndexForKey(tiles, -1), null);
	assert.equal(tileIndexForKey(tiles, 5), null);
	assert.equal(tileIndexForKey(tiles, 1.5), null);
	assert.equal(tileIndexForKey(null, 0), null);
	assert.equal(tileIndexForKey([{ x: 1, y: 0, id: 'b' }, { x: 0, y: 0, id: 'a' }], 0).id, 'a');
	// ties break by id for determinism
	assert.equal(tileIndexForKey([{ x: 0, y: 0, id: 'b' }, { x: 0, y: 0, id: 'a' }], 0).id, 'a');
	// blank tiles are ignored
	assert.equal(tileIndexForKey([null, { id: 'only', x: 0, y: 0 }], 0).id, 'only');
	// does not mutate the input array
	assert.equal(tiles[0].id, 'far');
}

// fallback gen2 report decoding
{
	assert.deepEqual(decodeFallbackReport(1, [0, 0, 0, 1, 0, 1, 0]), [0, 2]);
	assert.deepEqual(decodeFallbackReport(1, [0x01, 0, 0, 1]), []);
	assert.deepEqual(decodeFallbackReport(2, [0, 0, 0, 1]), []);
	assert.deepEqual(decodeFallbackReport(1, [0, 0, 0, 0]), []);
	assert.deepEqual(decodeFallbackReport(1, [0, 0]), []);
}

// library path with a fake bundle
{
	const listeners = new Map();
	const device = {
		id: 'sd-1',
		productName: 'Fake Deck',
		brightness: null,
		on (event, cb) { listeners.set(event, cb); },
		async setBrightness (v) { this.brightness = v; },
		async close () { this.closed = true; },
	};
	let requested = 0;
	const lib = {
		async requestStreamDecks () { requested += 1; return [device]; },
		async getStreamDecks () { return [device]; },
	};
	const fakeNav = { hid: { requestDevice () { throw new Error('fallback should not run'); } }, requestMIDIAccess: null };
	const deck = new StreamDeck({ navigator: fakeNav, loadLibrary: async () => lib });
	assert.equal(deck.isSupported(), true);
	const keys = [];
	deck.onKeyDown((index) => keys.push(index));
	const devices = await deck.connect();
	assert.equal(requested, 1);
	assert.equal(devices.length, 1);
	assert.equal(devices[0].name, 'Fake Deck');
	assert.equal(deck.deviceCount(), 1);
	assert.equal(typeof listeners.get('down'), 'function');

	listeners.get('down')({ index: 4 });
	listeners.get('down')({ keyIndex: 7 });
	assert.deepEqual(keys, [4, 7]);

	assert.equal(await deck.setBrightness(55), true);
	assert.equal(device.brightness, 55);
	await deck.disconnect();
	assert.equal(device.closed, true);
	assert.equal(deck.deviceCount(), 0);
	// on load: reconnectGranted uses getStreamDecks
	const again = await deck.reconnectGranted();
	assert.equal(again.length, 1);
	await deck.destroy();
}

// direct navigator.hid fallback when bundle import fails
{
	const reportListeners = [];
	const raw = {
		vendorId: STREAMDECK_VENDOR_ID,
		productName: 'Deck gen2',
		opened: false,
		closed: false,
		async open () { this.opened = true; },
		async close () { this.closed = true; },
		addEventListener (event, cb) { if (event === 'inputreport') reportListeners.push(cb); },
		removeEventListener (event, cb) {
			const at = reportListeners.indexOf(cb);
			if (at >= 0) reportListeners.splice(at, 1);
		},
	};
	const fakeNav = {
		hid: {
			async requestDevice (options) {
				assert.deepEqual(options.filters, [{ vendorId: STREAMDECK_VENDOR_ID }]);
				return [raw];
			},
			async getDevices () { return [raw]; },
		},
	};
	const deck = new StreamDeck({
		navigator: fakeNav,
		loadLibrary: async () => { throw new Error('no bundle'); },
	});
	const seen = [];
	deck.onKeyDown((index) => seen.push(index));
	const devices = await deck.connect();
	assert.equal(devices.length, 1);
	assert.equal(raw.opened, true);
	assert.equal(reportListeners.length, 1);

	const data = new DataView(new Uint8Array([0x00, 0x00, 0x00, 0x01, 0x00, 0x01]).buffer);
	reportListeners[0]({ reportId: 1, data });
	assert.deepEqual(seen, [0, 2]);

	// non-button report ignored
	reportListeners[0]({ reportId: 2, data });
	assert.deepEqual(seen, [0, 2]);

	await deck.disconnect();
	assert.equal(raw.closed, true);
	assert.equal(reportListeners.length, 0);
}

console.log('streamdeck: ok');
