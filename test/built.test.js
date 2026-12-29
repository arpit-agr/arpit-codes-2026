// Checks _site/ after a build. The verify tool does the checks that need a browser.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";

const SITE = path.resolve(import.meta.dirname, "../_site");
const ORIGIN = "https://arpit.codes";
const files = fs.readdirSync(SITE, { recursive: true });
const pages = files
	.filter((file) => file.endsWith(".html"))
	.map((file) => ({
		file,
		url: new URL(`/${file.replace(/index\.html$/, "")}`, ORIGIN),
		html: fs
			.readFileSync(path.join(SITE, file), "utf8")
			.replace(/<!--[\s\S]*?-->/g, ""),
	}));

test("the site has pages", () => assert.ok(pages.length >= 5));

test("pages keep to the Content Security Policy in netlify.toml", () => {
	const policy = fs.readFileSync(path.join(SITE, "../netlify.toml"), "utf8");
	assert.match(
		policy,
		/default-src 'none'; img-src 'self'; font-src 'self'; style-src 'self' 'unsafe-inline'; base-uri 'none'; form-action 'none'/,
		"The policy changed, so change this test with it",
	);
	const blocked = pages.flatMap(({ file, html }) => {
		const tags = html.match(/<[a-z][^>]*>/gi);
		return tags
			.filter(
				(tag) =>
					/^<(script|iframe|object|embed|video|audio|base|form)\b/i.test(tag) ||
					/\son[a-z]+=/i.test(tag) ||
					(/^<(img|source)\b/i.test(tag) &&
						/(src|srcset)="[^"]*(https?:|data:|\/\/)/i.test(tag)) ||
					(/^<link\b/i.test(tag) &&
						/rel="(stylesheet|preload|icon)"/.test(tag) &&
						/href="(https?:|data:|\/\/)/i.test(tag)),
			)
			.map((tag) => `${file}: ${tag.slice(0, 120)}`);
	});
	for (const file of files.filter((name) => name.endsWith(".css"))) {
		const css = fs.readFileSync(path.join(SITE, file), "utf8");
		for (const [url] of css.matchAll(/url\(["']?(https?:|data:|\/\/)[^)]*/g)) {
			blocked.push(`${file}: ${url}`);
		}
	}
	assert.deepEqual(blocked, [], "The browser would refuse these");
});

const textOf = (html) =>
	html
		.replace(/<head>[\s\S]*<\/head>/, " ")
		.replace(/<[^>]+>/g, " ")
		.replace(/\s+/g, " ");
const home = pages.find(({ url }) => url.pathname === "/").html;
const hero = textOf(home.match(/<section class="hero [\s\S]*?<\/section>/)[0]);

test("copy: claims are worded so that they can be backed up", () => {
	const claims = [
		[/from scratch|from the ground up/i, 'say "end to end"'],
		[
			/front-?end engineer|web designer|designer-developer/i,
			'the job title is "frontend developer"',
		],
		[/recommended by/i, 'say who shared it: "shared by …"'],
		[/100 across/i, 'say "on the pages tested"'],
		[
			/\b(React|Vue|Angular|Svelte|Next\.js)\b/,
			"name only tools Arpit has worked with",
		],
	];
	const found = pages.flatMap(({ file, html }) =>
		claims
			.filter(([claim]) =>
				claim.test(`${textOf(html)} ${html.match(/content="[^"]*"/g)}`),
			)
			.map(([claim, instead]) => `${file}: ${claim}: ${instead}`),
	);
	assert.deepEqual(found, []);
});

test("copy: the hero asks for a full-time role, and only it says when Arpit can start", () => {
	assert.match(hero, /frontend developer/);
	assert.match(hero, /full-time role/);
	assert.match(hero, /\bdesign/);
	const start = /\b(start|available|join) (right away|immediately|now)\b/gi;
	assert.equal(hero.match(start)?.length, 1);
	assert.equal(
		pages.flatMap(({ html }) => textOf(html).match(start) ?? []).length,
		1,
	);
});

test("copy: the homepage says that some work was as a subcontractor", () => {
	assert.match(textOf(home), /some as a subcontractor/i);
});

test("home: projects come before About", () => {
	const at = (id) => home.indexOf(`<h2 id="${id}"`);
	assert.ok(at("projects") > 0 && at("projects") < at("about"));
});

test("every link and file on the site itself exists", () => {
	const find = (pathname) =>
		[pathname, `${pathname}/index.html`, `${pathname}.html`]
			.map((name) => path.join(SITE, decodeURIComponent(name)))
			.find((file) => fs.existsSync(file) && fs.statSync(file).isFile());
	const broken = pages.flatMap(({ file, url: page, html }) => {
		const urls = [
			...[...html.matchAll(/\s(?:href|src)="([^"]*)"/g)].map(([, url]) => url),
			...[...html.matchAll(/\ssrcset="([^"]*)"/g)].flatMap(([, set]) =>
				set.split(/,\s+/).map((part) => part.trim().split(/\s+/)[0]),
			),
			...[...html.matchAll(/og:(?:image|url)"\s+content="([^"]*)"/g)].map(
				([, url]) => url,
			),
		];
		return urls
			.map((url) => new URL(url, page))
			.filter((url) => url.origin === ORIGIN)
			.filter((url) => {
				const target = find(url.pathname);
				if (!target) return true;
				const id = decodeURIComponent(url.hash.slice(1));
				if (!id || id === "top" || !target.endsWith(".html")) return false;
				return !fs.readFileSync(target, "utf8").includes(`id="${id}"`);
			})
			.map((url) => `${file}: ${url.pathname}${url.hash}`);
	});
	assert.deepEqual([...new Set(broken)], []);
});
