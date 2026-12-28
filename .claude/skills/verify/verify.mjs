// Checks the built site the way a visitor meets it.
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import axe from "axe-core";
import * as playwright from "playwright";
import { compareToBaseline, contactSheets, toBaseline } from "./lib/images.mjs";
import { followInPageLinks, walk } from "./lib/keyboard.mjs";
import { checkExternal, checkLocal, collectUrls } from "./lib/links.mjs";
import { serve } from "./lib/server.mjs";
import { stretchedLetters } from "./lib/stretched.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, "../../..");
const SITE = path.join(REPO, "_site");
const OUTPUT = path.join(HERE, "output");

const { values: args } = parseArgs({
	options: {
		"save-baseline": { type: "boolean", default: false },
		"baseline-dir": {
			type: "string",
			default: path.join(HERE, "baseline", process.platform),
		},
	},
});
const BASELINE = path.resolve(args["baseline-dir"]);

// Views checked at the same time in each browser.
const LANES = Math.max(1, Math.floor(os.availableParallelism() / 2));
const ENGINES = ["chromium", "webkit"];
const SCHEMES = ["light", "dark"];
// Real pixel densities, so each size downloads the images a visitor would.
const SIZES = {
	phone: {
		viewport: { width: 390, height: 844 },
		deviceScaleFactor: 3,
		isMobile: true,
		hasTouch: true,
	},
	laptop: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 },
	wide: { viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 },
};
const AXE_TAGS = [
	"wcag2a",
	"wcag2aa",
	"wcag21a",
	"wcag21aa",
	"wcag22aa",
	"best-practice",
];
// Dark mode has the same layout as light, only recoloured, so the baseline keeps
// it at one size. Every dark page is still opened, checked and put in look/.
const inBaseline = (name) => !/-(phone|wide)-dark\b/.test(name);
// Two runs of an unchanged site differ by 0 pixels; this only absorbs noise.
const MAX_CHANGED_PIXELS = 10;
const MAX_WEIGHT_GROWTH = 1.02;
// WebKit sometimes stops answering when the computer is busy. A view normally
// takes under half a minute.
const MAX_VISIT = 3 * 60_000;

// fail: broken. changed: differs from the baseline, so someone has to look.
// unchecked: this run could not find out. known: already in the baseline.
const findings = [];
const add = (level, area, text) => findings.push({ level, area, text });
const describeItem = ({ rule, target, help }) =>
	`${rule} on ${target} (${help})`;
const UNDECIDED = "; axe can't decide, look yourself";
const kb = (bytes) => `${(bytes / 1000).toFixed(1)} kB`;

function build() {
	fs.rmSync(SITE, { recursive: true, force: true });
	if (!fs.existsSync(path.join(REPO, "node_modules"))) {
		execFileSync("npm", ["ci"], { cwd: REPO, stdio: "inherit" });
	}
	const { status } = spawnSync("npm", ["run", "build"], {
		cwd: REPO,
		stdio: "inherit",
	});
	if (status !== 0) {
		console.error("\nThe build failed, so nothing else was checked.");
		process.exit(1);
	}
}

/** Built pages as { name, path }, such as { name: "home", path: "/" }. */
function listPages() {
	return fs
		.readdirSync(SITE, { recursive: true })
		.filter((file) => file.endsWith(".html"))
		.sort()
		.map((file) => {
			const url = `/${file.split(path.sep).join("/")}`.replace(
				/index\.html$/,
				"",
			);
			const name = url
				.replace(/\.html$/, "")
				.replace(/^\/|\/$/g, "")
				.replaceAll("/", "-");
			return { name: name || "home", path: url };
		});
}

/** Scrolls down the page and along any sideways scroller, then back. */
async function scrollThrough(page) {
	await page.evaluate(async () => {
		const pause = () => new Promise((resolve) => setTimeout(resolve, 60));
		for (
			let y = 0;
			y < document.documentElement.scrollHeight;
			y += innerHeight / 2
		) {
			scrollTo({ top: y, behavior: "instant" });
			await pause();
		}
		for (const el of document.querySelectorAll("body *")) {
			if (!["auto", "scroll"].includes(getComputedStyle(el).overflowX))
				continue;
			for (let x = 0; x < el.scrollWidth; x += el.clientWidth / 2) {
				el.scrollTo({ left: x, behavior: "instant" });
				await pause();
			}
			el.scrollTo({ left: 0, behavior: "instant" });
		}
		scrollTo({ top: 0, behavior: "instant" });
	});
	await page.waitForLoadState("networkidle");
	await page.waitForTimeout(200);
}

