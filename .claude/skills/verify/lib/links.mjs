import fs from "node:fs";
import { resolveFile } from "./server.mjs";

const DEAD = new Set([404, 410]);

/** Every URL the page points to: links, images, styles, icons and share cards. */
export const collectUrls = () => {
	const found = [];
	const add = (kind, value) => value && found.push({ kind, url: value.trim() });
	for (const el of document.querySelectorAll("[href]")) {
		add(el.tagName === "A" ? "link" : "file", el.getAttribute("href"));
	}
	for (const el of document.querySelectorAll("[src]")) {
		add("file", el.getAttribute("src"));
	}
	for (const el of document.querySelectorAll("[srcset]")) {
		for (const part of el.getAttribute("srcset").split(/,\s+/)) {
			add("file", part.trim().split(/\s+/)[0]);
		}
	}
	for (const el of document.querySelectorAll(
		"meta[property='og:image'], meta[property='og:url'], meta[name='twitter:image']",
	)) {
		add("file", el.content);
	}
	return found;
};

/** Checks a URL of the site itself against the built files. */
export function checkLocal(root, url) {
	const file = resolveFile(root, url.pathname);
	if (!file) return `${url.pathname} does not exist`;
	const id = decodeURIComponent(url.hash.slice(1));
	if (!id || id === "top" || !file.endsWith(".html")) return null;
	const html = fs.readFileSync(file, "utf8");
	const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	return new RegExp(`\\sid=["']?${escaped}["'\\s>]`).test(html)
		? null
		: `${url.pathname} has no element with id "${id}"`;
}

/**
 * Asks another site for a page. Only a clear answer counts: "broken" needs a
 * 404 or 410 from the site. A blocked network, a timeout or a bot wall
 * is "unchecked", with the reason.
 */
export async function checkExternal(url) {
	try {
		const response = await fetch(url, {
			redirect: "follow",
			signal: AbortSignal.timeout(20_000),
			headers: { "user-agent": "Mozilla/5.0 (link check)" },
		});
		await response.body?.cancel();
		if (response.ok) return { state: "ok" };
		if (DEAD.has(response.status)) {
			return { state: "broken", why: `HTTP ${response.status}` };
		}
		return {
			state: "unchecked",
			why: `HTTP ${response.status}, from the site or a proxy on the way`,
		};
	} catch (error) {
		const why = error.cause?.message || error.cause?.code || error.message;
		return { state: "unchecked", why: `no answer: ${why}` };
	}
}
