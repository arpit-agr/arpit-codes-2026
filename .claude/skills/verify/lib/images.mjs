import pixelmatch from "pixelmatch";
import { PNG } from "pngjs";
import sharp from "sharp";

// Colour levels per channel are this far apart in a stored baseline picture.
const LEVEL = 51;

/**
 * Rounds colours to a few levels. Text edges come in hundreds of shades that
 * make a picture large and tell a reviewer nothing. Both pictures of a
 * comparison are rounded, so an unchanged page still matches exactly.
 */
function reduceColours(png) {
	const { data } = png;
	for (let i = 0; i < data.length; i++) {
		if (i % 4 !== 3) data[i] = Math.round(data[i] / LEVEL) * LEVEL;
	}
	return png;
}

/** Turns a PNG buffer into the small lossless WebP kept in the baseline. */
export async function toBaseline(buffer) {
	const { data, width, height } = reduceColours(PNG.sync.read(buffer));
	return sharp(data, { raw: { width, height, channels: 4 } })
		.removeAlpha()
		.webp({ lossless: true, effort: 6 })
		.toBuffer();
}

async function fromBaseline(buffer) {
	const { data, info } = await sharp(buffer)
		.ensureAlpha()
		.raw()
		.toBuffer({ resolveWithObject: true });
	const png = new PNG({ width: info.width, height: info.height });
	data.copy(png.data);
	return png;
}

function pad(png, width, height) {
	if (png.width === width && png.height === height) return png;
	const out = new PNG({ width, height });
	PNG.bitblt(png, out, 0, 0, png.width, png.height, 0, 0);
	return out;
}

/** Compares two PNG buffers. A size change always counts as a difference. */
export function compare(before, after) {
	return difference(PNG.sync.read(before), PNG.sync.read(after));
}

/** Compares a picture kept in the baseline with a new PNG buffer. */
export async function compareToBaseline(kept, after) {
	return difference(
		await fromBaseline(kept),
		reduceColours(PNG.sync.read(after)),
	);
}

function difference(a, b) {
	const width = Math.max(a.width, b.width);
	const height = Math.max(a.height, b.height);
	const diff = new PNG({ width, height });
	const pixels = pixelmatch(
		pad(a, width, height).data,
		pad(b, width, height).data,
		diff.data,
		width,
		height,
		{ threshold: 0.1 },
	);
	const resized =
		a.width !== b.width || a.height !== b.height
			? `${a.width}×${a.height} → ${b.width}×${b.height}`
			: null;
	return { pixels, resized, diff: PNG.sync.write(diff) };
}

/**
 * Cuts a tall full-page screenshot into columns, and sets as many side by side
 * as fit, so the whole page can be read without being shrunk.
 */
export function contactSheets(buffer, columnHeight = 1500, maxWidth = 1700) {
	const page = PNG.sync.read(buffer);
	const gap = 16;
	const perSheet = Math.max(
		1,
		Math.floor((maxWidth + gap) / (page.width + gap)),
	);
	const columns = Math.ceil(page.height / columnHeight);
	const sheets = [];
	for (let first = 0; first < columns; first += perSheet) {
		const count = Math.min(perSheet, columns - first);
		const sheet = new PNG({
			width: count * page.width + (count - 1) * gap,
			height: Math.min(columnHeight, page.height - first * columnHeight),
		});
		// Magenta marks what is not part of the page.
		for (let i = 0; i < sheet.data.length; i += 4) {
			sheet.data.set([255, 0, 255, 255], i);
		}
		for (let c = 0; c < count; c++) {
			const y = (first + c) * columnHeight;
			const height = Math.min(columnHeight, page.height - y);
			const x = c * (page.width + gap);
			PNG.bitblt(page, sheet, 0, y, page.width, height, x, 0);
		}
		sheets.push(PNG.sync.write(sheet));
	}
	return sheets;
}