function weigh(log) {
	const weight = { requests: log.length, bytes: 0, byType: {} };
	for (const { type, bytes } of log) {
		const group = type.startsWith("text/html")
			? "html"
			: type.startsWith("text/css")
				? "css"
				: type.startsWith("text/javascript")
					? "js"
					: type.split("/")[0];
		weight.bytes += bytes;
		weight.byType[group] = (weight.byType[group] ?? 0) + bytes;
	}
	return weight;
}

/** Opens the page with an empty cache, like a first visit, and scrolls it. */
async function firstVisit(browser, server, url, options) {
	const context = await browser.newContext(options);
	const page = await context.newPage();
	const errors = [];
	page.on("console", (message) => {
		if (message.type() === "error") errors.push(message.text());
	});
	page.on("pageerror", (error) => errors.push(error.message));
	server.takeLog();
	await page.goto(url, { waitUntil: "networkidle" });
	const log = server.takeLog();
	const firstView = weigh(log);
	await scrollThrough(page);
	log.push(...server.takeLog());
	return { context, page, errors, log, firstView, wholePage: weigh(log) };
}

/**
 * With `sizes="auto"`, Chromium sometimes downloads a second, larger image for
 * the same layout. That only ever adds weight, so the lightest of three visits
 * is the one that can be compared between runs. The others are reported.
 */
async function lightestVisit(browser, server, url, options) {
	const visits = [];
	for (let i = 0; i < 3; i++) {
		visits.push(await firstVisit(browser, server, url, options));
	}
	visits.sort((a, b) => a.wholePage.bytes - b.wholePage.bytes);
	const [lightest, ...others] = visits;
	for (const { context } of others) await context.close();
	const otherWeights = others
		.map(({ wholePage }) => wholePage.bytes)
		.filter((bytes) => bytes !== lightest.wholePage.bytes);
	return { ...lightest, otherWeights: [...new Set(otherWeights)] };
}

/**
 * Pictures a page or an element once nothing in it moves any more. Resizing for
 * a full-page picture can make the browser choose other image files, and images
 * that decode in the background can be missing, so settle both first.
 */
async function steadyScreenshot(page, subject, options = {}) {
	await page.evaluate(async () => {
		for (const img of document.images) {
			const chosen = img.currentSrc;
			if (!chosen) continue;
			for (const source of img.parentElement.querySelectorAll("source")) {
				source.remove();
			}
			img.removeAttribute("srcset");
			img.decoding = "sync";
			img.src = chosen;
		}
		await Promise.allSettled([...document.images].map((img) => img.decode()));
	});
	let last;
	for (let attempt = 0; attempt < 6; attempt++) {
		const shot = await subject.screenshot({ ...options, scale: "css" });
		if (last?.equals(shot)) return shot;
		last = shot;
		await page.waitForTimeout(100);
	}
	return last;
}

