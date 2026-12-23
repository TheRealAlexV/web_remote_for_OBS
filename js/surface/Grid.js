/**
 * Grid: pure geometry helpers for surface page layout.
 *
 * grid = { cols, rowH, gap }. Tiles use cell coordinates: { x, y, w, h }.
 * No DOM access; callers pass the container rect from getBoundingClientRect().
 */

export function inBounds (candidate, grid) {
	if (!candidate || !grid)
		return false;

	const cols = Math.max(1, Math.floor(Number(grid.cols) || 12));
	const x = Number(candidate.x);
	const y = Number(candidate.y);
	const w = Number(candidate.w);
	const h = Number(candidate.h);

	if (![x, y, w, h].every(Number.isFinite))
		return false;

	return x >= 0 && y >= 0 && w >= 1 && h >= 1 && x + w <= cols;
}

export function cellFromPoint (point, grid, rect) {
	if (!point || !grid || !rect)
		return null;

	const cols = Math.max(1, Math.floor(Number(grid.cols) || 12));
	const gap  = Math.max(0, Number(grid.gap) || 0);
	const rowH = Math.max(1, Number(grid.rowH) || 64);
	const width  = Number(rect.width) || 0;
	const height = Number(rect.height) || 0;

	if (width <= 0 || height <= 0)
		return null;

	const cellW = (width - gap * (cols - 1)) / cols;

	if (cellW <= 0)
		return null;

	const px = Number(point.x) - (Number(rect.left) || 0);
	const py = Number(point.y) - (Number(rect.top) || 0);

	if (!Number.isFinite(px) || !Number.isFinite(py) || px < 0 || py < 0 || px > width || py > height)
		return null;

	const col = Math.min(cols - 1, Math.floor(px / (cellW + gap)));
	const row = Math.max(0, Math.floor(py / (rowH + gap)));

	return { x: Math.max(0, col), y: row };
}

export function collides (tiles, candidate, grid) {
	if (!candidate || !Array.isArray(tiles))
		return false;

	for (const tile of tiles) {
		if (!tile)
			continue;

		if (tile === candidate)
			continue;

		if (candidate.id && tile.id && candidate.id === tile.id)
			continue;

		const overlapX = tile.x < candidate.x + candidate.w && tile.x + tile.w > candidate.x;
		const overlapY = tile.y < candidate.y + candidate.h && tile.y + tile.h > candidate.y;

		if (overlapX && overlapY)
			return true;
	}

	return false;
}

export function firstFreeSlot (tiles, grid, size = {}) {
	const cols = Math.max(1, Math.floor(Number(grid && grid.cols) || 12));
	const w = Math.max(1, Math.floor(Number(size.w) || 1));
	const h = Math.max(1, Math.floor(Number(size.h) || 1));

	if (w > cols)
		return null;

	const list = Array.isArray(tiles) ? tiles : [];
	let maxBottom = 0;

	for (const t of list) {
		if (!t)
			continue;

		maxBottom = Math.max(maxBottom, (Number(t.y) || 0) + (Number(t.h) || 1));
	}

	for (let y = 0; y <= maxBottom; y++) {
		for (let x = 0; x + w <= cols; x++) {
			const cand = { x, y, w, h };

			if (!collides(list, cand, grid))
				return { x, y };
		}
	}

	return { x: 0, y: maxBottom + 1 };
}

/**
 * autoflow(tiles, cols): stable row-major compactor.
 * Tiles are sorted by (y, x) then packed left to right, wrapping to the next
 * row. Returns new tile objects; the input array and its tiles are untouched.
 */
export function autoflow (tiles, cols = 12) {
	const width = Math.max(1, Math.floor(Number(cols) || 12));
	const list = (Array.isArray(tiles) ? tiles : [])
		.map((tile, index) => ({ tile, index }))
		.filter((entry) => entry.tile && typeof entry.tile === 'object')
		.sort((a, b) => ((Number(a.tile.y) || 0) - (Number(b.tile.y) || 0))
			|| ((Number(a.tile.x) || 0) - (Number(b.tile.x) || 0))
			|| (a.index - b.index));

	const out = [];
	let x = 0;
	let y = 0;
	let rowH = 0;

	for (const { tile } of list) {
		const w = Math.max(1, Math.min(width, Math.floor(Number(tile.w) || 1)));
		const h = Math.max(1, Math.floor(Number(tile.h) || 1));

		if (x + w > width) {
			x = 0;
			y += Math.max(1, rowH);
			rowH = 0;
		}

		out.push({ ...tile, x, y, w, h });
		x += w;
		rowH = Math.max(rowH, h);
	}

	return out;
}
