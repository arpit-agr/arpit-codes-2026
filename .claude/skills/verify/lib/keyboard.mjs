import { compare } from "./images.mjs";

/**
 * The key that moves to the next stop, links included. On a Mac, WebKit skips
 * links on Tab, as Safari does by default, and Option+Tab reaches them.
 */
function tabKey(page) {
	const engine = page.context().browser().browserType().name();
	return engine === "webkit" && process.platform === "darwin"
		? "Alt+Tab"
		: "Tab";
}

/** Runs in the page. Lists what a keyboard user should be able to reach. */
function listFocusable() {
	const selector =
		"a[href], button, input, select, textarea, summary, iframe, audio[controls], video[controls], [contenteditable], [tabindex]";
	window.__focusable = [...document.querySelectorAll(selector)].filter(
		(el) =>
			el.tabIndex >= 0 &&
			!el.disabled &&
			!el.closest("[inert]") &&
			el.checkVisibility({ visibilityProperty: true }),
	);
	return window.__focusable.map((el) =>
		(el.getAttribute("aria-label") ?? el.textContent)
			.trim()
			.replace(/\s+/g, " ")
			.slice(0, 60),
	);
}

/** Runs in the page. Describes the focused element and whether it can be seen. */
function describeFocus() {
	const el = document.activeElement;
	if (!el || el === document.body || el === document.documentElement) {
		return null;
	}
	const box = el.getBoundingClientRect();
	const left = Math.max(0, box.left);
	const top = Math.max(0, box.top);
	const right = Math.min(document.documentElement.clientWidth, box.right);
	const bottom = Math.min(window.innerHeight, box.bottom);
	const onScreen = right - left >= 1 && bottom - top >= 1;
	// Sample a grid: focus is hidden only when something covers every point. A link
	// that wraps has a box for each line, and the space between them isn't its own.
	const seen =
		onScreen &&
		[...el.getClientRects()].some((line) =>
			[0.1, 0.3, 0.5, 0.7, 0.9].some((x) =>
				[0.2, 0.5, 0.8].some((y) =>
					el.contains(
						document.elementFromPoint(
							line.left + line.width * x,
							line.top + line.height * y,
						),
					),
				),
			),
		);
	return {
		// Controls the browser draws itself, such as CSS scroll buttons, report the
		// element they belong to, but that element does not match :focus.
		index: el.matches(":focus") ? window.__focusable.indexOf(el) : -1,
		label: el.textContent.trim().replace(/\s+/g, " ").slice(0, 60),
		tag: el.tagName.toLowerCase(),
		className: el.className,
		onScreen,
		seen,
		box: { left, top, right, bottom },
	};
}

/** Lets the browser paint, so a picture never shows the state before. */
const painted = (page) =>
	page.evaluate(
		() =>
			new Promise((resolve) =>
				requestAnimationFrame(() => requestAnimationFrame(resolve)),
			),
	);

async function photograph(page, { left, top, right, bottom }) {
	// Phones zoom out when a page is too wide, so ask the page, not Playwright.
	const { width, height } = await page.evaluate(() => ({
		width: innerWidth,
		height: innerHeight,
	}));
	const margin = 8;
	const x = Math.max(0, Math.floor(left - margin));
	const y = Math.max(0, Math.floor(top - margin));
	await painted(page);
	return page.screenshot({
		clip: {
			x,
			y,
			width: Math.min(width, Math.ceil(right + margin)) - x,
			height: Math.min(height, Math.ceil(bottom + margin)) - y,
		},
		scale: "css",
	});
}

/**
 * Pictures a control the browser draws around an element, such as a scroll
 * button. It can sit well outside the element, so take in more of the page, and
 * leave out sticky parts, which move with the scroll direction.
 */
async function photographAround(page, box) {
	const setVisibility = (value) =>
		page.evaluate((visibility) => {
			for (const el of document.querySelectorAll("body *")) {
				if (/sticky|fixed/.test(getComputedStyle(el).position)) {
					el.style.visibility = visibility;
				}
			}
		}, value);
	await setVisibility("hidden");
	const picture = await photograph(page, {
		left: box.left,
		top: box.top,
		right: box.right,
		bottom: box.bottom + 100,
	});
	await setVisibility("");
	return picture;
}

const differs = (a, b) => compare(a, b).pixels >= 20;

/** Compares the focused element with itself unfocused, in real pixels. */
async function focusShows(page, box) {
	const focused = await photograph(page, box);
	const handle = await page.evaluateHandle(() => {
		const el = document.activeElement;
		el.blur();
		return el;
	});
	const unfocused = await photograph(page, box);
	await handle.evaluate((el) => el.focus({ preventScroll: true }));
	return differs(focused, unfocused);
}