/** Everything about one page in one browser, size and colour scheme. */
async function visit(browser, server, sitePage, size, scheme, id) {
	const url = server.origin + sitePage.path;
	const { context, page, errors, log, firstView, wholePage, otherWeights } =
		await lightestVisit(browser, server, url, {
			...SIZES[size],
			colorScheme: scheme,
			reducedMotion: "reduce",
		});

	for (const { path: missing } of log.filter((entry) => entry.status === 404)) {
		add(
			"fail",
			"Links",
			`${id}: the page asks for ${missing}, which is missing`,
		);
	}
	const state = await page.evaluate(async () => {
		await document.fonts.ready;
		const root = document.documentElement;
		return {
			brokenImages: [...document.images]
				.filter((img) => !img.complete || img.naturalWidth === 0)
				.map((img) => img.getAttribute("src")),
			failedFonts: [...document.fonts]
				.filter(
					(font) =>
						font.status === "error" && !font.family.includes("Fallback"),
				)
				.map((font) => font.family),
			sideways: root.scrollWidth - root.clientWidth,
		};
	});
	for (const src of state.brokenImages)
		add("fail", "Page", `${id}: image ${src} did not load`);
	for (const font of state.failedFonts)
		add("fail", "Page", `${id}: font ${font} did not load`);
	for (const error of errors)
		add("fail", "Page", `${id}: console error: ${error}`);
	if (state.sideways > 0) {
		add(
			"fail",
			"Page",
			`${id}: the page scrolls sideways by ${state.sideways}px`,
		);
	}

	const shots = {};
	shots[id] = await steadyScreenshot(page, page, { fullPage: true });
	// A full-page screenshot misses what a sideways scroller hides, so also
	// photograph each scroller at its far end.
	const scrollers = await page.evaluateHandle(() =>
		[...document.querySelectorAll("body *")].filter(
			(el) =>
				["auto", "scroll"].includes(getComputedStyle(el).overflowX) &&
				el.scrollWidth > el.clientWidth + 1,
		),
	);
	const count = await scrollers.evaluate((list) => list.length);
	for (let i = 0; i < count; i++) {
		const scroller = await scrollers.evaluateHandle((list, n) => list[n], i);
		await scroller.evaluate((el) =>
			el.scrollTo({ left: el.scrollWidth, behavior: "instant" }),
		);
		await page.waitForTimeout(200);
		shots[`${id}-scroller-${i + 1}-end`] = await steadyScreenshot(
			page,
			scroller,
		);
		await scroller.evaluate((el) =>
			el.scrollTo({ left: 0, behavior: "instant" }),
		);
	}

	await page.evaluate(() => scrollTo({ top: 0, behavior: "instant" }));
	for (const problem of await stretchedLetters(page)) {
		add("fail", "Page", `${id}: ${problem}`);
	}
	await page.evaluate(axe.source);
	const result = await page.evaluate(
		(tags) =>
			window.axe.run(document, {
				runOnly: { type: "tag", values: tags },
				resultTypes: ["violations", "incomplete"],
			}),
		AXE_TAGS,
	);
	// Decorative ::before and ::after boxes, like the stretched letters and the stretched card
	// links, stop axe from reading the background. Measure contrast without them.
	await page.addStyleTag({
		content: "*::before, *::after { display: none !important }",
	});
	// Axe also can't judge text that a sideways scroller hides, so measure at each
	// stop along it. What stays undecided at every stop is left for review.
	const contrast = await page.evaluate(async () => {
		const measure = () =>
			window.axe.run(document, {
				runOnly: ["color-contrast"],
				resultTypes: ["violations", "incomplete"],
			});
		const targets = (rules) =>
			new Set(
				rules.flatMap((rule) =>
					rule.nodes.map((node) => node.target.join(" ")),
				),
			);
		const all = await measure();
		for (const el of document.querySelectorAll("body *")) {
			if (!["auto", "scroll"].includes(getComputedStyle(el).overflowX))
				continue;
			const step = el.clientWidth / 2;
			for (let x = step; x < el.scrollWidth - step; x += step) {
				el.scrollTo({ left: x, behavior: "instant" });
				const now = await measure();
				const undecided = targets(now.incomplete);
				for (const rule of all.incomplete) {
					rule.nodes = rule.nodes.filter((node) =>
						undecided.has(node.target.join(" ")),
					);
				}
				const known = targets(all.violations);
				for (const rule of now.violations) {
					rule.nodes = rule.nodes.filter(
						(node) => !known.has(node.target.join(" ")),
					);
					all.violations.push(rule);
				}
			}
			el.scrollTo({ left: 0, behavior: "instant" });
		}
		return { violations: all.violations, incomplete: all.incomplete };
	});
	const merge = (kind) => [
		...result[kind].filter((rule) => rule.id !== "color-contrast"),
		...contrast[kind],
	];
	const flatten = (rules) =>
		rules.flatMap((rule) =>
			rule.nodes.map((node) => ({
				rule: rule.id,
				target: node.target.join(" "),
				help: rule.help,
			})),
		);
	const accessibility = {
		violations: flatten(merge("violations")),
		needsReview: flatten(merge("incomplete")),
	};

	const keyboard = await walk(page, url);
	const inPage = await followInPageLinks(page, url);
	for (const problem of [...keyboard.problems, ...inPage.problems]) {
		add("fail", "Keyboard", `${id}: ${problem}`);
	}
	server.takeLog();
	await context.close();
	return {
		shots,
		record: {
			firstView,
			wholePage,
			otherWeights,
			accessibility,
			tabOrder: keyboard.order,
			inPageLinksFollowed: inPage.followed,
		},
	};
}

