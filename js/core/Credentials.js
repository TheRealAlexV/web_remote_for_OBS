/**
 * Credentials and URL overrides.
 *
 * Storage key names match what the existing app writes (`host`, `password`) so
 * saved OBS connections keep working. All dependencies are injectable and
 * there is no top-level browser access (Node-safe).
 *
 * Supported override link params: ?host=...&port=...&password=...
 * They are read once and scrubbed from the address bar via history.replaceState.
 */

function pickStorage (storages, kind) {
	if (!storages)
		return null;

	if (kind === 'local')
		return storages.localStorage || storages.local || null;

	return storages.sessionStorage || storages.session || null;
}

function globalsAsStorages () {
	try {
		return {
			localStorage  : globalThis.localStorage || null,
			sessionStorage: globalThis.sessionStorage || null,
		};
	} catch {
		return { localStorage: null, sessionStorage: null };
	}
}

export function readUrlOverrides (loc = globalThis.location, hist = globalThis.history) {
	const out = {};

	if (!loc || typeof loc.search !== 'string' || loc.search.length === 0)
		return out;

	let params;

	try {
		params = new URLSearchParams(loc.search);
	} catch {
		return out;
	}

	const host     = params.get('host');
	const port     = params.get('port');
	const password = params.get('password');

	if (host !== null)
		out.host = host;

	if (port !== null)
		out.port = port;

	if (password !== null)
		out.password = password;

	if (Object.keys(out).length === 0)
		return out;

	params.delete('host');
	params.delete('port');
	params.delete('password');

	const search = params.toString();
	const hash   = typeof loc.hash === 'string' ? loc.hash : '';
	const path   = typeof loc.pathname === 'string' ? loc.pathname : '/';
	const clean  = path + (search ? '?' + search : '') + hash;

	if (hist && typeof hist.replaceState === 'function') {
		try {
			hist.replaceState(hist.state !== undefined ? hist.state : null, '', clean);
		} catch {}
	}

	return out;
}

export function getObsCredentials (storages = globalsAsStorages()) {
	const local   = pickStorage(storages, 'local');
	const session = pickStorage(storages, 'session');

	const read = (st, key) => {
		try {
			return st ? st.getItem(key) : null;
		} catch {
			return null;
		}
	};

	const host = read(local, 'host') || '';
	const port = read(local, 'port') || '';
	const localPassword   = read(local, 'password');
	const sessionPassword = read(session, 'password');
	const remember        = localPassword !== null;
	const password        = remember ? localPassword : (sessionPassword || '');

	return { host, port, password, remember };
}

export function setObsCredentials (creds = {}, storages = globalsAsStorages()) {
	const local   = pickStorage(storages, 'local');
	const session = pickStorage(storages, 'session');
	const set = (st, key, value) => {
		try {
			if (st)
				st.setItem(key, String(value));
		} catch {}
	};
	const remove = (st, key) => {
		try {
			if (st && typeof st.removeItem === 'function')
				st.removeItem(key);
		} catch {}
	};

	const remember = creds.remember === true;

	if (creds.host !== undefined)
		set(local, 'host', creds.host ?? '');

	if (creds.port !== undefined)
		set(local, 'port', creds.port ?? '');

	if (remember) {
		set(local, 'password', creds.password ?? '');
		remove(session, 'password');
	} else {
		remove(local, 'password');
		if (creds.password !== undefined && creds.password !== null)
			set(session, 'password', creds.password);
		else
			remove(session, 'password');
	}

	return { ...getObsCredentials(storages), remember };
}

export default { readUrlOverrides, getObsCredentials, setObsCredentials };