/** Tabs through the whole page and back. Returns the order and any problems. */
export async function walk(page, url) {
	const tab = tabKey(page);
	const problems = [];
	const drawnByBrowser = [];
	await page.goto(url, { waitUntil: "networkidle" });
	const expected = await page.evaluate(listFocusable);
	const order = [];
	const limit = expected.length + 20;
	let left = false;
	for (let press = 0; press < limit; press++) {
		await page.keyboard.press(tab);
		await painted(page);
		const focus = await page.evaluate(describeFocus);
		if (!focus) {
			left = true;
			break;
		}
		const drawn = focus.index < 0;
		const label = drawn
			? `(browser control on ${focus.tag}.${focus.className})`
			: expected[focus.index];
		order.push(label);
		if (!focus.onScreen) problems.push(`"${label}" takes focus off screen`);
		else if (!focus.seen) problems.push(`"${label}" is covered while focused`);
		else if (drawn) {
			// Script can't move focus back to these, so compare them at the end.
			drawnByBrowser.push({
				label,
				box: focus.box,
				scroll: await page.evaluate(() => scrollY),
				focused: await photographAround(page, focus.box),
			});
		} else if (!(await focusShows(page, focus.box))) {
			problems.push(`"${label}" shows no visible focus style`);
		}
	}
	if (!left) problems.push(`focus never leaves the page (${limit} tabs)`);

	const reached = order.filter(
		(label) => !label.startsWith("(browser control"),
	);
	if (JSON.stringify(reached) !== JSON.stringify(expected)) {
		const missed = expected.filter((label) => !reached.includes(label));
		problems.push(
			missed.length
				? `Tab never reaches: ${missed.join(", ")}`
				: "Tab order does not follow the page order",
		);
	}

	// Shift+Tab from the last stop has to lead back to the first one.
	await page.evaluate(() => window.__focusable.at(-1)?.focus());
	const back = [expected.length - 1];
	for (let press = 0; press < limit && back.at(-1) !== 0; press++) {
		await page.keyboard.press(`Shift+${tab}`);
		await painted(page);
		const focus = await page.evaluate(describeFocus);
		if (!focus) break;
		if (focus.index >= 0) back.push(focus.index);
	}
	if (
		back.join() !==
		expected
			.map((_, i) => i)
			.reverse()
			.join()
	) {
		problems.push("Shift+Tab does not walk back through the same stops");
	}

	for (const { label, box, scroll, focused } of drawnByBrowser) {
		await page.goto(url, { waitUntil: "networkidle" });
		await page.evaluate(
			(top) => scrollTo({ top, behavior: "instant" }),
			scroll,
		);
		if (!differs(focused, await photographAround(page, box))) {
			problems.push(`"${label}" shows no visible focus style`);
		}
	}
	return { order, problems };
}

/** Presses Enter on the skip link and on every link to a place on the page. */
export async function followInPageLinks(page, url) {
	const tab = tabKey(page);
	const problems = [];
	await page.goto(url, { waitUntil: "load" });
	const links = await page.evaluate(() =>
		[...document.querySelectorAll("a[href*='#']")]
			.map((el, index) => ({
				index,
				text: el.textContent.trim().replace(/\s+/g, " "),
				hash: el.hash,
				samePage:
					el.pathname === location.pathname && el.origin === location.origin,
			}))
			.filter((link) => link.samePage),
	);
	for (const link of links) {
		await page.goto(url, { waitUntil: "load" });
		await page.evaluate(
			(i) => document.querySelectorAll("a[href*='#']")[i].focus(),
			link.index,
		);
		await page.keyboard.press("Enter");
		await page.waitForTimeout(250);
		const result = await page.evaluate((hash) => {
			const id = decodeURIComponent(hash.slice(1));
			const target = document.getElementById(id);
			if (!target)
				return id === "top" && scrollY === 0 ? "ok" : "has no target";
			const box = target.getBoundingClientRect();
			if (box.bottom <= 0 || box.top >= innerHeight) {
				return "leaves its target off screen";
			}
			// Test the first visible line of the target, where the eye lands.
			const x = Math.min(
				innerWidth - 1,
				box.left + Math.min(20, box.width / 2),
			);
			const y = Math.max(0, box.top) + Math.min(10, box.height / 2);
			const hit = document.elementFromPoint(x, y);
			return hit && (target.contains(hit) || hit.contains(target))
				? "ok"
				: "leaves its target covered";
		}, link.hash);
		if (result !== "ok")
			problems.push(`"${link.text}" (${link.hash}) ${result}`);
	}

	await page.goto(url, { waitUntil: "load" });
	await page.keyboard.press(tab);
	const skip = await page.evaluate(
		() => document.activeElement?.getAttribute("href") ?? "",
	);
	if (!skip.startsWith("#")) {
		problems.push("the first Tab stop is not a skip link");
	} else {
		await page.keyboard.press("Enter");
		await page.keyboard.press(tab);
		const inside = await page.evaluate(
			(hash) =>
				document.querySelector(hash)?.contains(document.activeElement) ?? false,
			skip,
		);
		if (!inside)
			problems.push("Tab after the skip link lands outside the main content");
	}
	return { followed: links.length, problems };
}