/** Gives up on a promise that takes too long, instead of waiting for ever. */
function within(ms, promise) {
	let timer;
	const late = new Promise((_, reject) => {
		timer = setTimeout(
			() => reject(new Error(`no answer in ${ms / 1000} seconds`)),
			ms,
		);
	});
	return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** WCAG 1.4.10: at 320px, the same as 400% zoom, nothing may scroll sideways. */
async function checkReflow(browser, server, sitePage, engine) {
	const page = await browser.newPage({ viewport: { width: 320, height: 640 } });
	await page.goto(server.origin + sitePage.path, { waitUntil: "networkidle" });
	const sideways = await page.evaluate(
		() =>
			document.documentElement.scrollWidth -
			document.documentElement.clientWidth,
	);
	if (sideways > 0) {
		add(
			"fail",
			"Accessibility",
			`${engine}-${sitePage.name}: at 320px wide the page scrolls sideways by ${sideways}px`,
		);
	}
	await page.close();
}

async function runEngine(engine, pages) {
	let browser;
	try {
		browser = await playwright[engine].launch();
	} catch (error) {
		add(
			"unchecked",
			"Browsers",
			`${engine} did not start: ${error.message.split("\n")[0]}`,
		);
		return null;
	}
	const run = { version: browser.version(), records: {}, shots: {}, urls: {} };
	const visits = pages.flatMap((sitePage) =>
		Object.keys(SIZES).flatMap((size) =>
			SCHEMES.map((scheme) => ({
				sitePage,
				size,
				scheme,
				id: `${engine}-${sitePage.name}-${size}-${scheme}`,
			})),
		),
	);
	const queue = [...visits];
	// Each lane has its own server, so their page weights never mix.
	const lane = async () => {
		for (let next; (next = queue.shift()); ) {
			const { sitePage, size, scheme, id } = next;
			// A second try gets its own browser, in case the first one hangs.
			for (const lastTry of [false, true]) {
				const server = await serve(SITE);
				const own = lastTry ? await playwright[engine].launch() : browser;
				const found = findings.length;
				try {
					const { shots, record } = await within(
						MAX_VISIT,
						visit(own, server, sitePage, size, scheme, id),
					);
					Object.assign(run.shots, shots);
					run.records[id] = record;
					break;
				} catch (error) {
					const [reason] = error.message.split("\n");
					if (lastTry) {
						add(
							"fail",
							"Page",
							`${id}: the checks could not finish: ${reason}`,
						);
					} else {
						console.error(`${id}: ${reason}. Trying again.`);
						// Drop what the first try found, so nothing is listed twice.
						for (let i = findings.length - 1; i >= found; i--) {
							if (findings[i].text.startsWith(`${id}: `)) findings.splice(i, 1);
						}
					}
				} finally {
					server.close();
					if (lastTry) await within(10_000, own.close()).catch(() => {});
				}
			}
		}
	};
	await Promise.all(Array.from({ length: LANES }, lane));
	run.records = Object.fromEntries(
		visits
			.filter(({ id }) => run.records[id])
			.map(({ id }) => [id, run.records[id]]),
	);

	await within(10_000, browser.close()).catch(() => {});
	browser = await playwright[engine].launch();
	const server = await serve(SITE);
	for (const sitePage of pages) {
		await checkReflow(browser, server, sitePage, engine);
		const page = await browser.newPage();
		await page.goto(server.origin + sitePage.path);
		run.urls[sitePage.path] = await page.evaluate(collectUrls);
		run.home ??= await page.evaluate(
			() => document.querySelector("link[rel='canonical']")?.href,
		);
		await page.close();
	}
	await browser.close();
	await server.close();
	return run;
}

async function checkLinks(run) {
	const home = new URL(run.home ?? "http://localhost/");
	const external = new Map();
	const counts = { local: 0, externalOk: 0, externalUnchecked: 0, broken: 0 };
	const seen = new Set();
	for (const [from, urls] of Object.entries(run.urls)) {
		for (const { url: raw } of urls) {
			let url;
			try {
				url = new URL(raw, new URL(from, home));
			} catch {
				counts.broken++;
				add("fail", "Links", `${from}: "${raw}" is not a valid URL`);
				continue;
			}
			if (seen.has(from + url.href)) continue;
			seen.add(from + url.href);
			if (url.origin === home.origin) {
				counts.local++;
				const problem = checkLocal(SITE, url);
				if (problem) {
					counts.broken++;
					add("fail", "Links", `${from}: ${problem}`);
				}
			} else if (url.protocol === "mailto:") {
				if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(url.pathname)) {
					counts.broken++;
					add("fail", "Links", `${from}: "${raw}" is not a valid address`);
				}
			} else if (url.protocol.startsWith("http")) {
				external.set(url.href, from);
			}
		}
	}
	await Promise.all(
		[...external].map(async ([url, from]) => {
			const { state, why } = await checkExternal(url);
			if (state === "ok") counts.externalOk++;
			if (state === "broken") {
				counts.broken++;
				add("fail", "Links", `${from}: ${url} is broken (${why})`);
			}
			if (state === "unchecked") {
				counts.externalUnchecked++;
				add("unchecked", "Links", `${url} (${why})`);
			}
		}),
	);
	return counts;
}

