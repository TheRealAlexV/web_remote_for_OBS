/**
 * HTTP presets for local API-controlled apps. Static list; each preset's
 * endpoint is registered in settings.endpoints from the Endpoints panel.
 *
 * Preset shape:
 *   { id, name, endpoint: { id, name, baseUrl, via, healthPath?, pollMs? },
 *     actions: [{ name, action: { adapter: 'http', type: 'request', params } }],
 *     feedback: [{ name, binding: { adapter: 'http', type: 'poll', params } }] }
 * Actions reference their endpoint by params.endpoint === preset.endpoint.id.
 */
import shockbox from './shockbox.json' with { type: 'json' };
import ledwall from './ledwall.json' with { type: 'json' };
import shutterbox from './shutterbox.json' with { type: 'json' };
import jockeybox from './jockeybox.json' with { type: 'json' };

export const PRESETS = [shockbox, ledwall, shutterbox, jockeybox];

export function presetById (id) {
	return PRESETS.find((preset) => preset && preset.id === id) || null;
}

export default PRESETS;
