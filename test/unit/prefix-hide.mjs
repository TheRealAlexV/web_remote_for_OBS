import assert from 'node:assert/strict';
import { matchPrefix } from '../../js/ViewState.js';

const names = {
	's1': 'Subscene Intro',
	's2': 'Main Cam',
	's3': 'subscene Outro',
	's4': 'Camera 2',
	's5': '  Subscene Padded',
};

{
	assert.deepEqual(matchPrefix('subscene', Object.keys(names), (k) => names[k]), ['s1', 's3', 's5']);
	// case-insensitive and trims the prefix
	assert.deepEqual(matchPrefix('  SUBSCENE ', Object.keys(names), (k) => names[k]), ['s1', 's3', 's5']);
	assert.deepEqual(matchPrefix('Cam', ['s1', 's2', 's3', 's4', 's5'], (k) => names[k]), ['s4']);
	assert.deepEqual(matchPrefix('main', ['s1', 's2', 's3', 's4', 's5'], (k) => names[k]), ['s2']);
}

{
	// empty / blank prefix matches nothing (never hides everything)
	assert.deepEqual(matchPrefix('', Object.keys(names), (k) => names[k]), []);
	assert.deepEqual(matchPrefix('   ', Object.keys(names), (k) => names[k]), []);
	assert.deepEqual(matchPrefix(null, Object.keys(names), (k) => names[k]), []);
	assert.deepEqual(matchPrefix(42, Object.keys(names), (k) => names[k]), []);
}

{
	// unknown names, blank keys, duplicate keys
	const keys = ['a', 'a', 'b', '', 'c', 'd', null];
	const lookup = (k) => ({ a: 'Sub one', b: 'Other', c: undefined, d: '' }[k]);
	assert.deepEqual(matchPrefix('sub', keys, lookup), ['a']);
	// no lookup function
	assert.deepEqual(matchPrefix('sub', ['a', 'b'], null), []);
	// non-array keys
	assert.deepEqual(matchPrefix('sub', null, () => 'sub'), []);
	// prefix longer than name or no match
	assert.deepEqual(matchPrefix('subscene extra', ['s1'], (k) => names[k]), []);
	assert.deepEqual(matchPrefix('zzz', Object.keys(names), (k) => names[k]), []);
	assert.deepEqual(matchPrefix('sub', ['x'], () => 123), []);
}

console.log('prefix-hide: ok');