/** Without a baseline, every problem counts: there is no list of known ones. */
function judgeAccessibility(report, baseline) {
	const keyOf = ({ rule, target }) => `${rule} on ${target}`;
	for (const [level, list] of [
		["fail", "violations"],
		[baseline ? "changed" : "unchecked", "needsReview"],
	]) {
		for (const [id, now] of Object.entries(report.visits)) {
			const old = new Set(baseline?.visits[id]?.accessibility[list].map(keyOf));
			for (const item of now.accessibility[list]) {
				add(
					old.has(keyOf(item)) ? "known" : level,
					"Accessibility",
					`${id}: ${describeItem(item)}${list === "needsReview" ? UNDECIDED : ""}`,
				);
			}
		}
	}
}

async function compareWithBaseline(report, shots) {
	const file = path.join(BASELINE, "report.json");
	if (!fs.existsSync(file)) {
		add(
			"unchecked",
			"Baseline",
			`there is no baseline in ${path.relative(REPO, BASELINE)}. Text is drawn differently on each system, so save one of main on this machine with --save-baseline --baseline-dir <folder>, then compare with it using --baseline-dir <folder>`,
		);
		judgeAccessibility(report);
		return;
	}
	const baseline = JSON.parse(fs.readFileSync(file, "utf8"));

	for (const engine of Object.keys(report.browsers)) {
		const [was, is] = [baseline.browsers[engine], report.browsers[engine]];
		if (was !== is) {
			add(
				"unchecked",
				"Visual",
				`${engine} is ${is} but the baseline used ${was ?? "none"}, so picture differences may come from the browser`,
			);
		}
	}

	for (const [id, now] of Object.entries(report.visits)) {
		const before = baseline.visits[id];
		if (!before) {
			add(
				"changed",
				"Baseline",
				`${id} is new, so there is nothing to compare it with`,
			);
			continue;
		}
		for (const view of ["firstView", "wholePage"]) {
			const label = view === "firstView" ? "first view" : "whole page";
			const [a, b] = [before[view], now[view]];
			if (b.bytes > a.bytes * MAX_WEIGHT_GROWTH) {
				add(
					"changed",
					"Weight",
					`${id}: ${label} grew from ${kb(a.bytes)} to ${kb(b.bytes)}`,
				);
			}
			if (b.requests > a.requests) {
				add(
					"changed",
					"Weight",
					`${id}: ${label} went from ${a.requests} to ${b.requests} requests`,
				);
			}
		}
		if (JSON.stringify(before.tabOrder) !== JSON.stringify(now.tabOrder)) {
			add("changed", "Keyboard", `${id}: the Tab order is different`);
		}
	}
	for (const id of Object.keys(baseline.visits)) {
		const engine = id.split("-")[0];
		if (report.browsers[engine] && !report.visits[id]) {
			add(
				"changed",
				"Baseline",
				`${id} is in the baseline but was not checked now`,
			);
		}
	}

	judgeAccessibility(report, baseline);

	for (const [name, shot] of Object.entries(shots)) {
		if (!inBaseline(name)) continue;
		const old = path.join(BASELINE, "screenshots", `${name}.webp`);
		if (!fs.existsSync(old)) {
			add("changed", "Visual", `${name}: no baseline picture`);
			continue;
		}
		const { pixels, resized, diff } = await compareToBaseline(
			fs.readFileSync(old),
			shot,
		);
		if (pixels > MAX_CHANGED_PIXELS || resized) {
			fs.mkdirSync(path.join(OUTPUT, "diffs"), { recursive: true });
			fs.writeFileSync(path.join(OUTPUT, "diffs", `${name}.png`), diff);
			add(
				"changed",
				"Visual",
				`${name}: ${pixels} pixels differ${resized ? `, size ${resized}` : ""} (diffs/${name}.png)`,
			);
		}
	}
}

