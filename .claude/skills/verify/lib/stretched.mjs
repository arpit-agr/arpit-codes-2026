import { PNG } from "pngjs";

// A stem and its bar may miss each other by this much, in CSS pixels.
const MAX_GAP = 1.5;

/** Where the text colour starts and ends in one row of a picture. */
function inkIn(png, row, colour) {
	let start = -1;
	let end = -1;
	for (let x = 0; x < png.width; x++) {
		const i = (row * png.width + x) * 4;
		if (colour.every((value, n) => Math.abs(png.data[i + n] - value) < 80)) {
			if (start < 0) start = x;
			end = x + 1;
		}
	}
	return start < 0 ? null : { start, end };
}

/**
 * The bar under a stretched letter has to continue the letter's own stem.
 * Compares the last row of the letter with a row of the bar just below it.
 */
export async function stretchedLetters(page) {
	const letters = await page.evaluate(() => {
		const canvas = document.createElement("canvas").getContext("2d");
		return [...document.querySelectorAll(".stretched-letter")]
			.filter((el) => getComputedStyle(el, "::before").content !== "none")
			.map((el) => {
				const box = el.getBoundingClientRect();
				canvas.fillStyle = getComputedStyle(el).color;
				canvas.fillRect(0, 0, 1, 1);
				return {
					letter: el.textContent,
					colour: [...canvas.getImageData(0, 0, 1, 1).data.slice(0, 3)],
					clip: {
						x: box.left + scrollX,
						y: box.top + scrollY,
						width: box.width,
						height: box.height + 20,
					},
				};
			});
	});
	const problems = [];
	for (const { letter, colour, clip } of letters) {
		const shoot = async () =>
			PNG.sync.read(await page.screenshot({ clip, fullPage: true }));
		const whole = await shoot();
		const hide = await page.addStyleTag({
			content: ".stretched-letter::before { visibility: hidden !important }",
		});
		const alone = await shoot();
		await hide.evaluate((el) => el.remove());

		const scale = alone.width / clip.width;
		// Down from the middle of the letter to where it ends. Other text may follow.
		let foot = Math.round((alone.height - 20 * scale) / 2);
		while (foot + 1 < alone.height && inkIn(alone, foot + 1, colour)) foot++;
		const row = (offset) => foot + Math.round(offset * scale);
		const stem = inkIn(alone, row(-3), colour);
		const bar = inkIn(whole, row(6), colour);
		const gap =
			stem && bar
				? Math.max(
						Math.abs(stem.start - bar.start),
						Math.abs(stem.end - bar.end),
					) / scale
				: Infinity;
		if (gap > MAX_GAP) {
			problems.push(
				bar
					? `the bar under the stretched ${letter} is ${gap.toFixed(1)}px off its stem`
					: `there is no bar under the stretched ${letter}`,
			);
		}
	}
	return problems;
}
