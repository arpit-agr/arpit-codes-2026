// House rules for the source files. test/built.test.js checks the built site.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import projects from "../src/_data/projects.js";

const ROOT = path.resolve(import.meta.dirname, "..");
const STYLES = "src/assets/styles";
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const list = (dir, ext = "") =>
	fs
		.readdirSync(path.join(ROOT, dir), { recursive: true })
		.map((file) => path.posix.join(dir, file.split(path.sep).join("/")))
		.filter((file) => file.endsWith(ext) && path.extname(file));
const withoutComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, "");

/** What starts each top-level rule of a stylesheet, such as "@layer theme". */
function topLevelRules(css) {
	const rules = [];
	let depth = 0;
	let start = "";
	for (const character of withoutComments(css)) {
		if (character === "{" && depth++ === 0) rules.push(start.trim());
		if (character === "}" && --depth === 0) start = "";
		else if (character === ";" && depth === 0) start = "";
		else if (depth === 0) start += character;
	}
	return rules;
}

test("css: every partial is imported", () => {
	const imported = new Set();
	const follow = (file) => {
		for (const [, target] of withoutComments(read(file)).matchAll(
			/@import\s+"([^"]+)"/g,
		)) {
			const next = path.posix.join(path.posix.dirname(file), target);
			imported.add(next);
			follow(next);
		}
	};
	const files = list(STYLES, ".css");
	files.filter((file) => !path.basename(file).startsWith("_")).forEach(follow);
	assert.deepEqual(
		files.filter(
			(file) => path.basename(file).startsWith("_") && !imported.has(file),
		),
		[],
		"These partials have no effect. Add an @import to index.css",
	);
});

test("css: a partial's rules are in the cascade layer its folder is named after", () => {
	const wrong = list(STYLES, ".css")
		.filter((file) => path.basename(file).startsWith("_"))
		.flatMap((file) => {
			const folder = path.posix.relative(STYLES, path.posix.dirname(file));
			const layer = folder || path.basename(file, ".css").slice(1);
			return topLevelRules(read(file))
				.filter(
					(rule) =>
						rule !== "@font-face" &&
						!new RegExp(`^@layer ${layer}(\\.[\\w-]+)?$`).test(rule),
				)
				.map((rule) => `${file}: "${rule}" is not in @layer ${layer}`);
		});
	assert.deepEqual(wrong, []);
});

/** Rules that lay out a row or a stack by hand: display: flex with gap or wrap. */
function handWrittenLayouts(css) {
	const found = [];
	const open = [];
	for (const character of withoutComments(css)) {
		if (character === "{") open.push("");
		else if (character === "}") {
			// a rule's own declarations, without the rules nested inside it
			const rule = open.pop();
			if (
				/(^|[;\s])display:\s*flex\b/.test(rule) &&
				/(^|[;\s])((row-|column-)?gap|flex-wrap|flex-flow):/.test(rule) &&
				// no composition reverses a column
				!/column-reverse/.test(rule)
			) {
				found.push(rule.replace(/\s+/g, " ").trim().slice(0, 80));
			}
		} else if (open.length) open[open.length - 1] += character;
	}
	return found;
}

test("css: components leave rows and stacks to the compositions", () => {
	assert.deepEqual(
		list(`${STYLES}/components`, ".css").flatMap((file) =>
			handWrittenLayouts(read(file)).map((rule) => `${file}: ${rule}`),
		),
		[],
		"Use .cluster, .repel or .flow in the HTML and set their custom properties, such as --cluster-gap",
	);
});

test("css: colour tokens are named like the blog's: --color-text, --code-color-border", () => {
	// A token for everything starts with --color. A token for one thing names it
	// first, then says color, then what is coloured. A ring or an underline is
	// only a line, so nothing follows its color but a state.
	const inOrder =
		/^--color-|-color-(bg|text|border)(-[\w-]+)?$|-(ring|decoration)-color(-hover)?$/;
	const misnamed = list(STYLES, ".css").flatMap((file) =>
		[...withoutComments(read(file)).matchAll(/--[\w-]*color[\w-]*/g)]
			.filter(([name]) => !inOrder.test(name))
			.map(([name]) => `${file}: ${name}`),
	);
	const uncategorised = ["_base", "_semantic"].flatMap((name) =>
		[
			...withoutComments(read(`${STYLES}/theme/${name}.css`)).matchAll(
				/(--[\w-]+):\s*(#|light-dark|color-mix|rgb|hsl|oklch|oklab)/g,
			),
		]
			.filter(([, token]) => !token.startsWith("--color-"))
			.map(([, token]) => `${name}.css: ${token} holds a colour`),
	);
	assert.deepEqual([...new Set([...misnamed, ...uncategorised])], []);
});

test("css: a workaround has a comment with the browser version and a date", () => {
	const undated = list(STYLES, ".css").flatMap((file) =>
		read(file)
			.split(/(?=@supports \(font: -apple-system-body\)|@supports \(-moz-)/)
			.slice(0, -1)
			.filter((before) => {
				const comment = before.match(/\/\*((?:(?!\*\/)[\s\S])*)\*\/\s*$/)?.[1];
				return !(
					/\b20\d\d\b/.test(comment) &&
					/\b(Safari|WebKit|Firefox)\b[^\n]*\d/.test(comment)
				);
			})
			.map(() => file),
	);
	assert.deepEqual(
		undated,
		[],
		"Name the bug, the date and the version that fixes it right above the @supports that targets one browser, so it can be removed one day",
	);
});

test("css: reduced motion turns transitions off with 0s", () => {
	const block = withoutComments(read(`${STYLES}/_reset.css`)).match(
		/prefers-reduced-motion: reduce\) \{([\s\S]*?)\}\s*\}/,
	)?.[1];
	assert.match(block ?? "", /transition-duration: 0s !important/);
	assert.match(block ?? "", /animation-duration: 0s !important/);
});

