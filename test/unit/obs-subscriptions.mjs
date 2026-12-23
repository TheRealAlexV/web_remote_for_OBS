import assert from 'node:assert/strict';
import EventDemand from '../../js/obs/Subscriptions.js';

function mockWrc () {
	const calls = [];
	return {
		calls,
		async reidentify (opts) {
			calls.push(opts);
			return {};
		},
	};
}

// default fallback enum (5.0.8): All=4095, InputVolumeMeters=65536
{
	const wrc = mockWrc();
	const demand = new EventDemand(wrc);
	assert.equal(demand.baseMask, 4095);
	assert.equal(demand.mask, 4095);
	assert.equal(wrc.calls.length, 0);

	const release1 = demand.want('InputVolumeMeters');
	await demand.flush();
	assert.equal(wrc.calls.length, 1);
	assert.equal(wrc.calls[0].eventSubscriptions, 4095 | 65536);

	const release2 = demand.want('InputVolumeMeters');
	assert.equal(wrc.calls.length, 1, 'second demand on same flag does not reidentify');
	assert.equal(demand.mask, 4095 | 65536);

	release1();
	assert.equal(wrc.calls.length, 1, 'still one holder, no reidentify');
	assert.equal(demand.mask, 4095 | 65536);

	release1();
	assert.equal(wrc.calls.length, 1, 'double release is a no-op');

	release2();
	await demand.flush();
	assert.equal(wrc.calls.length, 2);
	assert.equal(wrc.calls[1].eventSubscriptions, 4095);

	// a flag already inside All does not change the mask
	const releaseVendors = demand.want('Vendors');
	await demand.flush();
	assert.equal(wrc.calls.length, 2, 'base flag needs no reidentify');
	releaseVendors();
	await demand.flush();
	assert.equal(wrc.calls.length, 2);

	assert.throws(() => demand.want('NoSuchFlag'));
}

// custom enum is preferred over hardcoded numbers (All without Canvases, 2047)
{
	const wrc = mockWrc();
	const demand = new EventDemand(wrc, {
		enum: { All: 2047, Vendors: 512, InputVolumeMeters: 65536 },
	});
	assert.equal(demand.baseMask, 2047);
	const release = demand.want('InputVolumeMeters');
	await demand.flush();
	assert.equal(wrc.calls[0].eventSubscriptions, 2047 | 65536);
	release();
	await demand.flush();
	assert.equal(wrc.calls[1].eventSubscriptions, 2047);
}

// if All already contained meters, base still excludes them
{
	const wrc = mockWrc();
	const demand = new EventDemand(wrc, {
		enum: { All: 4095 | 65536, InputVolumeMeters: 65536 },
	});
	assert.equal(demand.baseMask, 4095);
}

// no reidentify on the injected source -> degrades quietly
{
	const demand = new EventDemand({});
	assert.equal(demand.supported, false);
	const release = demand.want('InputVolumeMeters');
	await demand.flush();
	assert.equal(demand.mask, 4095 | 65536);
	release();
}

// nested obs.reidentify fallback
{
	const calls = [];
	const demand = new EventDemand({ obs: { async reidentify (o) { calls.push(o); } } });
	const release = demand.want('InputVolumeMeters');
	await demand.flush();
	assert.equal(calls.length, 1);
	assert.equal(calls[0].eventSubscriptions, 4095 | 65536);
	release();
	await demand.flush();
	assert.equal(calls[1].eventSubscriptions, 4095);
}

// failed reidentify keeps mask retryable
{
	let fail = true;
	const calls = [];
	const demand = new EventDemand({
		async reidentify (o) {
			calls.push(o);
			if (fail) throw new Error('socket down');
			return {};
		},
	});
	const release = demand.want('InputVolumeMeters');
	const res = await demand.flush();
	assert.equal(res, null);
	assert.ok(demand.lastError);
	fail = false;
	demand._apply();
	await demand.flush();
	assert.equal(calls.length, 2);
	release();
}

console.log('obs-subscriptions: ok');
