/**
 * Tile module registry. Each tile module exports { create(tile, ctx), update,
 * destroy } where create() returns a controller with { el, update, destroy }.
 */
import ButtonTile from './ButtonTile.js';
import ToggleTile from './ToggleTile.js';
import FaderTile from './FaderTile.js';
import KnobTile from './KnobTile.js';
import MeterTile from './MeterTile.js';
import SceneTile from './SceneTile.js';
import MonitorTile from './MonitorTile.js';
import LabelTile from './LabelTile.js';
import StatusTile from './StatusTile.js';
import TbarTile from './TbarTile.js';
import TimerTile from './TimerTile.js';
import MediaTile from './MediaTile.js';

export const TILE_MODULES = {
	button : ButtonTile,
	toggle : ToggleTile,
	fader  : FaderTile,
	knob   : KnobTile,
	meter  : MeterTile,
	scene  : SceneTile,
	monitor: MonitorTile,
	label  : LabelTile,
	status : StatusTile,
	tbar   : TbarTile,
	timer  : TimerTile,
	media  : MediaTile,
};

export function getTileModule (type) {
	return TILE_MODULES[type] || null;
}

export default TILE_MODULES;