test("design: letters only stretch in the hero and on the 404 page", () => {
	assert.deepEqual(
		list("src", ".njk").filter((file) =>
			read(file).includes("stretched-letter"),
		),
		["src/404.njk", "src/_includes/sections/hero.njk"],
	);
});

test("projects: a featured project has a case study, and the other way round", () => {
	assert.deepEqual(
		list("src/projects", ".njk").map((file) => path.basename(file, ".njk")),
		projects
			.filter(({ featured }) => featured)
			.map(({ slug }) => slug)
			.sort(),
	);
});

test("projects: each one has what its card and case study show", () => {
	const missing = projects.flatMap((project) =>
		[
			"title",
			"summary",
			"url",
			"thumbnail",
			...(project.featured ? ["proof", "repo", "thumbnailAlt"] : []),
		]
			.filter((field) => !project[field]?.length)
			.map((field) => `${project.title}: ${field}`),
	);
	assert.deepEqual(missing, []);
});

test("git: the pictures it keeps for ever are small", () => {
	const MB = 1_000_000;
	const tracked = (dir) =>
		execFileSync("git", ["ls-files", "-z", dir], {
			cwd: ROOT,
			encoding: "utf8",
		})
			.split("\0")
			.filter((file) => file && fs.existsSync(path.join(ROOT, file)))
			.map((file) => ({ file, size: fs.statSync(path.join(ROOT, file)).size }));
	const baseline = tracked(".claude/skills/verify/baseline");
	const total = baseline.reduce((sum, { size }) => sum + size, 0);
	assert.ok(total < 5 * MB, `The verify baseline is ${total / MB} MB, over 5`);
	assert.deepEqual(
		tracked("src").filter(({ size }) => size > 1.5 * MB),
		[],
		"Shrink these to 1.5 MB or less before you commit them",
	);
});

test("netlify: no path gets the same header from two rules", () => {
	const rules = read("netlify.toml")
		.replace(/^\s*#.*$/gm, "")
		.split("[[headers]]")
		.slice(1)
		.map((rule) => ({
			path: rule.match(/for = "([^"]+)"/)[1],
			headers: [...rule.matchAll(/^\s*([A-Z][\w-]+) =/gm)].map(([, n]) => n),
		}));
	const covers = (a, b) =>
		a.path.endsWith("*")
			? b.path.startsWith(a.path.slice(0, -1))
			: a.path === b.path;
	const clashes = rules.flatMap((a, i) =>
		rules
			.filter((b, j) => i !== j && covers(a, b))
			.flatMap((b) =>
				a.headers
					.filter((header) => b.headers.includes(header))
					.map((header) => `${header}: ${a.path} and ${b.path}`),
			),
	);
	assert.deepEqual(clashes, [], "Netlify sends both values");
});

const sha = (file) =>
	createHash("sha256")
		.update(fs.readFileSync(path.join(ROOT, file)))
		.digest("hex");
const known = JSON.parse(read("test/fonts.json"));

test("fonts: a changed font gets a new file name", () => {
	const fonts = Object.fromEntries(
		list("src/assets/fonts").map((file) => [path.basename(file), sha(file)]),
	);
	const edited = Object.keys(fonts).filter(
		(name) => known[name] && known[name] !== fonts[name],
	);
	assert.deepEqual(
		edited,
		[],
		"Browsers keep a font for a year without asking again, so rename the file instead of editing it",
	);
	assert.deepEqual(
		fonts,
		known,
		"Update test/fonts.json. If the display font changed, measure --display-stem, --stem-start, --four and --zero again (_base.css, _stretched-letter.css, _not-found.css, design/share-image.html)",
	);
});

test("share image: the picture is a current one of design/share-image.html", () => {
	const png = fs.readFileSync(
		path.join(ROOT, "src/assets/img/share-image.png"),
	);
	assert.deepEqual([png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 630]);
	const [, page] =
		png.toString("latin1").match(/tEXtpage\0([0-9a-f]{64})/) ?? [];
	assert.equal(
		page,
		sha("design/share-image.html"),
		"Run `npm run share-image`",
	);
});

test("share image: its alt text has the words in the picture", () => {
	const words = (text) =>
		text
			.toLowerCase()
			.match(/[a-z]+/g)
			.sort()
			.join(" ");
	const picture = read("design/share-image.html")
		.match(/<body>([\s\S]*)<\/body>/)[1]
		.replace(/<\/p>/g, " ")
		.replace(/<[^>]+>/g, "");
	const alt = read("src/_includes/base.njk").match(
		/property="og:image:alt" content="([^"]+)"/,
	)[1];
	assert.equal(words(alt), words(picture));
});