/** Merges findings that differ only by browser, size or scheme. */
function group(items) {
	const groups = new Map();
	for (const { area, text } of items) {
		const match = text.match(/^((?:chromium|webkit)-\S+): (.*)$/s);
		const key = `**${area}**: ${match ? match[2] : text}`;
		if (!groups.has(key)) groups.set(key, []);
		if (match) groups.get(key).push(match[1]);
	}
	const total = Object.keys(SIZES).length * SCHEMES.length * ENGINES.length;
	return [...groups].map(([key, ids]) => {
		if (!ids.length) return `- ${key}`;
		const where =
			ids.length >= total ? `all ${ids.length} views` : ids.join(", ");
		return `- ${key} — ${where}`;
	});
}

/** What is left for a person, or an agent, to do after this run. */
function nextSteps(of) {
	const folder = path.relative(REPO, OUTPUT);
	const pictures = [
		...new Set(
			of("changed")
				.map(({ text }) => text.match(/^(\S+): .*\(diffs\//)?.[1])
				.filter(Boolean),
		),
	];
	const steps = [
		`Look at the pages you changed in ${folder}/look/, in both browsers, every size, light and dark. This run can't tell whether a page looks right.`,
	];
	if (of("fail").length) {
		steps.unshift("Fix everything under Broken. Don't loosen a check to pass.");
	}
	if (pictures.length) {
		steps.push(
			`Open ${folder}/diffs/ for the ${pictures.length} pictures that changed. A difference you can't explain is a bug.`,
			"If you meant every difference, run again with --save-baseline, commit the new baseline with the change, and say in the pull request what changed in it.",
		);
	}
	steps.push(
		"Report whether WebKit ran, what was not checked, and which differences you meant.",
	);
	return ["## Next", "", ...steps.map((step, i) => `${i + 1}. ${step}`), ""];
}

function summarise(report) {
	const of = (level) => findings.filter((finding) => finding.level === level);
	const verdict = of("fail").length
		? "FAIL"
		: of("changed").length
			? "CHANGED: look at each difference"
			: Object.keys(report.browsers).length < ENGINES.length
				? "INCOMPLETE: a browser did not run"
				: of("unchecked").length
					? "PASS, but parts were not checked"
					: "PASS";
	const lines = [
		`# ${verdict}`,
		"",
		`Commit ${report.commit}, ${report.date}, ${report.platform}.`,
		"",
		...ENGINES.map((engine) =>
			report.browsers[engine]
				? `- ${engine} ${report.browsers[engine]} ran`
				: `- ${engine} DID NOT RUN`,
		),
		"",
	];
	for (const [level, title] of [
		["fail", "Broken"],
		["changed", "Different from the baseline"],
		["unchecked", "Not checked"],
		["known", "Known since the baseline"],
	]) {
		if (of(level).length)
			lines.push(`## ${title}`, "", ...group(of(level)), "");
	}
	lines.push(
		"## Page weight (compressed)",
		"",
		"| View | First view | Requests | After scrolling | Requests |",
		"| :-- | --: | --: | --: | --: |",
		...Object.entries(report.visits)
			.filter(
				([id, { wholePage }]) =>
					id.endsWith("-light") ||
					wholePage.bytes !==
						report.visits[id.replace(/dark$/, "light")]?.wholePage.bytes,
			)
			.map(
				([id, { firstView, wholePage }]) =>
					`| ${id} | ${kb(firstView.bytes)} | ${firstView.requests} | ${kb(wholePage.bytes)} | ${wholePage.requests} |`,
			),
		"",
		"Dark is listed only where it differs from light.",
		...Object.entries(report.visits)
			.filter(([, { otherWeights }]) => otherWeights.length)
			.map(
				([id, { otherWeights }]) =>
					`Some visits to ${id} weighed ${otherWeights.map(kb).join(", ")} instead.`,
			),
		"",
		"## Links",
		"",
		`${report.links.local} on the site, ${report.links.externalOk} external that answered, ${report.links.externalUnchecked} external not checked, ${report.links.broken} broken.`,
		"",
		"## Never checked here",
		"",
		"- Safari itself: this is Playwright's WebKit, and on Linux it skips `@supports (font: -apple-system-body)`",
		"- Real phones, screen readers, loading time, and animation (everything runs with reduced motion)",
		"- Print, forced colours and the live site's headers",
		"",
		...nextSteps(of),
	);
	return { verdict, text: lines.join("\n") };
}

build();
fs.rmSync(OUTPUT, { recursive: true, force: true });
for (const folder of ["screenshots", "look"]) {
	fs.mkdirSync(path.join(OUTPUT, folder), { recursive: true });
}

const pages = listPages();
const runs = Object.fromEntries(
	await Promise.all(
		ENGINES.map(async (engine) => [engine, await runEngine(engine, pages)]),
	),
);
const ran = Object.entries(runs).filter(([, run]) => run);
if (!ran.length) {
	console.error("No browser started. Run setup.sh first.");
	process.exit(2);
}
const git = (...argv) =>
	execFileSync("git", argv, { cwd: REPO, encoding: "utf8" }).trim();
const report = {
	commit:
		git("rev-parse", "--short", "HEAD") +
		(git(
			"status",
			"--porcelain",
			"--",
			"src",
			"eleventy.config.js",
			"package-lock.json",
		)
			? " with uncommitted changes"
			: ""),
	date: new Date().toISOString().slice(0, 10),
	platform: process.platform,
	tools: {
		playwright: createRequire(import.meta.url)("playwright/package.json")
			.version,
		axe: axe.version,
	},
	browsers: Object.fromEntries(
		ran.map(([engine, run]) => [engine, run.version]),
	),
	visits: Object.assign({}, ...ran.map(([, run]) => run.records)),
	links: await checkLinks(ran[0][1]),
};
const shots = Object.assign({}, ...ran.map(([, run]) => run.shots));
for (const [name, shot] of Object.entries(shots)) {
	fs.writeFileSync(path.join(OUTPUT, "screenshots", `${name}.png`), shot);
	contactSheets(shot).forEach((sheet, i) => {
		fs.writeFileSync(path.join(OUTPUT, "look", `${name}-${i + 1}.png`), sheet);
	});
}

if (args["save-baseline"]) {
	for (const [id, { accessibility }] of Object.entries(report.visits)) {
		for (const item of accessibility.violations) {
			add("known", "Accessibility", `${id}: ${describeItem(item)}`);
		}
		for (const item of accessibility.needsReview) {
			add("known", "Accessibility", `${id}: ${describeItem(item)}${UNDECIDED}`);
		}
	}
} else {
	await compareWithBaseline(report, shots);
}

const { verdict, text } = summarise(report);
report.findings = findings;
fs.writeFileSync(
	path.join(OUTPUT, "report.json"),
	`${JSON.stringify(report, null, "\t")}\n`,
);
fs.writeFileSync(path.join(OUTPUT, "summary.md"), text);
console.log(`\n${text}`);

if (args["save-baseline"]) {
	if (verdict === "FAIL") {
		console.error("Baseline not saved: fix what is broken first.");
		process.exit(1);
	}
	if (ran.length < ENGINES.length) {
		console.error(
			"Baseline not saved: it needs every browser. Run setup.sh first.",
		);
		process.exit(2);
	}
	fs.rmSync(BASELINE, { recursive: true, force: true });
	fs.mkdirSync(BASELINE, { recursive: true });
	for (const item of ["report.json", "summary.md"]) {
		fs.cpSync(path.join(OUTPUT, item), path.join(BASELINE, item));
	}
	fs.mkdirSync(path.join(BASELINE, "screenshots"));
	for (const [name, shot] of Object.entries(shots)) {
		if (!inBaseline(name)) continue;
		fs.writeFileSync(
			path.join(BASELINE, "screenshots", `${name}.webp`),
			await toBaseline(shot),
		);
	}
	console.log(`Baseline saved in ${path.relative(REPO, BASELINE)}`);
}
// Not exitCode: a browser that hangs would keep the process alive.
process.exit(
	verdict === "PASS" ? 0 : /^(PASS|INCOMPLETE)/.test(verdict) ? 2 : 1,
);
